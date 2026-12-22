"""Run the local STREAM Review 1 prototype against a saved station replay."""

import argparse
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import secrets
import socket
import sqlite3
from tempfile import TemporaryDirectory
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import uvicorn


HERE = Path(__file__).resolve().parent
FRESH_FOR = timedelta(minutes=30)
ROAD_ACTIONS = {'inspect', 'wet', 'close', 'reopen'}


class RoadAction(BaseModel):
    action: Literal['report', 'inspect', 'wet', 'clear', 'close', 'reopen']
    note: str = Field(min_length=8, max_length=240)
    revision: int = Field(ge=0)
    preview_id: int | None = None
    report_id: int | None = None


def connect(path):
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    return db


def events(db):
    return [dict(row) for row in db.execute('SELECT * FROM road_events ORDER BY id')]


def utc_now():
    return datetime.now(timezone.utc)


def is_fresh(record, now):
    return record is not None and now - datetime.fromisoformat(record['recorded_at']) < FRESH_FOR


def road_status(history, now):
    latest = next((item for item in reversed(history) if item['action'] in ROAD_ACTIONS), None)
    last_closure = next((item for item in reversed(history)
                         if item['action'] in {'close', 'reopen'}), None)
    if last_closure and last_closure['action'] == 'close':
        latest = last_closure
    state = 'unknown'
    if latest and (latest['action'] == 'close' or is_fresh(latest, now)):
        state = latest['action']
    return {'status': state, 'update': latest, 'expired': latest is not None and state == 'unknown'}


def available_actions(history, now):
    current = road_status(history, now)['status']
    actions = ['report']
    if current == 'close':
        last_close = next(item for item in reversed(history) if item['action'] == 'close')
        latest_check = next((item for item in reversed(history)
                             if item['action'] in {'wet', 'clear'}), None)
        actions.extend(['wet', 'clear'])
        if is_fresh(latest_check, now) and latest_check['id'] > last_close['id'] and latest_check['action'] == 'clear':
            actions.append('reopen')
        return actions
    if current not in {'inspect', 'wet'}:
        actions.append('inspect')
    actions.extend(['wet', 'close'])
    return actions


def operator_snapshot(history, now):
    return {'road': road_status(history, now), 'events': history,
            'revision': history[-1]['id'] if history else 0,
            'available_actions': available_actions(history, now)}


def create_app(db_path, operator_code):
    replay = json.loads((HERE / 'progressing-surge.json').read_text(encoding='utf-8'))
    with closing(connect(db_path)) as db, db:
        db.execute('''CREATE TABLE IF NOT EXISTS road_events (
            id INTEGER PRIMARY KEY, action TEXT NOT NULL, note TEXT NOT NULL,
            recorded_at TEXT NOT NULL, actor TEXT NOT NULL, source TEXT NOT NULL
        )''')
    alerts = {
        preview['event_id']: (preview, next(station for station in frame['stations']
                                            if station['node_id'] == preview['node_id']))
        for frame in replay['frames'] for preview in frame['previews']
    }
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.mount('/ui', StaticFiles(directory=HERE / 'ui'), name='ui')

    def operator_only(x_operator_code: str = Header(default='')):
        if not secrets.compare_digest(x_operator_code.encode(), operator_code.encode()):
            raise HTTPException(401, 'Enter the operator code printed in the demo terminal.')

    @app.get('/')
    def index():
        return FileResponse(HERE / 'ui/index.html')

    @app.get('/api/replay')
    def read_replay():
        return replay

    @app.get('/api/road')
    def read_road():
        with closing(connect(db_path)) as db:
            road = road_status(events(db), utc_now())
        if road['update'] and road['update']['action'] == 'inspect':
            road['update']['note'] = ''
        return JSONResponse(road, headers={'Cache-Control': 'no-store'})

    @app.get('/api/operator', dependencies=[Depends(operator_only)])
    def read_operator():
        with closing(connect(db_path)) as db:
            return JSONResponse(operator_snapshot(events(db), utc_now()),
                                headers={'Cache-Control': 'no-store'})

    @app.post('/api/operator', dependencies=[Depends(operator_only)])
    def post_operator(payload: RoadAction):
        note = payload.note.strip()
        if len(note) < 8:
            raise HTTPException(422, 'Enter an observation or reason of at least 8 characters.')
        with closing(connect(db_path)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            history = events(db)
            now = utc_now()
            snapshot = operator_snapshot(history, now)
            if payload.revision != snapshot['revision']:
                raise HTTPException(409, 'The road record changed. Review the latest update and try again.')
            if payload.action not in snapshot['available_actions']:
                raise HTTPException(409, 'That action is unavailable for the current road record.')

            source = {'report': 'Local report relayed to security', 'inspect': 'Park security request',
                      'wet': 'On-site security observation', 'clear': 'On-site security observation',
                      'close': 'Park security closure', 'reopen': 'Park security reopening'}[payload.action]
            if (payload.preview_id is not None or payload.report_id is not None) and payload.action != 'inspect':
                raise HTTPException(422, 'Only an inspection request can cite a report or replay alert.')
            if payload.preview_id is not None and payload.report_id is not None:
                raise HTTPException(422, 'Choose one source for the inspection request.')
            if payload.preview_id is not None:
                if payload.preview_id not in alerts:
                    raise HTTPException(422, 'The replay alert was not found.')
                preview, station = alerts[payload.preview_id]
                source = (f"Station replay · {station['node_id']} · {preview['new_level'].title()} · "
                          f"{station['water_depth_m']:.2f} m")
            if payload.report_id is not None:
                if not any(item['id'] == payload.report_id and item['action'] == 'report' for item in history):
                    raise HTTPException(422, 'The local report was not found.')
                source = f'Local report #{payload.report_id} relayed to security'
            db.execute('INSERT INTO road_events (action,note,recorded_at,actor,source) VALUES (?,?,?,?,?)',
                       (payload.action, note, now.isoformat(), 'Demo park security', source))
            return operator_snapshot(events(db), now)

    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=0, help='Local port. Use 0 to choose a free port.')
    parser.add_argument('--db', type=Path, help='Optional SQLite path to keep road history across launches.')
    args = parser.parse_args()
    code = secrets.token_hex(3).upper()
    with TemporaryDirectory(prefix='stream-review-') as temp, socket.socket() as listener:
        app = create_app(args.db or Path(temp) / 'road.db', code)
        listener.bind(('127.0.0.1', args.port))
        port = listener.getsockname()[1]
        print(f'\nSTREAM Review 1  http://127.0.0.1:{port}\nOperator code     {code}\n', flush=True)
        server = uvicorn.Server(uvicorn.Config(app, log_level='warning'))
        server.run(sockets=[listener])


if __name__ == '__main__':
    main()
