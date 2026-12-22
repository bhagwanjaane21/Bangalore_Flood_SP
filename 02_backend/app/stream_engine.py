"""Station alert rules, experimental risk inference and digital-twin responses."""

from contextlib import closing
from datetime import datetime, timezone
import json
import math
from pathlib import Path
from random import Random
import sqlite3
from time import perf_counter

from sklearn.ensemble import RandomForestClassifier


PROJECT = Path(__file__).resolve().parents[2]
CHECKPOINTS = json.loads((PROJECT / '01_spatial_data/stream_checkpoints.geojson').read_text(encoding='utf-8'))
STATIONS = {point['properties']['id']: point['properties'] for point in CHECKPOINTS['features']}
LEVELS = ('Green', 'Yellow', 'Orange', 'Red')
FRESH_SECONDS = 90
STEP_SECONDS = 30
APPROACHES = json.loads((PROJECT / "01_spatial_data/approaches.json").read_text(encoding="utf-8"))


def now_utc():
    return datetime.now(timezone.utc)


def evaluate(previous, depth, at, thresholds):
    last = previous[-1] if previous else None
    level = last['level'] if last else 0
    elapsed = at - last['observed'] if last else None
    rate = (depth - last['depth']) * 6000 / elapsed if elapsed and elapsed <= FRESH_SECONDS else None
    prior_rate = last['rate'] if last else None
    sustained = rate is not None and prior_rate is not None and rate >= 12 and prior_rate >= 12
    threshold_level = sum(depth >= threshold for threshold in thresholds)
    target = max(threshold_level, int(sustained))
    qualifier = 0
    if target == 3:
        level, reason = 3, f'Depth {depth:.2f} m reached the Red threshold ({thresholds[2]:.2f} m).'
    elif target > level:
        level += 1
        if sustained and threshold_level == 0:
            reason = f'Two consecutive rises ≥12 cm/min. Latest rise {rate:.1f} cm/min, depth {depth:.2f} m.'
        else:
            reason = f'Depth {depth:.2f} m reached the {LEVELS[target]} band ({thresholds[target - 1]:.2f} m).'
    elif target < level and depth <= thresholds[level - 1] - 0.05 and rate is not None and rate <= 0:
        qualifier = last['clearance'] + 1
        if qualifier >= 2:
            level, qualifier = target, 0
            reason = f'Two fresh, non-rising readings below the clearance band. Returned to {LEVELS[level]}.'
        else:
            reason = f'Clearance check {qualifier}/2. Holding {LEVELS[level]} until the next qualifying sample.'
    else:
        reason = f'Depth {depth:.2f} m. {LEVELS[level]} remains active.'
    return {'level': level, 'rate': rate, 'clearance': qualifier, 'reason': reason, 'sustained': sustained}


class RiskModel:
    """Fit on reproducible synthetic combinations to demonstrate inference and latency."""

    def __init__(self):
        random = Random(42)
        features = []
        labels = []
        for _ in range(720):
            ratio = random.uniform(0, 1.45)
            rate = random.uniform(-95, 155)
            sustained = random.choice([0, 1]) if rate >= 12 else 0
            features.append([ratio, rate, sustained])
            score = ratio + max(rate, 0) * .0018 + sustained * .08
            labels.append(sum(score >= boundary for boundary in (.34, .67, 1.0)))
        self.forest = RandomForestClassifier(n_estimators=28, max_depth=7, random_state=42, n_jobs=1)
        self.forest.fit(features, labels)

    def predict(self, sequence):
        if not sequence:
            return None, 0
        start = perf_counter()
        distributions = self.forest.predict_proba(sequence)
        latency_ms = round((perf_counter() - start) * 1000, 2)
        scores = [{LEVELS[int(label)]: round(float(prob), 4)
                   for label, prob in zip(self.forest.classes_, row, strict=True)} for row in distributions]
        return scores, latency_ms


def route_for(gate_level, blocked, allow_alternate):
    if gate_level == 'Unknown' and not blocked:
        return {'status': 'unavailable', 'label': 'Awaiting fresh Gate 4 data', 'minutes': None, 'path': []}
    if gate_level == 'Red' or blocked:
        if not allow_alternate:
            return {'status':'unavailable', 'label':'No modeled alternate', 'minutes':None, 'path':[]}
        selected, label = 'detour', 'Modeled alternate approach'
    else:
        selected, label = 'direct', 'Via Manyata Gate 4 Road'
    return dict(APPROACHES[selected], status=selected, label=label)



