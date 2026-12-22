"use strict";

const $ = (id) => document.getElementById(id);
const ist = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
const when = (iso) => `${ist.format(new Date(iso))} IST`;
const titles = {
  unknown: "Condition unknown", inspect: "Inspection requested", wet: "Waterlogging confirmed",
  close: "Closed", reopen: "Reopened", report: "Local report received", clear: "Clear check recorded",
};
const trip = {
  unknown: ["Check again before using this stretch", "Security has no recent road update."],
  inspect: ["Check back after the inspection", "Security is checking the road. Its condition is pending."],
  wet: ["Use the access instructions below", "Security has observed water on L1–N5."],
  close: ["Delay using L1–N5", "No verified alternate. Check back for a reopening update."],
  reopen: ["Follow the latest access instructions", "Security reopened L1–N5 after an on-site check."],
};
const actions = {
  report: "Record a local report", inspect: "Request an inspection", wet: "Confirm waterlogging",
  close: "Close the stretch", clear: "Record a clear on-site check", reopen: "Reopen the stretch",
};
const sampleNotes = {
  report: "A commuter reports pooling water near N5 junction.",
  inspect: "Dispatch a guard to check both junctions and report back.",
  wet: "Security observed standing water near N5. Wait for the access decision.",
  close: "Security has placed barricades at both junctions. Delay travel along L1–N5.",
  clear: "Security walked the stretch and found that standing water had cleared.",
  reopen: "Both junctions have reopened. Follow temporary directions from security.",
};
const seriesColors = ["#7eebd3", "#80bfff", "#dfa9ff"];
const stationLabels = ["Rachenahalli Lake outlet", "Dasarahalli culvert", "Manyata Gate 4"];
let activeView;
let operatorCode = sessionStorage.getItem("stream-operator-code") || "";
let operator;
let replay;
let replayPromise;
let frameIndex = 0;
let playback;
let pendingEvidence;
let lastRoad;
let roadRequest;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

async function api(path, options) {
  const response = await fetch(`/api/${path}`, options);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(typeof error.detail === "string" ? error.detail : "The update could not be loaded."),
      { status: response.status });
  }
  return response.json();
}

function showMessage(target, message = "", error = false) {
  target.hidden = !message;
  target.textContent = message;
  target.classList.toggle("error", error);
}

function renderRoad(target, record) {
  const card = node("article", "", `panel status-card state-${record.status}`);
  const [headline, advice] = trip[record.status];
  card.append(node("p", titles[record.status], "status-label"), node("h2", headline), node("p", advice, "advice"));
  const update = record.update;
  const meta = node("dl", "", "status-meta");
  for (const [name, value] of [
    ["Source", update?.source || "Awaiting a security update"],
    [record.expired ? "Last update · expired" : "Updated", update ? when(update.recorded_at) : "No update yet"],
  ]) {
    const item = node("div");
    item.append(node("dt", name), node("dd", value));
    meta.append(item);
  }
  card.append(meta);
  if (update?.note && ["wet", "close", "reopen"].includes(record.status)) {
    card.append(node("p", update.note, "status-note"));
  }
  target.replaceChildren(card);
}

function loadRoad() {
  if (roadRequest) return roadRequest;
  roadRequest = api("road").then((record) => {
    showMessage($("load-error"));
    const signature = JSON.stringify(record);
    if (lastRoad !== signature) {
      lastRoad = signature;
      renderRoad($("road-card"), record);
    }
  }).catch(() => {
    lastRoad = null;
    $("road-card").replaceChildren();
    if (activeView === "road") showMessage($("load-error"), "Road status is temporarily unavailable. Check the demo server.", true);
  }).finally(() => { roadRequest = null; });
  return roadRequest;
}

const operatorHeaders = () => ({ "X-Operator-Code": operatorCode });

function lockDesk() {
  operatorCode = "";
  sessionStorage.removeItem("stream-operator-code");
  $("unlock").hidden = false;
  $("desk").hidden = true;
}

function updateEvidenceDetail() {
  const [type, id] = $("evidence").value.split(":");
  const event = type === "report" ? operator.events.find((item) => item.id === Number(id)) : null;
  const key = $("road-action").value;
  $("evidence-field").hidden = key !== "inspect";
  showMessage($("evidence-detail"), event?.note || "");
}

