# STREAM project handoff

STREAM stands for **Stormwater Telemetry & Real-time Early Alert Model**. It is a local flood early-warning prototype for the Rachenahalli Lake outlet → Dasarahalli culvert → Manyata Gate 4 corridor. It gives municipal staff a way to investigate rising water and record field decisions, and gives commuters a modeled view of approach risk at arrival.

## Start in the cloned workspace

Open the clone root as the new Codex project. Run these commands from that root with a Python 3.10+ environment. Create the output directory if it is absent.

```powershell
python -m pip install -r 02_backend/requirements.txt
New-Item -ItemType Directory -Force output | Out-Null
python 02_backend/stream_control.py --port 8765 --db output/stream-field.sqlite
```

Open the URL printed in the terminal. The default bind address is `127.0.0.1`. Omit `--port` to pick a free port. The terminal prints the operator code, which can also be set with `STREAM_OPERATOR_CODE`. With `--db`, each launch starts a fresh simulation and resumes the latest bench run in that database. Omit `--db` for temporary data.

The default source is **Storm simulation** and Telegram defaults to dry run. The map, dashboard libraries, simulation inputs and saved rainfall snapshot work offline after dependencies are installed. Fetching a fresh forecast requires network access.

## How the current app works

1. The simulator injects readings at 30-second intervals. The ESP32 bench can submit readings to the same backend through `POST /api/readings` using a device token. Simulation and bench records have separate run IDs.
2. FastAPI and Pydantic handle HTTP and input validation. SQLite stores runs, telemetry, alert transitions, access decisions, Telegram results, inspection cases and notes, manual lake-gauge readings, and crossing checks.
3. The station rules use water depth, rate of rise and freshness. The 90-second freshness limit protects against stale readings. Two consecutive rises of at least 12 cm/min can raise an early Yellow warning. A Red depth triggers Red immediately. Clearing a band requires two fresh, non-rising samples below the clearance margin.
4. A scikit-learn Random Forest fits reproducible synthetic data at startup and displays experimental risk scores and inference timing. The rule engine drives the alert transitions.
5. The municipal desk shows an offline corridor atlas, proposed sensor sites, candidate crossings, inspection cases, a manual lake staff-gauge log, and rainfall and runoff screening. The optional runoff screen uses forecast rainfall and site measurements for catchment area, runoff response, drain capacity and road height. The forecast button requests Open-Meteo and preserves the saved snapshot if refresh fails.
6. Two consecutive paired depth divergences can open a suspected blockage. The operator assigns it, confirms or dismisses it, and can resolve a confirmed case. History records the actor, timestamp and note. The outlet sensor measures local depth. The lake gauge has its own reference datum and observer.
7. The commuter screen checks fresh Gate 4 data, trend, departure and arrival time, recorded closure and alternate availability. The modeled direct approach is 962 m and the alternate is 2,605 m. Travel estimates assume 12 km/h and arrival screening has a 15-minute horizon. The view can show unknown risk or withhold a route when evidence or an alternate is unavailable.
8. **Instruments** provides telemetry charts, alert history and previews, access logging, and the simulated barrier and pump. A security closure remains until an operator reopens it. To test Telegram delivery, set `STREAM_TELEGRAM_TOKEN` and `STREAM_TELEGRAM_CHAT`, pass `--enable-telegram`, then use the manual test action with the operator code and confirmation.

## Proposed monitoring points

| Station | Location | Yellow / Orange / Red depth | Assumed warning window |
| --- | --- | --- | --- |
| SENSOR_01 | Rachenahalli Lake Outlet, upstream | 0.50 / 1.00 / 1.50 m | 35–45 min |
| SENSOR_02 | Dasarahalli Culvert, midstream | 0.60 / 1.10 / 1.60 m | 15–20 min |
| SENSOR_03 | Manyata Gate 4, downstream | 0.80 / 1.20 / 1.50 m | 0–5 min |

Coordinates are stored in `01_spatial_data/stream_checkpoints.geojson`. The bands and warning windows are assumptions that need field calibration.

## Where everything lives

