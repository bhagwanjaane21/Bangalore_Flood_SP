"""Screen paired readings and manage field inspection records for a run."""
from contextlib import closing
from datetime import datetime, timezone

PAIRS = [('SENSOR_01', 'SENSOR_02'), ('SENSOR_02', 'SENSOR_03')]
TRANSITIONS = {'Suspected': ('Assigned', 'Dismissed'), 'Assigned': ('Confirmed', 'Dismissed'), 'Confirmed': ('Resolved',)}


def init_cases(store):
    with closing(store.connect()) as db, db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS inspection_cases (
            id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id),
            reach TEXT NOT NULL, observed REAL NOT NULL, evidence TEXT NOT NULL,
            status TEXT NOT NULL, UNIQUE(run_id,reach,observed));
        CREATE TABLE IF NOT EXISTS inspection_notes (
            id INTEGER PRIMARY KEY, case_id INTEGER NOT NULL REFERENCES inspection_cases(id),
            status TEXT NOT NULL, actor TEXT NOT NULL, note TEXT NOT NULL, time TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lake_gauge (
            id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), stage REAL NOT NULL,
            datum TEXT NOT NULL, observer TEXT NOT NULL, recorded TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS crossing_checks (
            id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), site TEXT NOT NULL,
            finding TEXT NOT NULL, note TEXT NOT NULL, observer TEXT NOT NULL, recorded TEXT NOT NULL);
        """)


def log_gauge(store, run_id, stage, datum, observer):
    with closing(store.connect()) as db, db:
        db.execute("INSERT INTO lake_gauge(run_id,stage,datum,observer,recorded) VALUES(?,?,?,?,?)",
                   (run_id, stage, datum, observer, datetime.now(timezone.utc).isoformat()))


def latest_gauge(store, run_id):
    with closing(store.connect()) as db:
        row = db.execute("SELECT stage,datum,observer,recorded FROM lake_gauge WHERE run_id=? ORDER BY id DESC LIMIT 1",
                         (run_id,)).fetchone()
        return dict(row) if row else None


def add_check(store, run_id, site, finding, observer, note):
    with closing(store.connect()) as db, db:
        db.execute("INSERT INTO crossing_checks(run_id,site,finding,note,observer,recorded) VALUES(?,?,?,?,?,?)",
                   (run_id, site, finding, note, observer, datetime.now(timezone.utc).isoformat()))


def crossing_checks(store, run_id):
    with closing(store.connect()) as db:
        return [dict(row) for row in db.execute(
            "SELECT site,finding,note,observer,recorded FROM crossing_checks WHERE run_id=? ORDER BY id DESC",
            (run_id,))]


def screen(store, run_id):
    with closing(store.connect()) as db, db:
        db.execute('BEGIN IMMEDIATE')
        for upstream, downstream in PAIRS:
            samples = db.execute("""SELECT observed,depth FROM readings WHERE run_id=? AND node_id=?
                ORDER BY observed DESC LIMIT 3""", (run_id,upstream)).fetchall()[::-1]
            rows = []
            for sample in samples:
                t = sample['observed']
                match = db.execute("""SELECT depth,observed FROM readings WHERE run_id=? AND node_id=?
                    AND observed BETWEEN ? AND ? ORDER BY ABS(observed-?), observed LIMIT 1""",
                    (run_id,downstream,t-8,t+8,t)).fetchone()
                if match:
                    rows.append(dict(t=t, upstream=sample['depth'], downstream=match['depth'], paired=match['observed']))
            if len(rows)!=3: continue
            if not all(20 <= b['t']-a['t'] <= 40 and b['paired'] > a['paired'] and b['upstream']-a['upstream'] >= .099 and
                       abs(b['downstream']-a['downstream']) <= .021 for a,b in zip(rows,rows[1:])): continue
            reach=f'{upstream} / {downstream}'
            if db.execute("SELECT 1 FROM inspection_cases WHERE run_id=? AND reach=? AND status IN ('Suspected','Assigned','Confirmed')",(run_id,reach)).fetchone(): continue
            evidence=f"Over two paired intervals upstream rose {rows[-1]['upstream']-rows[0]['upstream']:.2f} m; downstream changed {rows[-1]['downstream']-rows[0]['downstream']:+.2f} m."
            db.execute("INSERT OR IGNORE INTO inspection_cases(run_id,reach,observed,evidence,status) VALUES(?,?,?,?,'Suspected')",(run_id,reach,rows[-1]['t'],evidence))


def case_list(store,run_id):
    with closing(store.connect()) as db:
        result=[]
        for row in db.execute('SELECT * FROM inspection_cases WHERE run_id=? ORDER BY id DESC',(run_id,)):
            item=dict(row)
            item['notes']=[dict(r) for r in db.execute('SELECT status,actor,note,time FROM inspection_notes WHERE case_id=? ORDER BY id',(row['id'],))]
            item['next']=TRANSITIONS.get(item['status'],())
            result.append(item)
        return result


def update_case(store,run_id,case_id,expected,status,actor,note):
    with closing(store.connect()) as db, db:
        db.execute('BEGIN IMMEDIATE')
        row=db.execute('SELECT status FROM inspection_cases WHERE run_id=? AND id=?',(run_id,case_id)).fetchone()
        if not row or row['status']!=expected or status not in TRANSITIONS.get(expected,()):
            raise ValueError('Case changed or transition unavailable. Refresh the queue.')
        db.execute('UPDATE inspection_cases SET status=? WHERE id=?',(status,case_id))
        db.execute('INSERT INTO inspection_notes(case_id,status,actor,note,time) VALUES(?,?,?,?,?)',
                   (case_id,status,actor,note,datetime.now(timezone.utc).isoformat()))


def arrival(state,delay,alternate):
    from app.stream_engine import APPROACHES, route_for
    gate=state['stations']['SENSOR_03']
    minutes=delay+APPROACHES['gate_minutes']
    red=gate['thresholds_m'][2]
    fresh=gate['level']!='Unknown'
    trend=gate['rate']
    estimate=None
    supported=fresh and trend is not None and minutes<=15
    if supported:
        estimate=max(0,gate['depth']+trend/100*minutes)
    projected=supported and estimate>=red
    excluded=state['gate']['closed_by_security'] or gate['level']=='Red' or projected
    if not fresh or (not supported and not excluded):
        route={'status':'unavailable','label':'Arrival risk unknown','minutes':None,'path':[]}
    else:
        route=route_for(gate['level'],excluded,alternate)
    return dict(route,arrival_minutes=minutes,projection_m=round(estimate,2) if estimate is not None else None,
                projected_red=projected,threshold_m=red,
                seconds_to_red=round(max(0,red-gate['depth'])*6000/trend) if projected and trend>0 else None)
