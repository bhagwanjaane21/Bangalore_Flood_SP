# STREAM Review 1 rehearsal

For the corridor architecture and objectives shown in the current slides, use the [corridor demo](STREAM_CORRIDOR_DEMO.md). This file describes the earlier L1–N5 road-status rehearsal.

## What the evaluators will see

**Pitch:** STREAM turns a station warning or a local report into a timestamped road update that a commuter can act on. The pilot stretch is L1 junction to N5 junction inside Embassy Manyata Business Park. A station warning tells security where to inspect. A local check and an operator decision determine the road update.

| Part of the proposal | Evidence for Review 1 | Next milestone |
| --- | --- | --- |
| Study area and monitoring locations | L1–N5 pilot candidate and three proposed monitoring points. The prototype shows a junction schematic. | Verify the junction alignment, gate access and drainage connections with park facilities. |
| Telemetry, rules and alerts | Six checkpoints from a verified `progressing-surge` simulation. The bundled 22 November run contains 18 virtual readings, nine rule transitions and nine dry-run previews. | Run the original simulator from a complete checkout. Bench-test a physical node and calibrate at approved sites. |
| Operator and commuter workflow | Working local FastAPI and SQLite demo. Request inspection from station evidence or a local report, confirm waterlogging, close, log a clear check, then reopen. The commuter sees the status, source, IST update time and travel guidance. | Confirm who can publish access decisions and test the workflow with park security and commuters. |
| Forecasts, blockage cases and routing | Pilot follow-on work. The prototype advises commuters to delay using a closed stretch when alternate access is unverified. | Collect wet and clear outcomes across storms, verify drainage links and alternate routes, then test performance and field procedures. |

## Launch from the project root

```powershell
python 03_dashboard/review/review_demo.py
```

Use Python 3.10 or newer with FastAPI and Uvicorn. The browser UI and replay files are local. Open the URL printed by the terminal, then open a second tab on the same URL. Keep one tab on **Road status** and use the other for **Station replay** and **Operator desk**. The operator code is printed in the same terminal. The road record starts fresh each time you launch. Use `--db path/to/review.db` to retain the history across launches.

## Three-minute presentation

1. **0:00–0:25. Road status.** Point to L1–N5 and the **Condition unknown** card. “The commuter needs the affected stretch, the time of the update, and what to do.”
2. **0:25–1:05. Station replay.** Select **+30s · Upstream advisory**, then **+90s · Downstream advisory**. Gate 4 shows **0.90 m / Yellow**. Open the **Manyata Gate 4** notification and point to the reading, threshold decision and dry-run label. “This station signal gives security a reason to inspect the road.”
3. **1:05–2:15. Operator desk.** Click **Use for inspection request**, then unlock the desk. For each action, click **Use rehearsal details** and **Save update**. Demonstrate **Request an inspection → Confirm waterlogging → Close the stretch**. Point to the commuter card changing to **Closed**, its source and update time, and **No verified alternate**. The actions are preselected in sequence after each save.
4. **2:15–3:00. Road recovery.** Save **Record a clear on-site check** and show that the commuter still sees **Closed**. Save **Reopen the stretch** and show **Reopened** with the security directions. “Road access changes when security publishes that decision.”

For questions about local runoff or quiet stations, start a fresh rehearsal and select **Record a local report** on the operator desk. The commuter card stays **Condition unknown**. Choose **Request an inspection**, then select the saved report as its source. A pending or observed road status expires after 30 minutes in this demo. An active closure stays in force until security reopens it.

## Before presenting

Spend 10–15 minutes running the flow once on the presentation laptop and checking that the Gate 4 preview opens. Restart the server afterward for a clean road record. Keep the browser zoom at a level readable on the projector. The original `02_backend/simulate.py` referenced in the guide is absent from this workspace, so use the launcher above. The bundled replay embeds checkpoints and dry-run messages checked against the 22 November telemetry and delivery databases. The operator and commuter views share a road record updated during the demo.

If you need a backup on the projector, the rehearsal screenshots show the [Gate 4 replay](../output/STREAM-review-station-replay.png), the [operator's closure decision](../output/STREAM-review-operator-desk.png), and the [commuter's closure card](../output/STREAM-review-road-closed.png).

**Closing line:** “For Review 1 we can show how a simulated station signal and a security inspection become a usable road update. The next milestone is to verify the stretch and collect real road observations with park facilities.”