class StreamStore:
    def __init__(self, path):
        self.path = path
        with closing(self.connect()) as db, db:
            db.executescript('''
                PRAGMA journal_mode = WAL;
                CREATE TABLE IF NOT EXISTS runs (
                    id INTEGER PRIMARY KEY, mode TEXT NOT NULL, scenario TEXT NOT NULL,
                    start REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS readings (
                    id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), node_id TEXT NOT NULL,
                    observed REAL NOT NULL, received REAL NOT NULL, depth REAL NOT NULL, rate REAL,
                    level INTEGER NOT NULL, explanation TEXT NOT NULL, sustained INTEGER NOT NULL,
                    clearance INTEGER NOT NULL, UNIQUE (run_id, node_id, observed)
                );
                CREATE INDEX IF NOT EXISTS station_readings ON readings (run_id, node_id, observed);
                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY, reading_id INTEGER NOT NULL UNIQUE REFERENCES readings(id),
                    run_id INTEGER NOT NULL REFERENCES runs(id), node_id TEXT NOT NULL,
                    previous INTEGER NOT NULL, level INTEGER NOT NULL, observed REAL NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS access_log (
                    id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id),
                    closed INTEGER NOT NULL, actor TEXT NOT NULL, note TEXT NOT NULL, recorded REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS telegram_results (
                    event_id INTEGER PRIMARY KEY REFERENCES events(id), status TEXT NOT NULL
                );
            ''')

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys = ON')
        return db

    def create_run(self, mode, scenario):
        with closing(self.connect()) as db, db:
            if mode == 'bench':
                db.execute('BEGIN IMMEDIATE')
                previous = db.execute("SELECT * FROM runs WHERE mode='bench' ORDER BY id DESC LIMIT 1").fetchone()
                if previous:
                    return dict(previous)
            start = now_utc().timestamp()
            run = db.execute('INSERT INTO runs(mode,scenario,start) VALUES (?, ?, ?)', (mode, scenario, start))
            return {'id': run.lastrowid, 'mode': mode, 'scenario': scenario, 'start': start}

    def ingest(self, run_id, observations, observed):
        """Commit an entire frame or device sample, rule transitions and previews together."""
        received = now_utc().timestamp()
        with closing(self.connect()) as db, db:
            db.execute('BEGIN IMMEDIATE')
            for node_id, depth in observations.items():
                if node_id not in STATIONS or not math.isfinite(depth) or not 0 <= depth <= 8:
                    raise ValueError('Expected a configured station and a depth from 0 to 8 metres.')
                prev = db.execute('''SELECT observed, depth, rate, level, clearance FROM readings
                    WHERE run_id=? AND node_id=? ORDER BY observed DESC LIMIT 1''', (run_id, node_id)).fetchone()
                if prev and observed <= prev['observed']:
                    if observed == prev['observed'] and depth == prev['depth']:
                        continue
                    raise ValueError('Observation time must advance for this station.')
                rule = evaluate([prev] if prev else [], depth, observed, STATIONS[node_id]['thresholds_m'])
                reading = db.execute('''INSERT INTO readings
                    (run_id,node_id,observed,received,depth,rate,level,explanation,sustained,clearance)
                    VALUES (?,?,?,?,?,?,?,?,?,?)''', (run_id, node_id, observed, received, depth,
                    rule['rate'], rule['level'], rule['reason'], rule['sustained'], rule['clearance']))
                previous_level = prev['level'] if prev else 0
                if rule['level'] != previous_level:
                    event = dict(rule, node_id=node_id, depth=depth, previous=previous_level, observed=observed)
                    db.execute('''INSERT INTO events(reading_id,run_id,node_id,previous,level,observed,payload)
                        VALUES (?,?,?,?,?,?,?)''', (reading.lastrowid, run_id, node_id, previous_level,
                        rule['level'], observed, json.dumps(event)))

    def read(self, run_id):
        with closing(self.connect()) as db, db:
            db.execute('BEGIN')
            readings = [dict(row) for row in db.execute('''SELECT * FROM (
                SELECT * FROM readings WHERE run_id=? ORDER BY observed DESC, id DESC LIMIT 180)
                ORDER BY observed,id''', (run_id,))]
            events = []
            for row in db.execute('''SELECT e.id, e.payload, t.status FROM events e
                LEFT JOIN telegram_results t ON t.event_id = e.id
                WHERE e.run_id=? ORDER BY e.id DESC LIMIT 60''', (run_id,)):
                events.append(dict(json.loads(row['payload']), id=row['id'], delivery=row['status'] or 'preview'))
            access = [dict(row) for row in db.execute('''SELECT id, closed, actor, note, recorded FROM access_log
                WHERE run_id=? ORDER BY id DESC LIMIT 20''', (run_id,))]
            counts = db.execute('''SELECT (SELECT count(*) FROM readings WHERE run_id=?) AS readings,
                (SELECT count(*) FROM events WHERE run_id=?) AS alerts''', (run_id, run_id)).fetchone()
        return readings, events, access, dict(counts)

    def publish_access(self, run_id, closed, actor, note):
        with closing(self.connect()) as db, db:
            db.execute('BEGIN IMMEDIATE')
            last = db.execute('SELECT closed FROM access_log WHERE run_id=? ORDER BY id DESC LIMIT 1',
                              (run_id,)).fetchone()
            if bool(last and last['closed']) == closed:
                raise ValueError('Access status is already set to that value.')
            db.execute('INSERT INTO access_log(run_id,closed,actor,note,recorded) VALUES (?,?,?,?,?)',
                       (run_id, closed, actor, note, now_utc().timestamp()))

    def claim_delivery(self, run_id, event_id):
        with closing(self.connect()) as db, db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT payload FROM events WHERE id=? AND run_id=?', (event_id, run_id)).fetchone()
            if row is None:
                raise ValueError('Alert is unavailable for this exercise.')
            if db.execute('SELECT 1 FROM telegram_results WHERE event_id=?', (event_id,)).fetchone():
                raise ValueError('This preview already has a Telegram delivery attempt.')
            db.execute("INSERT INTO telegram_results(event_id,status) VALUES (?, 'attempting')", (event_id,))
            return json.loads(row['payload'])

    def delivery_result(self, event_id, status):
        with closing(self.connect()) as db, db:
            db.execute('UPDATE telegram_results SET status=? WHERE event_id=?', (status, event_id))
