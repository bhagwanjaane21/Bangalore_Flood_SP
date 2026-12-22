"""Launch the STREAM corridor simulator, bench API and operations dashboard."""

import argparse
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event, RLock, Thread
from time import monotonic
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AwareDatetime, BaseModel, Field
import uvicorn

from app.field_work import add_check, arrival, case_list, crossing_checks, init_cases, latest_gauge, log_gauge, screen, update_case
from app.stream_engine import (
    APPROACHES, CHECKPOINTS, FRESH_SECONDS, LEVELS, PROJECT, STATIONS, STEP_SECONDS,
    RiskModel, StreamStore, now_utc, route_for,
)


UI = PROJECT / '03_dashboard/operations'
REPLAY = PROJECT / '03_dashboard/review/progressing-surge.json'
NODE_IDS = list(STATIONS)
RECORDED = json.loads(REPLAY.read_text(encoding='utf-8'))


def frame(label, *depths):
    return {'label': label, 'readings': {node: depth for node, depth in zip(NODE_IDS, depths, strict=True)
                                        if depth is not None}}


SCENARIOS = {
    'progressing-surge': {
        'title': 'Progressing surge',
        'description': 'Reinjects the recorded scenario depths. Follow the warning from the lake outlet to Gate 4.',
        'frames': [frame(item['label'], *(station['water_depth_m'] for station in item['stations']))
                   for item in RECORDED['frames']],
    },
    'paired-divergence': {
        'title': 'Culvert inspection', 'description': 'Two paired rises upstream with little downstream change.',
        'frames': [frame('Baseline', .20,.24,.15), frame('Upstream rising',.40,.25,.15),
                   frame('Inspection signal',.65,.25,.15), frame('Repeat observation',.78,.26,.16)],
    },
    'arrival-window': {
        'title': 'Compare departure times',
        'description': 'A gradual rise at the gate gives different arrival risk for two departure times.',
        'frames': [frame('Baseline', .45, .40, .80), frame('Gradual rise at Gate 4', .48, .43, .84),
                   frame('Rise continues', .52, .47, .88)],
    },
    'rapid-rise': {
        'title': 'Early rate-of-rise warning',
        'description': 'Two consecutive rises trigger Yellow upstream while the depth is still below its Yellow threshold.',
        'frames': [frame('Initial readings', .18, .22, .15), frame('First rapid rise', .27, .22, .15),
                   frame('Sustained-rise advisory', .38, .24, .15), frame('Upstream depth warning', .62, .30, .17)],
    },
    'sensor-dropout': {
        'title': 'Sensor dropout',
        'description': 'Midstream readings stop while the other stations continue sending data.',
        'frames': [frame('Initial readings', .20, .25, .15), frame('Last midstream observation', .24, .27, .16),
                   frame('Midstream gap begins', .25, None, .15), frame('Gap continues', .26, None, .16),
                   frame('Midstream becomes stale', .24, None, .17), frame('Midstream returns', .24, .26, .17)],
    },
    'recovery': {
        'title': 'Gate 4 recovery',
        'description': 'Two qualifying samples clear the station alert. A security closure remains active until explicitly reopened.',
        'frames': [frame('Initial readings', .30, .26, .22), frame('Gate 4 critical depth', .35, .30, 1.65),
                   frame('Clearance reading 1 of 2', .31, .29, .70), frame('Clearance reading 2 of 2', .28, .25, .66)],
    },
}
OPERATOR_ACTIONS = ('Continue monitoring.', 'Inspect the site and monitor the next reading.',
                    'Prepare the local response and check access.', 'Escalate to security and check local access.')