| Location | Contents |
| --- | --- |
| `README.md` | Main startup instructions and project overview. |
| `01_spatial_data/` | Offline QGIS project and ZIP, study notes and metadata, OpenStreetMap roads, waterways and lake boundary, 46 candidate road–waterway intersections, proposed stations, modeled approaches, elevation raster and source/relief images, saved rainfall JSON, and Python scripts that build the survey and approaches. |
| `02_backend/` | `stream_control.py` starts FastAPI/Uvicorn, serves both dashboard views, controls six simulation scenarios, handles bench ingest, refreshes the forecast and handles operator and Telegram actions. `app/stream_engine.py` implements storage, alert rules, model inference and route selection. `app/field_work.py` implements inspection, gauge and crossing records and arrival screening. `requirements.txt` lists FastAPI, Pydantic, scikit-learn and Uvicorn. |
| `03_dashboard/operations/` | `field.html/css/js` implement the municipal and commuter atlas at `/`. `index.html` and `control.css/js` implement Instruments at `/operations`. The local GeoJSON basemap and vendored Leaflet/Chart.js with licenses are included. |
| `03_dashboard/review/` | Separate earlier L1–N5 road-status rehearsal with a FastAPI launcher, static UI and recorded practice-storm replay. The current backend also loads `progressing-surge.json`, so preserve that file even if you only use the corridor app. |
| `05_docs_and_reviews/` | `STREAM_CORRIDOR_DEMO.md` is the main four-minute runbook. `JUDGE_WALKTHROUGH.md` is the three-minute judge script. `REVIEW_1_DEMO.md` describes the earlier road-status rehearsal and the missing historical `02_backend/simulate.py` launcher. The notes refer to slides, and this workspace inventory contains no slide deck. |
| `06_hardware_esp32/` | PlatformIO ESP32 DevKit project, ultrasonic sketch, example config, bench guide, and ignore rules for local config and build output. |
| `output/` | Eight screenshots for review and projector backup and the local `stream-field.sqlite` database. |

## Demos and hardware

- **Progressing surge** is the main scenario. Step with **+30 seconds** or use **Run storm**. At +1:30 in the runbook, Gate 4 is Yellow at 0.90 m and the arrival screen switches to the modeled alternate. At +2:30 Gate 4 reaches 1.65 m and the simulated response is visible.
- **Culvert inspection** opens a suspected blockage after two steps. **Compare departure times** demonstrates different arrival risks at the same observation time. **Early rate-of-rise warning**, **Sensor dropout** and **Gate 4 recovery** cover the other rule behaviors.
- Run the older rehearsal with `python 03_dashboard/review/review_demo.py`. It has **Station replay**, **Operator desk** and **Road status** views. The exercise follows report or station evidence → inspection → confirmed waterlogging → closure → clear check → reopening. Pass its own `--db` path to keep that demo's road history.
- For the ESP32, copy `src/stream_config.example.h` to private `src/stream_config.h` inside `06_hardware_esp32`. Set Wi-Fi, station ID, sensor reference height, ingest URL and matching `STREAM_DEVICE_TOKEN`. Follow the bench guide for wiring and calibration. Build with `pio run -d 06_hardware_esp32`. Run the backend bound to the laptop's private bench-network IP with `--host`, then select **ESP32 bench**. The sketch uses the median of valid ultrasonic measurements and posts every 30 seconds while connected. An accepted reading returns HTTP 202.

## GIS and field validation

Extract `01_spatial_data/Manyata-survey.zip` and open `Manyata.qgz` in QGIS. The seven georeferenced layers cover roads, waterways, the lake boundary, candidate crossings, proposed stations, modeled approaches and terrain. The project references its layers by relative path. The approximately 37 m/pixel terrain is for corridor context. See `SURVEY.md` for OpenStreetMap/ODbL, terrain and BBMP references and the documented October 2024 road incident.

Field work still includes reconciling BBMP data, verifying the flooded alignment, inspecting crossings and flow connectivity, securing mounting and access permissions, calibrating and synchronizing physical sensors, and running the planned 48-hour trial. Measure drain capacity and road levels and validate alerts and predictions against observed wet and clear conditions. The modeled routes need facilities verification for access, direction and safe passage. The proposed Gate 4 sensor is about 630 m from the named road and is used as a proxy. The practice storms, synthetic ML training, and simulated equipment are prototype evidence.

## What to carry into the clone

- This OneDrive workspace has no Git metadata or configured remote. The comparison below uses the GitHub repository you supplied.
- Keep the original workspace until you verify the clone includes both dashboards, the shared replay JSON, the spatial inputs and QGIS package, the hardware example, and the review docs and screenshots you need.
- The local SQLite snapshot contained 43 run records (42 simulation, one bench), 423 readings, 158 alert events, and one inspection case when inspected. The bench run record alone does not establish a physical deployment. The database can be created fresh. To preserve existing history, copy it with the app stopped or take a SQLite backup.
- Device, Wi-Fi and Telegram settings are local. Recreate private configuration in the new project if needed. No configured `stream_config.h` was present in the inspected workspace.
- Once cloned, use `git status` to inspect local edits and `git pull --ff-only` to bring in upstream commits on a tracking branch. Opening the folder in Codex does not automatically pull changes.

