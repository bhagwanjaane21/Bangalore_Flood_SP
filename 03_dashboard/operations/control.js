"use strict";

const $ = (id) => document.getElementById(id);
const LEVELS = ["Green", "Yellow", "Orange", "Red"];
const COLORS = ["#2167c5", "#0b867e", "#8158b6"];
const STATION_LABELS = ["Lake outlet", "Dasarahalli", "Gate 4"];
const SECTIONS = { overview: "Overview", telemetry: "Telemetry", alerts: "Alerts", response: "Response" };
const IST = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour12: false,
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const clock = (seconds) => `+${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const time = (iso) => `${IST.format(new Date(iso))} IST`;
const depth = (value) => value === null ? "—" : `${value.toFixed(2)} m`;
const rate = (value) => value === null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(1)} cm/min`;
const tone = (level) => level.toLowerCase();

let site;
let state;
let section;
let requestId = 0;
let controlling = false;
let selectedNode = "SENSOR_01";
let selectedEvent = null;
let chartMeasure = "depth";
let chart;
let chartSignature;
let map;
let fitted = false;
let routeLayer;
let drawRoute = false;
let dialogAction;
const markers = new Map();
const rendered = new Map();

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function text(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function show(id, value) {
  text(id, value);
  $(id).hidden = !value;
}

function redraw(key, source, draw) {
  const signature = JSON.stringify(source);
  if (rendered.get(key) === signature) return;
  rendered.set(key, signature);
  draw();
}

async function api(path, body, code) {
  const response = await fetch(`/api/${path}`, body ? {
    method: "POST", headers: { "Content-Type": "application/json", ...(code && { "X-Operator-Code": code }) },
    body: JSON.stringify(body),
  } : { cache: "no-store" });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const message = typeof error.detail === "string" ? error.detail : "The server could not complete that request.";
    throw new Error(message);
  }
  return response.json();
}

function connection(connected, label) {
  const target = $("connection");
  target.className = `connection ${connected ? "connected" : "disconnected"}`;
  if (!target.lastChild || target.lastChild.nodeType !== Node.TEXT_NODE) target.append("");
  target.lastChild.textContent = label;
}

function displayControls() {
  const sim = state?.simulation;
  const available = Boolean(sim);
  $("simulation-controls").hidden = $("input-mode").value !== "simulation";
  $("scenario").disabled = !available || controlling;
  $("play").disabled = !available || controlling;
  $("step").disabled = !available || controlling || sim.complete;
  $("reset").disabled = !available || controlling;
  if (!available) return;
  $("scenario").value = sim.scenario;
  $("speed").value = String(sim.speed);
  text("clock", clock(sim.elapsed));
  text("checkpoint", sim.label);
  $("advance-progress").max = sim.duration || 1;
  $("advance-progress").value = sim.elapsed;
  $("play").classList.toggle("playing", sim.playing);
  text("play-label", sim.playing ? "Pause" : sim.complete ? "Run again" : sim.elapsed ? "Resume" : "Run storm");
}

async function control(action) {
  if (controlling || !state) return;
  const scenario = $("scenario").value;
  const speed = Number($("speed").value);
  controlling = true;
  displayControls();
  try {
    await api("simulation", { action, scenario, speed });
    await refresh();
  } catch (error) {
    show("app-error", error.message);
  } finally {
    controlling = false;
    displayControls();
  }
}