def iso(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat()


def telegram_text(event, is_simulated):
    station = STATIONS[event['node_id']]
    previous, level = LEVELS[event['previous']], LEVELS[event['level']]
    low, high = station['warning_window_min']
    window = 'Local checkpoint, immediate review' if low == 0 else f'{low}–{high} min (model assumption)'
    rate = f"{event['rate']:+.1f} cm/min" if event['rate'] is not None else 'Awaiting a second fresh sample'
    first = 'STREAM · SIMULATION' if is_simulated else 'STREAM · BENCH TELEMETRY'
    return '\n'.join((first, f"{station['name']} · {event['node_id']} · {previous} → {level}",
                      f"Water depth {event['depth']:.2f} m · Rate {rate}", f'Warning window: {window}',
                      event['reason'], f"Observed at {iso(event['observed'])}",
                      f'Action: {OPERATOR_ACTIONS[event["level"]]}'))


class DeviceReading(BaseModel):
    node_id: Literal['SENSOR_01', 'SENSOR_02', 'SENSOR_03']
    water_depth_m: float = Field(ge=0, le=8, allow_inf_nan=False)
    observed_at: AwareDatetime | None = None


class Control(BaseModel):
    action: Literal['play', 'pause', 'step', 'reset']
    scenario: Literal['progressing-surge', 'rapid-rise', 'sensor-dropout', 'recovery','paired-divergence','arrival-window'] | None = None
    speed: Literal[1, 5, 10] = 5


class AccessUpdate(BaseModel):
    mode: Literal['simulation', 'bench'] = 'simulation'
    run_id: int = Field(ge=1)
    closed: bool
    actor: str = Field(min_length=2, max_length=45)
    note: str = Field(min_length=8, max_length=240)


class InspectionUpdate(BaseModel):
    run_id: int
    mode: Literal['simulation','bench']
    expected: str
    status: Literal['Assigned','Confirmed','Resolved','Dismissed']
    actor: str = Field(max_length=70)
    note: str = Field(max_length=300)


class Delivery(BaseModel):
    mode: Literal['simulation', 'bench'] = 'simulation'
    event_id: int = Field(ge=1)


class GaugeReading(BaseModel):
    mode: Literal['simulation', 'bench']
    run_id: int = Field(ge=1)
    stage: float = Field(allow_inf_nan=False)
    datum: str = Field(max_length=100)
    observer: str = Field(max_length=70)


class CrossingObservation(BaseModel):
    mode: Literal['simulation','bench']
    run_id: int = Field(ge=1)
    site: str = Field(max_length=30)
    finding: Literal['Waterlogging observed','Visible drain restriction','Passable at inspection','Site inaccessible']
    note: str = Field(min_length=8,max_length=300)
    observer: str = Field(min_length=2,max_length=70)


class Exercise:
    def __init__(self, store):
        self.store = store
        self.lock = RLock()
        self.reset('progressing-surge', 5)

    def reset(self, scenario, speed):
        self.run = self.store.create_run('simulation', scenario)
        self.frames = SCENARIOS[scenario]['frames']
        self.index = -1
        self.speed = speed
        self.playing = False
        self.error = None
        self.deadline = None
        self.advance()

    def advance(self):
        if self.index + 1 >= len(self.frames):
            self.playing = False
            return
        next_index = self.index + 1
        self.store.ingest(self.run['id'], self.frames[next_index]['readings'],
                          self.run['start'] + next_index * STEP_SECONDS)
        screen(self.store,self.run['id'])
        self.index = next_index
        if self.index == len(self.frames) - 1:
            self.playing = False

    def control(self, request):
        with self.lock:
            selected = request.scenario or self.run['scenario']
            if request.action == 'reset' or selected != self.run['scenario']:
                self.reset(selected, request.speed)
            self.speed = request.speed
            if request.action == 'play':
                if self.index == len(self.frames) - 1:
                    self.reset(selected, request.speed)
                self.playing = True
                self.deadline = monotonic() + STEP_SECONDS / self.speed
            if request.action == 'pause':
                self.playing = False
            if request.action == 'step':
                self.playing = False
                self.advance()

    def ticking(self, stop):
        while not stop.wait(.12):
            with self.lock:
                if self.playing and monotonic() >= self.deadline:
                    try:
                        self.advance()
                        self.deadline = monotonic() + STEP_SECONDS / self.speed
                    except (OSError, RuntimeError, ValueError, sqlite3.Error) as error:
                        self.error = str(error)
                        self.playing = False

    def status(self):
        elapsed = self.index * STEP_SECONDS
        return {'scenario': self.run['scenario'], 'speed': self.speed, 'playing': self.playing,
                'elapsed': elapsed, 'duration': (len(self.frames) - 1) * STEP_SECONDS,
                'label': self.frames[self.index]['label'], 'error': self.error,
                'complete': self.index == len(self.frames) - 1}


def state_for(store, model, run, observed, allow_alternate):
    readings, events, accesses, counts = store.read(run['id'])
    simulated = run['mode'] == 'simulation'
    station_views, featured, inference = {}, [], []
    for node, details in STATIONS.items():
        series = [item for item in readings if item['node_id'] == node]
        latest = series[-1] if series else None
        age = int(max(0, observed - latest['observed'])) if latest else None
        freshness = 'waiting' if age is None else 'stale' if age >= FRESH_SECONDS else 'fresh'
        level = LEVELS[latest['level']] if freshness == 'fresh' else 'Unknown'
        station_views[node] = dict(details, freshness=freshness, age_seconds=age, level=level,
                                   history=[{'time': iso(item['observed']), 'offset': round(item['observed'] - run['start']),
                                             'depth': item['depth'], 'rate': item['rate']} for item in series],
                                   depth=latest['depth'] if latest else None, rate=latest['rate'] if latest else None,
                                   reason=latest['explanation'] if latest else 'Waiting for the first observation.',
                                   observed_at=iso(latest['observed']) if latest else None)
        if freshness == 'fresh':
            featured.append(node)
            inference.append([latest['depth'] / details['thresholds_m'][-1], latest['rate'] or 0,
                              latest['sustained']])
    predictions, latency = model.predict(inference)
    risks = dict(zip(featured, predictions, strict=True)) if predictions else {}
    closed = bool(accesses and accesses[0]['closed'])
    gate = station_views['SENSOR_03']['level']
    actuator = {'barrier': 'Lowered' if gate == 'Red' or closed else 'Hold' if gate == 'Unknown' else 'Raised',
                'pump': 'On' if gate == 'Red' else 'Hold' if gate == 'Unknown' else 'Off',
                'reason': ('Gate 4 Red triggered the simulated barrier and pump.' if gate == 'Red' else
                           'Security has an active closure.' if closed else
                           'Waiting for fresh Gate 4 telemetry.' if gate == 'Unknown' else
                           'Gate 4 is below Red and security has no active closure.')}
    upstream_events = [item for item in events if item['node_id'] == 'SENSOR_01']
    last_clear = next((item['observed'] for item in upstream_events if item['level'] == 0), 0)
    active = next((item for item in reversed(upstream_events)
                   if item['observed'] > last_clear and item['level'] > item['previous']), None)
    window = None
    if active and station_views['SENSOR_01']['level'] in LEVELS[1:] and gate in LEVELS[:3]:
        elapsed = max(0, int(observed - active['observed']))
        window = [max(0, minutes * 60 - elapsed) for minutes in STATIONS['SENSOR_01']['warning_window_min']]
    event_views = [dict(event, level=LEVELS[event['level']], previous=LEVELS[event['previous']],
                        station=STATIONS[event['node_id']]['name'], time=iso(event['observed']),
                        offset=round(event['observed'] - run['start']), preview=telegram_text(event, simulated))
                   for event in events]
    return {
        'mode': run['mode'], 'run_id': run['id'], 'now': iso(observed), 'stations': station_views,
        'events': event_views, 'counts': dict(counts, previews=counts['alerts']),
        'risk': {'stations': risks, 'latency_ms': latency}, 'window_seconds': window,
        'gate': {'level': gate, 'closed_by_security': closed, 'actuator': actuator,
                 'log': [dict(update, time=iso(update['recorded'])) for update in accesses]},
        'route': route_for(gate, closed, allow_alternate),
    }


def create_app(db_path, operator_code, device_token=None, telegram_credentials=None):
    store = StreamStore(db_path)
    init_cases(store)
    model = RiskModel()
    exercise = Exercise(store)
    bench = store.create_run('bench', 'esp32')
    forecast = {}
    forecast_lock = RLock()
    crossing_data = json.loads((PROJECT / '01_spatial_data/crossings.geojson').read_text(encoding='utf-8'))
    crossing_ids = {f['properties']['site'] for f in crossing_data['features']}

    @asynccontextmanager
    async def lifespan(_app):
        stop = Event()
        worker = Thread(target=exercise.ticking, args=(stop,), daemon=True)
        worker.start()
        yield
        stop.set()
        worker.join(timeout=2)

    app = FastAPI(title='STREAM Corridor Control', lifespan=lifespan)
    app.mount('/assets', StaticFiles(directory=UI), name='assets')

    def require_secret(actual, expected, detail):
        if not expected:
            raise HTTPException(503, detail)
        if not secrets.compare_digest(actual.encode(), expected.encode()):
            raise HTTPException(401, 'The provided code is invalid.')

    def select_run(mode):
        return exercise.run if mode == 'simulation' else bench

    @app.get('/operations')
    def index():
        return FileResponse(UI / 'index.html')

    @app.get('/')
    def field_desk():
        return FileResponse(UI / 'field.html')

    @app.get('/api/survey/{name}')
    def survey_layer(name: str):
        files={'lake':'rachenahalli-lake.geojson','crossings':'crossings.geojson','relief':'relief.png',
               'context':'survey.json','rain':'rainfall-snapshot.json','project':'Manyata-survey.zip'}
        if name not in files:
            raise HTTPException(404)
        return FileResponse(PROJECT / '01_spatial_data' / files[name])

    @app.post('/api/inspection/{case_id}')
    def record_inspection(case_id: int, payload: InspectionUpdate, x_operator_code: str = Header('')):
        require_secret(x_operator_code, operator_code, 'Operator access required.')
        if len(payload.actor.strip())<2 or len(payload.note.strip())<8:
            raise HTTPException(422,'Enter the responsible person and finding.')
        try:
            with exercise.lock:
                run_id=select_run(payload.mode)['id']
                if run_id!=payload.run_id:
                    raise ValueError('Run changed. Reopen the inspection.')
                update_case(store,run_id,case_id,payload.expected,payload.status,payload.actor.strip(),payload.note.strip())
        except ValueError as error:
            raise HTTPException(409,str(error)) from error
        return {'saved':True}

    @app.get('/api/site')
    def site():
        return {'checkpoints': CHECKPOINTS, 'approaches': APPROACHES,
                'scenarios': {key: {k: value[k] for k in ('title', 'description')} for key, value in SCENARIOS.items()},
                'interval_seconds': STEP_SECONDS, 'fresh_seconds': FRESH_SECONDS,
                'device_enabled': bool(device_token), 'telegram_enabled': bool(telegram_credentials)}

    @app.post('/api/lake-gauge', status_code=201)
    def record_gauge(payload: GaugeReading, x_operator_code: str = Header('')):
        require_secret(x_operator_code, operator_code, 'Operator access required.')
        if len(payload.datum.strip()) < 3 or len(payload.observer.strip()) < 2:
            raise HTTPException(422, 'Enter the observer and gauge reference.')
        with exercise.lock:
            if payload.run_id != select_run(payload.mode)['id']:
                raise HTTPException(409, 'Run changed. Reopen the gauge entry.')
            log_gauge(store, payload.run_id, payload.stage, payload.datum.strip(), payload.observer.strip())
        return {'saved': True}

    @app.post('/api/crossing-check', status_code=201)
    def record_check(payload: CrossingObservation, x_operator_code: str = Header('')):
        require_secret(x_operator_code, operator_code, 'Operator access required.')
        if payload.site not in crossing_ids or len(payload.note.strip()) < 8 or len(payload.observer.strip()) < 2:
            raise HTTPException(422, 'Select a mapped crossing and enter the observer and finding.')
        with exercise.lock:
            if payload.run_id != select_run(payload.mode)['id']:
                raise HTTPException(409, 'Run changed. Reopen the crossing.')
            add_check(store,payload.run_id,payload.site,payload.finding,payload.observer.strip(),payload.note.strip())
        return {'saved':True}

    @app.get('/api/forecast/latest')
    def latest_forecast():
        source = ('https://api.open-meteo.com/v1/forecast?latitude=13.052&longitude=77.617'
                  '&hourly=precipitation&forecast_days=2&timezone=UTC')
        with forecast_lock:
            if forecast and monotonic() - forecast['checked'] < 900:
                return forecast['data']
            try:
                with urlopen(source, timeout=5) as result:
                    payload = json.load(result)
                hourly = payload['hourly']
                if not hourly['time'] or len(hourly['time']) != len(hourly['precipitation']):
                    raise ValueError('Missing hourly totals')
                if payload['hourly_units']['precipitation'] != 'mm':
                    raise ValueError('Unexpected units')
                data = dict(source=source, retrieved=now_utc().isoformat(), hourly=hourly,
                            units=payload['hourly_units'])
            except (OSError, ValueError, KeyError, TypeError) as error:
                raise HTTPException(503, 'Forecast provider unavailable. The saved forecast is still displayed.') from error
            forecast.update(checked=monotonic(), data=data)
            return data

    @app.get('/api/checkpoints.geojson')
    def checkpoints():
        return FileResponse(PROJECT / '01_spatial_data/stream_checkpoints.geojson', media_type='application/geo+json')

    @app.get('/api/state')
    def current(mode: Literal['simulation', 'bench'] = 'simulation', alternate: bool = True, departure: int = 0):
        with exercise.lock:
            run = select_run(mode)
            status = exercise.status()
            observed = run['start'] + status['elapsed'] if mode == 'simulation' else now_utc().timestamp()
            state = state_for(store, model, run, observed, alternate)
            if not 0 <= departure <= 30:
                raise HTTPException(422,"Departure delay must be 0–30 minutes.")
            return dict(state, simulation=status, arrival=arrival(state,departure,alternate),
                        inspections=case_list(store,run["id"]), lake_gauge=latest_gauge(store,run["id"]),
                        crossing_checks=crossing_checks(store,run["id"]))

    @app.post('/api/simulation')
    def control(request: Control):
        with exercise.lock:
            exercise.control(request)
            return exercise.status()

    @app.post('/api/readings', status_code=202)
    def ingest(reading: DeviceReading, x_device_token: str = Header('')):
        require_secret(x_device_token, device_token, 'Hardware ingest is disabled. Set STREAM_DEVICE_TOKEN before launch.')
        current_time = now_utc().timestamp()
        observed = reading.observed_at.timestamp() if reading.observed_at is not None else current_time
        if not current_time - 600 <= observed <= current_time + 10:
            raise HTTPException(422, 'Observation time must be between 10 minutes ago and 10 seconds ahead.')
        try:
            store.ingest(bench['id'], {reading.node_id: reading.water_depth_m}, observed)
            screen(store,bench['id'])
        except ValueError as error:
            raise HTTPException(409, str(error)) from error
        return {'accepted': True, 'observed_at': iso(observed)}

    @app.post('/api/access', status_code=201)
    def access(payload: AccessUpdate, x_operator_code: str = Header('')):
        require_secret(x_operator_code, operator_code, 'Operator publishing is disabled.')
        if len(payload.actor.strip()) < 2 or len(payload.note.strip()) < 8:
            raise HTTPException(422, 'Enter your name and an access reason.')
        try:
            with exercise.lock:
                run = select_run(payload.mode)
                if run['id'] != payload.run_id:
                    raise ValueError('The simulation was reset. Reopen the dialog to update the active run.')
                if not payload.closed:
                    observed = (run['start'] + exercise.status()['elapsed'] if payload.mode == 'simulation'
                                else now_utc().timestamp())
                    gate = state_for(store, model, run, observed, False)['gate']
                    if gate['level'] in {'Red', 'Unknown'}:
                        raise ValueError('Reopening requires a fresh Gate 4 reading below Red.')
                store.publish_access(run['id'], payload.closed, payload.actor.strip(), payload.note.strip())
        except ValueError as error:
            raise HTTPException(409, str(error)) from error
        return {'saved': True}

    @app.post('/api/telegram', status_code=202)
    def send_telegram(payload: Delivery, x_operator_code: str = Header('')):
        require_secret(x_operator_code, operator_code, 'Operator publishing is disabled.')
        if not telegram_credentials:
            raise HTTPException(503, 'Telegram is in dry-run mode for this launch.')
        try:
            with exercise.lock:
                message = telegram_text(store.claim_delivery(select_run(payload.mode)['id'], payload.event_id),
                                        payload.mode == 'simulation')
        except ValueError as error:
            raise HTTPException(409, str(error)) from error
        token, chat_id = telegram_credentials
        request = Request(f'https://api.telegram.org/bot{token}/sendMessage', method='POST',
                          headers={'Content-Type': 'application/json'},
                          data=json.dumps({'chat_id': chat_id, 'text': message}).encode())
        try:
            with urlopen(request, timeout=8) as response:
                if not json.load(response).get('ok'):
                    raise ValueError('Telegram rejected the message.')
        except (HTTPError, URLError, ValueError, TimeoutError):
            store.delivery_result(payload.event_id, 'unconfirmed')
            raise HTTPException(502, 'Telegram delivery could not be confirmed. Verify the chat before sending again.') from None
        store.delivery_result(payload.event_id, 'sent')
        return {'sent': True}

    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument('--host', default='127.0.0.1', help='Use a bench LAN interface only when testing an ESP32.')
    parser.add_argument('--db', type=Path, help='SQLite path for retaining run data.')
    parser.add_argument('--enable-telegram', action='store_true', help='Exposes manual sending to a configured test chat.')
    options = parser.parse_args()
    device_token = os.getenv('STREAM_DEVICE_TOKEN')
    operator_code = os.getenv('STREAM_OPERATOR_CODE') or secrets.token_hex(3).upper()
    credentials = None
    if options.enable_telegram:
        token, chat = os.getenv('STREAM_TELEGRAM_TOKEN'), os.getenv('STREAM_TELEGRAM_CHAT')
        if not token or not chat:
            parser.error('--enable-telegram requires STREAM_TELEGRAM_TOKEN and STREAM_TELEGRAM_CHAT')
        credentials = token, chat
    with TemporaryDirectory(prefix='stream-ops-') as folder, socket.socket() as listener:
        app = create_app(options.db or Path(folder) / 'stream.db', operator_code, device_token, credentials)
        listener.bind((options.host, options.port))
        port = listener.getsockname()[1]
        print(f'\nSTREAM Corridor Control  http://{options.host}:{port}\nOperator code            {operator_code}\n', flush=True)
        uvicorn.Server(uvicorn.Config(app, log_level='warning')).run(sockets=[listener])


if __name__ == '__main__':
    main()