## Original workspace inventory

The 58 files below were present before this handoff was added.

```text
01_spatial_data/approaches.geojson
01_spatial_data/approaches.json
01_spatial_data/build_approaches.py
01_spatial_data/build_survey.py
01_spatial_data/crossings.geojson
01_spatial_data/Manyata-survey.zip
01_spatial_data/Manyata.qgz
01_spatial_data/rachenahalli-lake.geojson
01_spatial_data/rainfall-snapshot.json
01_spatial_data/relief.png
01_spatial_data/relief.png.aux.xml
01_spatial_data/roads.geojson
01_spatial_data/stream_checkpoints.geojson
01_spatial_data/survey.json
01_spatial_data/SURVEY.md
01_spatial_data/terrain-source.png
01_spatial_data/terrain.tif
01_spatial_data/terrain.tif.aux.xml
01_spatial_data/waterways.geojson
02_backend/app/field_work.py
02_backend/app/stream_engine.py
02_backend/requirements.txt
02_backend/stream_control.py
03_dashboard/operations/control.css
03_dashboard/operations/control.js
03_dashboard/operations/field.css
03_dashboard/operations/field.html
03_dashboard/operations/field.js
03_dashboard/operations/index.html
03_dashboard/operations/manyata-basemap.geojson
03_dashboard/operations/vendor/chart.umd.js
03_dashboard/operations/vendor/chartjs-LICENSE.md
03_dashboard/operations/vendor/leaflet-LICENSE.txt
03_dashboard/operations/vendor/leaflet.css
03_dashboard/operations/vendor/leaflet.js
03_dashboard/review/progressing-surge.json
03_dashboard/review/review_demo.py
03_dashboard/review/ui/index.html
03_dashboard/review/ui/review.css
03_dashboard/review/ui/review.js
05_docs_and_reviews/JUDGE_WALKTHROUGH.md
05_docs_and_reviews/REVIEW_1_DEMO.md
05_docs_and_reviews/STREAM_CORRIDOR_DEMO.md
06_hardware_esp32/.gitignore
06_hardware_esp32/platformio.ini
06_hardware_esp32/README.md
06_hardware_esp32/src/main.cpp
06_hardware_esp32/src/stream_config.example.h
output/STREAM-commuter-atlas.png
output/STREAM-corridor-alerts.png
output/STREAM-corridor-overview.png
output/STREAM-corridor-response.png
output/STREAM-field-atlas.png
output/stream-field.sqlite
output/STREAM-review-operator-desk.png
output/STREAM-review-road-closed.png
output/STREAM-review-station-replay.png
README.md
```

## Verified comparison with GitHub main