function changeView() {
  const requested = location.hash.slice(1);
  section = Object.hasOwn(SECTIONS, requested) ? requested : "overview";
  text("section-name", SECTIONS[section]);
  for (const key of Object.keys(SECTIONS)) {
    $(key).hidden = key !== section;
    const link = document.querySelector(`nav a[href="#${key}"]`);
    if (key === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  render();
  if (section === "overview") requestAnimationFrame(() => {
    if (map) {
      map.invalidateSize({ pan: false });
      if (!fitted) fitMap();
    }
    chart?.resize();
  });
}

function fitMap() {
  if (!map || section !== "overview") return;
  const points = site.checkpoints.features.map((point) => point.geometry.coordinates.slice().reverse());
  map.fitBounds(L.latLngBounds(points), {padding: [66, 35], maxZoom: 15, animate: false});
  fitted = true;
}

const mapStyles = {
  street: { color: "#fff", weight: 1.2, opacity: .9 },
  main_road: { color: "#d6bf9d", weight: 2.4, opacity: .86 },
  water: { color: "#8fbad5", weight: 1, fillColor: "#a8d0e7", fillOpacity: .91 },
  park: { color: "#d4e3d0", weight: 1, fillColor: "#dcebd6", fillOpacity: .85 },
  waterway: { color: "#85afca", weight: 1.2, opacity: .69 },
};

async function buildMap() {
  map = L.map("map", { preferCanvas: true, scrollWheelZoom: false, attributionControl: true });
  map.attributionControl.setPrefix(false);
  map.setView([13.0527, 77.6167], 14);
  const mapBase = L.layerGroup().addTo(map);
  const points = site.checkpoints.features;
  L.polyline(points.map((point) => point.geometry.coordinates.slice().reverse()), {
    color: "#375c89", weight: 2.7, opacity: .85, dashArray: "4 7", interactive: false,
  }).addTo(map);
  routeLayer = L.polyline([], {color: "#1d72bd", weight: 4.5, dashArray: "9 6", opacity: .88, interactive: false}).addTo(map);
  for (const [i, point] of points.entries()) {
    const { id, name } = point.properties;
    const icon = L.divIcon({className: "station-marker unknown", html: String(i + 1), iconSize: [27, 27]});
    const marker = L.marker(point.geometry.coordinates.slice().reverse(), {icon, title: name, keyboard: true}).addTo(map);
    marker.bindTooltip(element("span", STATION_LABELS[i]), {permanent: true, direction: "right", className: "station-label", offset: [12, 0]});
    marker.on("click", () => {
      selectedNode = id;
      $("station-select").value = id;
      renderMap();
      if (state) {
        const station = state.stations[id];
        const popup = element("div");
        popup.append(element("strong", station.name), element("p", `${depth(station.depth)} · ${station.level}`),
          element("p", station.reason));
        const link = element("a", "View station telemetry →");
        link.href = "#telemetry";
        popup.append(link);
        L.popup().setLatLng(marker.getLatLng()).setContent(popup).openOn(map);
      }
    });
    markers.set(id, { marker, i, name, key: null });
  }
  if (section === "overview") fitMap();
  try {
    const response = await fetch("/assets/manyata-basemap.geojson");
    if (!response.ok) throw new Error(`Map response: ${response.status}`);
    const features = await response.json();
    for (const group of ["park", "water", "street", "waterway", "main_road"]) {
      L.geoJSON(features, { interactive: false, filter: (feature) => feature.properties.kind === group,
        style: () => mapStyles[group] }).addTo(mapBase).bringToBack();
    }
    map.attributionControl.addAttribution('<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>');
  } catch {
    map.attributionControl.addAttribution("Checkpoint geometry only");
  }
}

function renderMap() {
  if (!map || !state) return;
  for (const [id, data] of markers) {
    const selected = selectedNode === id;
    const key = `${state.stations[id].level}:${selected}`;
    if (data.key !== key) {
      data.key = key;
      data.marker.setIcon(L.divIcon({className: `station-marker ${tone(state.stations[id].level)}${selected ? " selected" : ""}`,
        html: String(data.i + 1), iconSize: [27, 27]}));
    }
  }
  if (routeLayer) {
    const route = state.route;
    routeLayer.setStyle({color: route.status === "detour" ? "#118673" : "#1d72bd"});
    const display = (drawRoute || route.status === "detour") && route.path.length > 0;
    routeLayer.setLatLngs(display ? route.path : []);
    $("route-map-key").hidden = !display;
  }
}

function buildChart() {
  const legend = $("chart-legend");
  STATION_LABELS.forEach((label, index) => {
    const chip = element("span");
    const dot = element("i");
    dot.style.background = COLORS[index];
    chip.append(dot, label);
    legend.append(chip);
  });
  chart = new Chart($("chart"), {
    type: "line",
    data: { datasets: [] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: "nearest", intersect: false },
      layout: { padding: {top: 4, right: 5, bottom: 3} },
      scales: {
        x: {type: "linear", ticks: {maxTicksLimit: 6, color: "#5a6e88", font: {size: 10},
          callback: (value) => state?.mode === "simulation" ? clock(value) : `${value}s`}, grid: {color: "#e7eef6"}},
        y: {ticks: {maxTicksLimit: 6, color: "#5a6e88", font: {size: 10}}, grid: {color: "#e7eef6"},
          title: {display: true, text: "Metres", color: "#5a6e88", font: {size: 10}}},
      },
      plugins: {legend: {display: false}, tooltip: {callbacks: {
        title: (points) => state?.mode === "simulation" ? clock(points[0].parsed.x) : `${points[0].parsed.x}s since startup`,
        label: ({dataset, parsed}) => `${dataset.label} · ${chartMeasure === "depth" ? depth(parsed.y) : rate(parsed.y)}`,
      }}},
    },
  });
}

function renderChart() {
  if (!chart || !state) return;
  const histories = Object.values(state.stations).map((station) => station.history);
  const signature = JSON.stringify([state.mode, state.simulation.duration, histories, chartMeasure]);
  if (signature === chartSignature) return;
  chartSignature = signature;
  const simulation = state.mode === "simulation";
  chart.options.scales.x.min = simulation ? 0 : undefined;
  chart.options.scales.x.max = simulation ? state.simulation.duration : undefined;
  chart.options.scales.x.ticks.stepSize = simulation ? 30 : undefined;
  chart.options.scales.y.min = chartMeasure === "depth" ? 0 : undefined;
  chart.options.scales.y.suggestedMax = chartMeasure === "depth" ? 2 : 45;
  chart.options.scales.y.title.text = chartMeasure === "depth" ? "Metres" : "Centimetres / min";
  const offsets = simulation ? Array.from(new Set(histories.flatMap((series) => series.map((item) => item.offset)))).sort((a, b) => a - b) : null;
  chart.data.datasets = histories.map((series, index) => {
    const byOffset = new Map(series.map((item) => [item.offset, item[chartMeasure]]));
    const points = offsets ? offsets.map((offset) => ({x: offset, y: byOffset.get(offset) ?? null})) :
      series.map((item) => ({x: item.offset, y: item[chartMeasure]}));
    return {label: STATION_LABELS[index], data: points, borderColor: COLORS[index], backgroundColor: COLORS[index],
      spanGaps: simulation ? false : site.fresh_seconds, borderWidth: 2.35, pointRadius: 3.15, pointHoverRadius: 4.5, tension: .17};
  });
  chart.update("none");
  text("chart-context", simulation ? "Scenario time · 30 seconds per observation" : "Seconds since bench session started");
}

function highestRisk() {
  const predictions = Object.values(state.risk.stations);
  const ranked = predictions.map((scores) => LEVELS.reduce((best, level) => scores[level] > scores[best] ? level : best, LEVELS[0]));
  return ranked.length ? Math.max(...ranked.map((risk) => LEVELS.indexOf(risk))) : null;
}

function renderOverview() {
  const stations = Object.values(state.stations);
  const fresh = stations.filter((station) => station.freshness === "fresh");
  const peakLevel = fresh.reduce((highest, station) => Math.max(highest, LEVELS.indexOf(station.level)), -1);
  const level = LEVELS[peakLevel] || "Unknown";
  text("metric-fresh", `${fresh.length} / ${stations.length}`);
  text("metric-level", level);
  $("metric-dot").className = `status-dot ${tone(level)}`;
  const highest = fresh.filter((station) => station.level === level);
  text("metric-station", highest.length === stations.length ? "All checkpoints" : highest.map((station) => station.position).join(" · ") || "No fresh telemetry");
  const window = state.window_seconds;
  const minutes = window?.map((seconds) => Math.ceil(seconds / 60));
  text("metric-clock", state.gate.level === "Red" ? "Gate 4 Red" : minutes ? `${minutes[0]}–${minutes[1]} min` : "—");
  text("metric-clock-note", state.gate.level === "Red" ? "Boundary sensor triggered" : window ? "Modeled time remaining · unvalidated" : "35–45 min modeled window");
  const risk = highestRisk();
  text("metric-risk", risk === null ? "—" : ["Low", "Watch", "Elevated", "High"][risk]);
  text("metric-risk-note", risk === null ? "Awaiting fresh input" : `${state.risk.latency_ms.toFixed(2)} ms · synthetic model`);
  redraw("station-cards", stations.map(({id, level, depth, rate, age_seconds, freshness}) => [id, level, depth, rate, age_seconds, freshness]), () => {
    const cards = stations.map((station) => {
      const card = element("article", undefined, `station-card ${tone(station.level)}`);
      const header = element("header");
      const naming = element("div");
      naming.append(element("small", `${station.position} · ${station.id.slice(-2)}`));
      const label = element("h3");
      const link = element("a", station.name, "station-open");
      link.href = "#telemetry";
      link.addEventListener("click", () => { selectedNode = station.id; $("station-select").value = selectedNode; });
      label.append(link);
      naming.append(label);
      header.append(naming, element("span", station.level, `level-tag ${tone(station.level)}`));
      const data = element("div", undefined, "station-data");
      const freshness = station.freshness === "fresh" ? `Fresh · ${station.age_seconds}s ago` :
        station.freshness === "stale" ? `Stale · ${station.age_seconds}s ago` : "Awaiting reading";
      data.append(element("strong", depth(station.depth)), element("p", `${rate(station.rate)} · ${freshness}`));
      card.append(header, data);
      return card;
    });
    $("station-cards").replaceChildren(...cards);
  });
  renderChart();
  renderMap();
}

function renderTelemetry() {
  const station = state.stations[selectedNode];
  const scores = state.risk.stations[selectedNode];
  const age = station.age_seconds === null ? "No observation yet" : `${station.freshness === "fresh" ? "Fresh" : "Stale"} · last observed ${station.age_seconds}s ago`;
  text("telemetry-status", age);
  const summary = element("div");
  summary.append(element("span", station.level, `level-tag ${tone(station.level)}`), "  ",
    element("strong", depth(station.depth)), ` · ${rate(station.rate)}`);
  redraw("telemetry-summary", [station.level, station.depth, station.rate, station.reason], () =>
    $("telemetry-summary").replaceChildren(summary, element("p", station.reason),
      element("p", `Depth thresholds ${station.thresholds_m.map((value) => `${value.toFixed(2)} m`).join(" · ")}`)));
  redraw("reading-table", [state.mode, station.id, station.history], () => {
    const rows = station.history.slice().reverse().map((item) => {
      const row = element("tr");
      row.append(element("td", state.mode === "simulation" ? `${clock(item.offset)} · ${time(item.time)}` : time(item.time)),
        element("td", depth(item.depth)), element("td", rate(item.rate)));
      return row;
    });
    if (!rows.length) {
      const row = element("tr");
      const cell = element("td", "No readings received.");
      cell.colSpan = 3;
      row.append(cell);
      rows.push(row);
    }
    $("reading-table").replaceChildren(...rows);
  });
  text("risk-latency", scores ? `${state.risk.latency_ms.toFixed(2)} ms for the fresh checkpoints. Class scores come from a synthetic training set.` : "Inference resumes when a fresh sample arrives.");
  redraw("risk-bars", scores, () => {
    const rows = scores ? LEVELS.map((level) => {
      const row = element("div", undefined, `risk-row ${tone(level)}`);
      const track = element("span", undefined, "bar");
      const fill = element("i");
      const percent = Math.round(scores[level] * 100);
      fill.style.width = `${percent}%`;
      track.append(fill);
      row.append(element("span", level), track, element("strong", `${percent}%`));
      return row;
    }) : [];
    $("risk-bars").replaceChildren(...rows);
  });
  text("device-state", site.device_enabled ? "Bench input enabled. Select ESP32 bench in the data source menu." : "Bench input is off for this launch. Enable the device token when starting a bench session.");
}

function currentEvent() {
  return state.events.find((event) => event.id === selectedEvent) || state.events[0];
}

function renderAlerts() {
  const preview = currentEvent();
  text("event-summary", `${state.counts.readings} readings · ${state.counts.alerts} transitions · ${state.counts.previews} previews`);
  text("telegram-state", site.telegram_enabled ? "Test chat configured" : "Telegram dry run");
  redraw("alerts", [state.run_id, state.events, preview?.id], () => {
    const rows = state.events.map((event) => {
      const button = element("button", undefined, "event");
      button.type = "button";
      button.setAttribute("aria-pressed", String(preview?.id === event.id));
      button.append(element("strong", event.station),
        element("small", `${state.mode === "simulation" ? clock(event.offset) : time(event.time)} · ${depth(event.depth)} · ${rate(event.rate)}`),
        element("span", `${event.previous} → ${event.level}`, `level-tag ${tone(event.level)}`));
      button.addEventListener("click", () => { selectedEvent = event.id; show("delivery-result", ""); renderAlerts(); });
      return button;
    });
    $("event-list").replaceChildren(...(rows.length ? rows : [element("p", "Run the storm or advance 30 seconds to see the first alert.", "empty")]));
    const message = element("div", undefined, "message");
    const delivery = { preview: "Dry run · no message sent", sent: "Delivered to configured test chat",
      attempting: "Delivery in progress", unconfirmed: "Delivery unconfirmed" };
    message.append(element("strong", preview ? delivery[preview.delivery] : "Awaiting a station alert"),
      element("pre", preview?.preview || "The preview will appear when a checkpoint changes alert level."));
    $("telegram-preview").replaceChildren(message);
  });
  $("send-telegram").hidden = !site.telegram_enabled || preview?.delivery !== "preview";
}

function renderResponse() {
  const { gate, route } = state;
  const station = state.stations.SENSOR_03;
  text("gate-station", `${depth(station.depth)} · ${rate(station.rate)} · ${station.freshness}`);
  text("gate-level", gate.level);
  $("gate-level").className = `level-tag ${tone(gate.level)}`;
  text("barrier-state", gate.actuator.barrier);
  text("pump-state", gate.actuator.pump);
  text("equipment-reason", gate.actuator.reason);
  $("arm").classList.toggle("is-lowered", gate.actuator.barrier === "Lowered");
  $("arm").classList.toggle("is-hold", gate.actuator.barrier === "Hold");
  $("pump-visual").classList.toggle("is-on", gate.actuator.pump === "On");
  $("route-result").className = `route-result ${route.status}`;
  text("route-status", {direct: "Direct route", detour: "Gate 4 bypassed", unavailable: "Route unavailable"}[route.status]);
  text("route-name", route.label);
  text("route-time", route.minutes === null ? "Wait for a verified access update." : `${route.minutes} min modeled travel time`);
  text("access-description", gate.closed_by_security ? "Operator closure active" : gate.log.length ? "Latest operator decision reopened access" : "No operator closure recorded");
  text("access-action", gate.closed_by_security ? "Record reopening" : "Record closure");
  redraw("access-log", gate.log, () => {
    const entries = gate.log.map((item) => {
      const row = element("div", undefined, "log-entry");
      row.append(element("h3", item.closed ? "Gate 4 closure recorded" : "Gate 4 reopening recorded"),
        element("p", item.note), element("p", `${item.actor} · ${time(item.time)}`));
      return row;
    });
    if (!entries.length) entries.push(element("p", "Security decisions will appear here with operator name, reason, and time.", "empty"));
    $("access-log").replaceChildren(...entries);
  });
}

function render() {
  displayControls();
  if (!state) return;
  show("nav-alert-count", state.counts.alerts ? String(state.counts.alerts) : "");
  if (section === "overview") renderOverview();
  if (section === "telemetry") renderTelemetry();
  if (section === "alerts") renderAlerts();
  if (section === "response") renderResponse();
}

async function refresh() {
  const request = ++requestId;
  const mode = $("input-mode").value;
  try {
    const next = await api(`state?mode=${mode}&alternate=${$("allow-alternate").checked}`);
    if (request !== requestId) return;
    if (state?.run_id !== next.run_id) {
      selectedEvent = null;
      show("delivery-result", "");
    }
    state = next;
    connection(true, mode === "bench" ? "Bench mode" : next.simulation.playing ? "Simulation running" : "Simulation ready");
    show("app-error", next.simulation.error || "");
    render();
  } catch (error) {
    if (request !== requestId) return;
    connection(false, "Disconnected");
    show("app-error", `Could not refresh the dashboard. ${error.message}`);
  }
}

function operatorDialog(kind) {
  if (!state) return;
  const access = kind === "access";
  dialogAction = { kind, runId: state.run_id, mode: state.mode,
    closed: !state.gate.closed_by_security, eventId: currentEvent()?.id };
  $("operator-form").reset();
  $("access-fields").hidden = !access;
  $("operator-name").required = access;
  $("operator-note").required = access;
  text("dialog-title", access ? (dialogAction.closed ? "Record Gate 4 closure" : "Record Gate 4 reopening") : "Send a Telegram test alert");
  text("dialog-description", access ? "This updates the local prototype and records who made the decision." :
    "This sends the selected message to the Telegram test chat configured for this session.");
  text("save-operator", access ? "Publish update" : "Send test alert");
  show("dialog-error", "");
  $("operator-dialog").showModal();
}

$("operator-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { kind, mode, eventId, closed, runId } = dialogAction;
  const code = $("operator-code").value.trim();
  if (state.run_id !== runId) {
    show("dialog-error", "The active run changed. Close this dialog and open it again.");
    return;
  }
  $("save-operator").disabled = true;
  try {
    if (kind === "access") await api("access", { mode, run_id: runId, closed,
      actor: $("operator-name").value, note: $("operator-note").value }, code);
    else {
      await api("telegram", { mode, event_id: eventId }, code);
      show("delivery-result", "Telegram confirmed delivery to the configured test chat.");
    }
    $("operator-dialog").close();
    await refresh();
  } catch (error) {
    show("dialog-error", error.message);
  } finally {
    $("save-operator").disabled = false;
    $("operator-code").value = "";
  }
});