function renderDesk(snapshot, suggestedAction) {
  const previousAction = $("road-action").value;
  const previousEvidence = $("evidence").value;
  operator = snapshot;
  $("unlock").hidden = true;
  $("desk").hidden = false;
  const allowed = snapshot.available_actions;
  $("road-action").replaceChildren(...allowed.map((action) => new Option(actions[action], action)));
  $("road-action").value = [pendingEvidence ? "inspect" : null, suggestedAction, previousAction,
    "inspect", allowed[0]].find((action) => allowed.includes(action));
  const reports = snapshot.events.filter((event) => event.action === "report").reverse();
  $("evidence").replaceChildren(new Option("Park security request", ""), ...reports.map((event) =>
    new Option(`Local report #${event.id} · ${when(event.recorded_at)}`, `report:${event.id}`)));
  if (pendingEvidence) {
    $("evidence").add(new Option(pendingEvidence.label, `preview:${pendingEvidence.id}`));
    $("evidence").value = `preview:${pendingEvidence.id}`;
  } else if (reports.some((event) => `report:${event.id}` === previousEvidence)) {
    $("evidence").value = previousEvidence;
  }
  updateEvidenceDetail();
  const rows = snapshot.events.slice().reverse().map((event) => {
    const item = node("li");
    item.append(node("h3", titles[event.action]), node("p", event.note),
      node("p", `${when(event.recorded_at)} · ${event.actor} · ${event.source}`, "small"));
    return item;
  });
  $("timeline").replaceChildren(...(rows.length ? rows : [node("li", "No operator updates yet.", "small")]));
  renderRoad($("desk-road"), snapshot.road);
}

async function loadDesk() {
  if (!operatorCode) return;
  try {
    const snapshot = await api("operator", { headers: operatorHeaders() });
    sessionStorage.setItem("stream-operator-code", operatorCode);
    showMessage($("unlock-error"));
    renderDesk(snapshot);
  } catch (error) {
    lockDesk();
    showMessage($("unlock-error"), error.message, true);
  }
}

$("unlock").addEventListener("submit", async (event) => {
  event.preventDefault();
  operatorCode = $("operator-code").value.trim().toUpperCase();
  $("operator-code").value = "";
  if (operatorCode) await loadDesk();
});

$("road-action").addEventListener("change", updateEvidenceDetail);
$("evidence").addEventListener("change", updateEvidenceDetail);
$("sample-note").addEventListener("click", () => {
  $("road-note").value = sampleNotes[$("road-action").value];
  $("road-note").focus();
});