A path-by-path and content comparison with [GitHub main at e7347a8](https://github.com/bhagwanjaane21/Bangalore_Flood_SP/tree/e7347a8f373a46dcbe0aeee3332bac0556acabdf) found:

| Comparison | Files |
| --- | ---: |
| Local only, including this handoff | 57 |
| GitHub only | 73 |
| Same path, different contents | 2 |
| Same path and contents | 0 |

A fresh clone cannot launch the local corridor dashboard using the commands above until you bring over its local-only files. GitHub has its own backend, simulator, dashboard, notification worker, tests, spatial files and project notes. Keep the two shared paths for individual review. In particular, replacing GitHub's requirements file with the local one would remove its explicit `requests` and `numpy` entries. Leave the local database out of any commit unless you have decided to publish its contents.

### Shared paths with different contents

- `02_backend/requirements.txt`
- `README.md`

### Local-only paths

```text
01_spatial_data/Manyata-survey.zip
01_spatial_data/Manyata.qgz
01_spatial_data/SURVEY.md
01_spatial_data/approaches.geojson
01_spatial_data/approaches.json
01_spatial_data/build_approaches.py
01_spatial_data/build_survey.py
01_spatial_data/crossings.geojson
01_spatial_data/rachenahalli-lake.geojson
01_spatial_data/rainfall-snapshot.json
01_spatial_data/relief.png
01_spatial_data/relief.png.aux.xml
01_spatial_data/roads.geojson
01_spatial_data/stream_checkpoints.geojson
01_spatial_data/survey.json
01_spatial_data/terrain-source.png
01_spatial_data/terrain.tif
01_spatial_data/terrain.tif.aux.xml
01_spatial_data/waterways.geojson
02_backend/app/field_work.py
02_backend/app/stream_engine.py
02_backend/stream_control.py
03_dashboard/operations/control.css
03_dashboard/operations/control.js
03_dashboard/operations/field.css
03_dashboard/operations/field.html
03_dashboard/operations/field.js
03_dashboard/operations/index.html
03_dashboard/operations/manyata-basemap.geojson
03_dashboard/operations/vendor/chart.umd.js
03_dashboard/operations/vendor/chartjs-LICENSE.md
03_dashboard/operations/vendor/leaflet-LICENSE.txt
03_dashboard/operations/vendor/leaflet.css
03_dashboard/operations/vendor/leaflet.js
03_dashboard/review/progressing-surge.json
03_dashboard/review/review_demo.py
03_dashboard/review/ui/index.html
03_dashboard/review/ui/review.css
03_dashboard/review/ui/review.js
05_docs_and_reviews/JUDGE_WALKTHROUGH.md
05_docs_and_reviews/REVIEW_1_DEMO.md
05_docs_and_reviews/STREAM_CORRIDOR_DEMO.md
06_hardware_esp32/.gitignore
06_hardware_esp32/README.md
06_hardware_esp32/platformio.ini
06_hardware_esp32/src/main.cpp
06_hardware_esp32/src/stream_config.example.h
STREAM_PROJECT_HANDOFF.md
output/STREAM-commuter-atlas.png
output/STREAM-corridor-alerts.png
output/STREAM-corridor-overview.png
output/STREAM-corridor-response.png
output/STREAM-field-atlas.png
output/STREAM-review-operator-desk.png
output/STREAM-review-road-closed.png
output/STREAM-review-station-replay.png
output/stream-field.sqlite
```

### GitHub-only paths

```text
.gitignore
01_spatial_data/manyata_bypass_1.6km.geojson
01_spatial_data/sensors.geojson
02_backend/.env.example
02_backend/API.md
02_backend/NOTIFICATIONS.md
02_backend/README.md
02_backend/SIMULATIONS.md
02_backend/app/__init__.py
02_backend/app/alert_engine.py
02_backend/app/config.py
02_backend/app/database.py
02_backend/app/main.py
02_backend/app/ml_predictor.py
02_backend/app/review.py
02_backend/app/spatial.py
02_backend/app/telemetry.py
02_backend/continuous_sim.py
02_backend/mock_nodes.py
02_backend/notifications/__init__.py
02_backend/notifications/cli.py
02_backend/notifications/outbox.py
02_backend/notifications/transport.py
02_backend/notifications/worker.py
02_backend/notify.py
02_backend/requirements-dev.txt
02_backend/run.py
02_backend/simulate.py
02_backend/simulation/__init__.py
02_backend/simulation/cli.py
02_backend/simulation/review.py
02_backend/simulation/runner.py
02_backend/simulation/scenarios.py
02_backend/tests/conftest.py
02_backend/tests/test_alerts.py
02_backend/tests/test_notifications.py
02_backend/tests/test_phase2.py
02_backend/tests/test_review.py
02_backend/tests/test_simulation.py
02_backend/tests/test_startup.py
03_dashboard/README.md
03_dashboard/assets/dashboard.css
03_dashboard/assets/dashboard.js
03_dashboard/assets/review.css
03_dashboard/assets/review.js
03_dashboard/assets/stream-mark.svg
03_dashboard/assets/visuals.css
03_dashboard/assets/visuals.js
03_dashboard/index.html
03_dashboard/review.html
03_dashboard/review/browser-checks.json
03_dashboard/review/desktop-connection-error.jpg
03_dashboard/review/desktop-empty.jpg
03_dashboard/review/desktop-held-recovery.jpg
03_dashboard/review/desktop-recovery-timeline.jpg
03_dashboard/review/layout-checks.json
03_dashboard/review/mobile-held-recovery.jpg
03_dashboard/review/mobile-stale.jpg
03_dashboard/tests/conftest.py
03_dashboard/tests/dashboard.test.cjs
03_dashboard/tests/review.test.cjs
03_dashboard/tests/test_api_integration.py
03_dashboard/tests/visuals.test.cjs
04_notifications/telegram_bot.py
05_docs_and_reviews/backend_plan.md
05_docs_and_reviews/demo_handover.md
05_docs_and_reviews/frontend_next_task.md
05_docs_and_reviews/frontend_pr_review.md
05_docs_and_reviews/original_proposal.md
05_docs_and_reviews/phase6_rehearsal.json
05_docs_and_reviews/problem_statement.md
05_docs_and_reviews/project_workflow.md
05_docs_and_reviews/review_milestones.md
```