$("scenario").addEventListener("change", () => control("reset"));
$("speed").addEventListener("change", () => {
  if (state?.simulation.playing) control("play");
  else if (state) control("pause");
});
$("play").addEventListener("click", () => control(state.simulation.playing ? "pause" : "play"));
$("reset").addEventListener("click", () => control("reset"));
$("step").addEventListener("click", () => control("step"));
$("input-mode").addEventListener("change", () => {
  sessionStorage.setItem("stream-source", $("input-mode").value);
  displayControls();
  refresh();
});
$("allow-alternate").addEventListener("change", refresh);
$("station-select").addEventListener("change", () => { selectedNode = $("station-select").value; render(); });
$("fit-map").addEventListener("click", fitMap);
$("show-route").addEventListener("click", () => { drawRoute = true; renderMap(); });
$("access-action").addEventListener("click", () => operatorDialog("access"));
$("send-telegram").addEventListener("click", () => operatorDialog("telegram"));
$("cancel-dialog").addEventListener("click", () => $("operator-dialog").close());
for (const [id, measure] of [["depth-view", "depth"], ["rate-view", "rate"]]) {
  $(id).addEventListener("click", () => {
    chartMeasure = measure;
    $("depth-view").setAttribute("aria-pressed", String(measure === "depth"));
    $("rate-view").setAttribute("aria-pressed", String(measure === "rate"));
    renderChart();
  });
}
window.addEventListener("hashchange", () => { changeView(); window.scrollTo(0, 0); });

async function start() {
  if (sessionStorage.getItem("stream-source") === "bench") $("input-mode").value = "bench";
  changeView();
  try {
    site = await api("site");
    const stations = site.checkpoints.features.map((item) => item.properties);
    $("station-select").replaceChildren(...stations.map((station) => new Option(station.name, station.id)));
    $("scenario").replaceChildren(...Object.entries(site.scenarios).map(([key, item]) => new Option(item.title, key)));
    buildChart();
    const mapReady = buildMap();
    await refresh();
    await mapReady;
    setInterval(() => { if (!controlling) refresh(); }, 1200);
  } catch (error) {
    connection(false, "Unavailable");
    show("app-error", `The workspace could not load. ${error.message}`);
  }
}

start();
