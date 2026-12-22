# STREAM review walkthrough · Rachenahalli to Manyata

**Opening line.** “When water starts rising upstream, what can a municipal operator investigate, and what should a commuter see before reaching the affected approach? STREAM demonstrates both decisions on one mapped corridor.”

## Start

Run from the project directory. The command below keeps bench telemetry and field logs across restarts. The terminal prints an operator code for recording exercise or field observations. Each simulation reset opens a fresh, isolated run.

```powershell
python 02_backend/stream_control.py --port 8765 --db output/stream-field.sqlite
```

Open http://127.0.0.1:8765/. If that port is occupied by this launcher, use the running instance. Omitting `--port` prints a free local URL. Keep **Storm simulation** selected for the presentation.

## Four-minute evaluator walkthrough

| Time | On screen | Presenter words |
| --- | --- | --- |
| 0:00–0:45 | Municipal desk. Fit corridor. Click the lake outlet and toggle Road crossings. | “The lake boundary, roads, mapped waterways and terrain are geographic data. The three pins are proposed sensor locations. These 46 intersections tell us where to inspect. A site visit can add a dated observation to a crossing.” |
| 0:45–1:30 | Select **Culvert inspection** and press **+30 seconds** twice. Open the inspection. | “Across two intervals, the upstream depth rose 0.45 m and the culvert depth changed only 0.01 m. STREAM opens a suspected blockage. Only an operator can record the field finding. A sensor difference alone cannot establish the cause.” |
| 1:30–2:00 | Assign the exercise to an inspector using a name, note and the local operator code. Open the record again to confirm, then resolve. Expand History. | “The queue preserves who took responsibility, what they observed, and how they closed the case. Exercise records are labeled. The lake staff gauge has its own reference and observer.” |
| 2:00–3:00 | Select **Progressing surge**, open **Commuter view**, step once. Show the direct approach of 962 m. Advance to **+1:30**. | “Gate 4 is still Yellow at 0.90 m. At the current rate it would reach 1.50 m in about 24 seconds. That is earlier than our two-minute modeled arrival at the named road, so the displayed route changes to a 2.61 km alternate. Access needs confirmation from facilities.” |
| 3:00–3:30 | Turn off **Include modeled alternate**. Then select a departure in 20 minutes. | “With no alternate the exercise withholds a path. With an arrival outside the 15-minute screening horizon, it reports unknown. We do not convert missing evidence into travel advice.” |
| 3:30–4:00 | Open **Instruments → Telemetry**, then **Alerts**. If asked about the actuator, advance to +2:30 and open **Response**. | “These panels show the timestamped readings, rates, experimental Random Forest scores, notification previews and simulated gate equipment from the same run. The available ESP32 endpoint is ready for a hardware trial.” |

For a direct comparison at a single timestamp, select **Compare departure times**, step once, and switch the commuter departure from **Now** to **10 minutes**. An 8 cm/min rise gives projected depths of 1.00 m and 1.80 m on arrival. The later departure switches to the alternate.

**Closing line.** “The digital twin is working. Before anyone relies on it in a storm, we need to survey connectivity and gate access, synchronize and calibrate the sensors, and compare the predictions with independently observed flooding.”

## Scope and evidence

| Checklist item | Available for review | Evidence required for field use |
| --- | --- | --- |
| Corridor GIS and flood-prone roads | Offline seven-layer QGIS package, lake polygon, terrain raster, mapped roads and waterways, two modeled approaches. The source panel links to BBMP and Embassy's documented October 2024 road incident. | Obtain the BBMP vector layer and reconcile it with the field. Verify the exact geometry of the previously flooded road. |
| Candidate junctions and sensor locations | 46 geometric road–waterway intersections. Each proposed station has a location rationale. An operator can log conditions and notes at a crossing. | Confirm bridges, culverts, flow direction, permissions, and sensor mounting. Map additional junctions during the walkover. |
| Sensor-to-server pipeline | Token-protected ESP32 ingest, sample validation, SQLite, station freshness, charts, alert transitions. Simulation and bench records use separate runs. | Connect and calibrate physical nodes, exercise outages and run the planned 48-hour trial. |
| Flood prediction | Rate-based arrival screening, synthetic-training Random Forest, and a rainfall–capacity calculator. The optional road screen combines forecast runoff versus capacity with observed depth and a ten-minute trend versus surveyed road height. | Measure contributing area, runoff response, drain capacity and road level relative to the sensor. Validate with real storms, including false alarms and missed events. |
| Blockage and maintenance | Two consecutive paired depth divergences open a suspicion. Queue, assignment, confirmation, dismissal, resolution and dated operator history work in SQLite. | Inspect the cause. Survey-linked station pairs and calibrated thresholds are needed for field performance. |
| Lake levels | Outlet depth is separate from manual lake staff-gauge readings. Each gauge entry includes a reference, observer and timestamp. | Install or identify a stable gauge and reference datum. |
| Commuter routing | Two connected mapped street paths. Rising risk, recorded closure, arrival time and alternate availability affect the route. Time estimates assume 12 km/h. | Confirm one-way rules, permitted access and inundation on each approach. The proposed gate sensor is roughly 630 m from the named Gate 4 Road. |
| Municipal alert, messaging and actuators | Alerts, dry-run Telegram preview, operator access log and simulated barrier/pump under Instruments. | Test the hardware and authorised notification recipients. Record operating procedures with facilities. |

The saved hourly rainfall snapshot works offline. **Fetch latest forecast** requests Open-Meteo for the corridor. A refresh failure leaves the saved data visible. Enter site measurements under **Compare runoff with drain capacity** only when they are available. The terrain raster is about 37 m per pixel here. It supports regional relief and station context. Road-edge and drain-bed measurements require a site survey.

Projector backups: [Municipal field desk](../output/STREAM-field-atlas.png) and [Commuter route desk](../output/STREAM-commuter-atlas.png). The [QGIS survey package](../01_spatial_data/Manyata-survey.zip) includes its data and source notes.