$("road-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const action = $("road-action").value;
  const [type, id] = $("evidence").value.split(":");
  const body = { action, note: $("road-note").value, revision: operator.revision };
  if (action === "inspect" && type === "preview") body.preview_id = Number(id);
  if (action === "inspect" && type === "report") body.report_id = Number(id);
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const next = await api("operator", {
      method: "POST", headers: { ...operatorHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (action === "inspect") pendingEvidence = null;
    $("road-note").value = "";
    const follow = { report: "inspect", inspect: "wet", wet: "close", close: "clear", clear: "reopen" };
    renderDesk(next, follow[action]);
    showMessage($("form-result"), `${titles[action]}. Saved at ${when(next.events.at(-1).recorded_at)}.`);
  } catch (error) {
    if (error.status === 409 || error.status === 401) await loadDesk();
    const target = $("desk").hidden ? $("unlock-error") : $("form-result");
    showMessage(target, error.message, true);
  } finally {
    submit.disabled = false;
  }
});

function drawChart() {
  const canvas = $("depth-chart");
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  const pad = { x: 41, top: 13, bottom: 25, right: 22 };
  const frames = replay.frames;
  const maxTime = frames.at(-1).offset_seconds;
  const x = (seconds) => pad.x + (width - pad.x - pad.right) * seconds / maxTime;
  const y = (depth) => height - pad.bottom - (height - pad.top - pad.bottom) * depth / 2;
  ctx.font = "12px system-ui";
  ctx.fillStyle = "#adc3c4";
  ctx.strokeStyle = "#30464b";
  for (const depth of [0, .5, 1, 1.5, 2]) {
    ctx.fillText(`${depth} m`, 0, y(depth) + 4);
    ctx.beginPath();
    ctx.moveTo(pad.x, y(depth));
    ctx.lineTo(width - pad.right, y(depth));
    ctx.stroke();
  }
  ctx.textAlign = "center";
  for (const frame of frames) ctx.fillText(`${frame.offset_seconds}s`, x(frame.offset_seconds), height - 5);
  const selected = x(frames[frameIndex].offset_seconds);
  ctx.strokeStyle = "#adc3c4";
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(selected, pad.top);
  ctx.lineTo(selected, y(0));
  ctx.stroke();
  ctx.setLineDash([]);
  const shown = frames.slice(0, frameIndex + 1);
  seriesColors.forEach((color, index) => {
    const points = shown.map((frame) => [x(frame.offset_seconds), y(frame.stations[index].water_depth_m)]);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (const [left, top] of points) ctx.lineTo(left, top);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(...points.at(-1), 4, 0, 2 * Math.PI);
    ctx.fill();
  });
}

function renderFrame(index) {
  frameIndex = index;
  const frame = replay.frames[index];
  $("replay-offset").textContent = `Scenario time +${frame.offset_seconds} s`;
  $("replay-checkpoint").textContent = frame.label;
  Array.from($("replay-controls").children).forEach((button, position) =>
    button.setAttribute("aria-pressed", String(position === index)));
  $("station-list").replaceChildren(...frame.stations.map((station, position) => {
    const level = station.alert_level.toLowerCase();
    const item = node("article", "", `station station-${level}`);
    const heading = node("h3", stationLabels[position]);
    heading.style.color = seriesColors[position];
    const depth = node("p", `${station.water_depth_m.toFixed(2)} m`, "station-depth");
    depth.append(node("span", station.alert_level, "station-level"));
    item.append(heading, depth, node("p", `${station.node_id} · ${station.data_status} at checkpoint`, "small"));
    return item;
  }));
  const previews = frame.previews.map((preview) => {
    const details = node("details");
    const position = frame.stations.findIndex((station) => station.node_id === preview.node_id);
    const summary = `${stationLabels[position]} · ${preview.previous_level} → ${preview.new_level}`;
    const button = node("button", "Use for inspection request", "quiet");
    button.type = "button";
    button.addEventListener("click", () => {
      pendingEvidence = { id: preview.event_id, label: summary };
      location.hash = "operator";
    });
    details.append(node("summary", summary), node("pre", preview.text), button);
    return details;
  });
  $("preview-list").replaceChildren(...(previews.length ? previews : [node("p", "No alert transitions at this checkpoint.", "small")]));
  drawChart();
}

function stopPlayback() {
  clearInterval(playback);
  playback = null;
  $("replay-play").textContent = "Play at 5×";
}

$("replay-play").addEventListener("click", () => {
  if (playback) {
    stopPlayback();
    return;
  }
  if (frameIndex === replay.frames.length - 1) renderFrame(0);
  $("replay-play").textContent = "Pause replay";
  playback = setInterval(() => {
    renderFrame(frameIndex + 1);
    if (frameIndex === replay.frames.length - 1) stopPlayback();
  }, 6000);
});

async function loadReplay() {
  replayPromise ??= api("replay").then((record) => {
    replay = record;
    $("replay-date").textContent = `Recorded simulation · ${when(replay.observed_start)}`;
    const controls = replay.frames.map((frame, index) => {
      const button = node("button", `+${frame.offset_seconds}s · ${frame.label}`);
      button.type = "button";
      button.addEventListener("click", () => { stopPlayback(); renderFrame(index); });
      return button;
    });
    $("replay-controls").replaceChildren(...controls);
    const { readings, transitions, previews } = replay.counts;
    $("replay-counts").textContent = `Full run · ${readings} readings · ${transitions} alert transitions · ${previews} dry-run previews`;
    $("replay-content").hidden = false;
  }).catch((error) => { replayPromise = null; throw error; });
  await replayPromise;
  if (activeView === "replay") renderFrame(frameIndex);
}

async function route() {
  const hash = location.hash.slice(1);
  const view = ["road", "operator", "replay"].includes(hash) ? hash : "road";
  activeView = view;
  showMessage($("load-error"));
  stopPlayback();
  for (const current of ["road", "operator", "replay"]) $(`${current}-view`).hidden = current !== view;
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === `#${view}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  try {
    if (view === "road") await loadRoad();
    if (view === "operator") await loadDesk();
    if (view === "replay") await loadReplay();
  } catch (error) {
    if (activeView === view) showMessage($("load-error"), error.message, true);
  }
}

window.addEventListener("hashchange", route);
window.addEventListener("resize", () => { if (activeView === "replay" && replay) drawChart(); });
setInterval(() => { if (activeView === "road") loadRoad(); }, 2000);
route();
