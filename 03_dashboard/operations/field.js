"use strict";

const $ = id => document.getElementById(id);
const names = ["Lake outlet", "Dasarahalli culvert", "Manyata Gate 4"];
const reasons = [
  "Observe a rise near the proposed lake outlet before it reaches the culvert.",
  "Compare the culvert approach with the outlet to flag a possible restriction.",
  "Observe the gate approach where a municipal or security access decision is needed."
];
const colors = {Green:"#256b4c", Yellow:"#9b6b03", Orange:"#bd511a", Red:"#ab3141", Unknown:"#62706a"};
const dateLabel = value => new Intl.DateTimeFormat("en-IN", {
  timeZone:"Asia/Kolkata", month:"short", day:"numeric", hour:"2-digit", minute:"2-digit"
}).format(new Date(value)) + " IST";
const depth = value => value == null ? "Awaiting sample" : value.toFixed(2) + " m";
let site, survey, state, map, bounds, route, journeyEnds, edit, view, request = 0, busy = false;
let queueKey, routeKey;
let gaugeRun, checkRun, checksKey;
const crossingsById = new Map();
const pins = new Map();
const stationRows = new Map();
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function message(value) {
  $("problem").textContent = value;
  $("problem").hidden = !value;
}
async function json(url, body, code) {
  const options = body ? {method:"POST", headers:{"Content-Type":"application/json", ...(code && {"X-Operator-Code":code})}, body:JSON.stringify(body)} : {cache:"no-store"};
  const response = await fetch(url, options);
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))).detail;
    throw new Error(typeof detail === "string" ? detail : "Request failed (" + response.status + ").");
  }
  return response.json();
}
function popup(point, i) {
  const id = point.properties.id, station = state?.stations[id];
  const box = el("div");
  box.append(el("strong",point.properties.name),el("p", "Proposed " + point.properties.position.toLowerCase() + " checkpoint · " + survey.elevations[id] + " m terrain elevation"),el("p",reasons[i]));
  if (station) box.append(el("p",station.level + " · " + depth(station.depth) + " · " + station.freshness + " · " + (state.mode === "bench" ? "bench" : "simulation")));
  return box;
}
function fit() {
  if (!map) return;
  const area = view === "commuter" ? L.latLngBounds(site.approaches.direct.path).extend(site.approaches.detour.path).extend(pins.get("SENSOR_03").getLatLng()) : bounds;
  map.fitBounds(area, {padding:[22,18], animate:false});
}
function initMap(base, lake, crossings) {
  map = L.map("atlas-map",{preferCanvas:true,zoomSnap:.25,scrollWheelZoom:false}).setView([13.054,77.615],15);
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution('© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a>');
  L.control.scale({imperial:false}).addTo(map);
  const terrain = L.imageOverlay("/api/survey/relief",survey.bounds,{opacity:.25}).addTo(map);
  const water = L.layerGroup().addTo(map);
  const parks = f => f.properties.kind === "park";
  L.geoJSON(base,{filter:parks,interactive:false,style:{fillColor:"#b9c8a8",fillOpacity:.65,color:"#adbda3",weight:.7}}).addTo(map);
  L.geoJSON(base,{filter:f => ["street","main_road"].includes(f.properties.kind),interactive:false, style:f => ({
    color:f.properties.kind === "main_road" ? "#b8a37e" : "#fbf8ef",weight:f.properties.kind === "main_road" ? 3 : 1.7,opacity:.95
  })}).addTo(map);
  L.geoJSON(base,{filter:f => ["waterway","water"].includes(f.properties.kind),interactive:false,style:{color:"#519394",weight:2,fillColor:"#96bfbe",fillOpacity:.7}}).addTo(water);
  const shore = L.geoJSON(lake,{style:{color:"#4e8d90",weight:1.5,fillColor:"#9cc8c7",fillOpacity:.95}}).bindTooltip("Rachenahalli Lake").addTo(water);
  bounds = shore.getBounds();
  L.marker(bounds.getCenter(),{interactive:false,icon:L.divIcon({className:"water-label",html:"Rachenahalli Lake",iconSize:[104,20],iconAnchor:[52,10]})}).addTo(water);
  const candidates = L.geoJSON(crossings,{pointToLayer:(_,p) => L.circleMarker(p,{radius:4,color:"#813e23",weight:1,fillColor:"#dd9859",fillOpacity:.9}),
    onEachFeature:(f,l) => {
      const {site:id,road} = f.properties;
      crossingsById.set(id,{road,marker:l});
      l.bindPopup(() => {
        const box = el("div"), record = state?.crossing_checks.find(item => item.site === id);
        box.append(el("b",road),el("p",record ? record.finding+" · "+dateLabel(record.recorded)+" · "+state.mode : "Mapped road–waterway intersection. Field check pending."));
        if (view === "municipal" && state) {
          const button = el("button","Record field check");
          button.onclick = () => openCheck(id); box.append(button);
        }
        return box;
      });
    }});
  for (const [id,c] of Array.from(crossingsById).sort((a,b) => a[1].road.localeCompare(b[1].road))) {
    $("check-site").add(new Option(c.road+" · "+id,id));
  }
  [["relief",terrain],["water",water],["cross",candidates]].forEach(([id,layer]) => {
    $(id).onchange = () => $(id).checked ? layer.addTo(map) : map.removeLayer(layer);
  });
  route = L.polyline([],{color:"#944e28",dashArray:"7 5",weight:4}).addTo(map);
  journeyEnds = L.layerGroup();
  const path = site.approaches.direct.path;
  [[path[0],"Start"],[path[path.length-1],"Destination"]].forEach(([pos,label]) =>
    L.circleMarker(pos,{radius:5,weight:2,color:"#fff",fillColor:"#77391e",fillOpacity:1})
      .bindTooltip(label,{permanent:true,direction:"left",className:"place-label"}).addTo(journeyEnds));
  if (view === "commuter") journeyEnds.addTo(map);
  site.checkpoints.features.forEach((f,i) => {
    const id = f.properties.id, pos = L.GeoJSON.coordsToLatLng(f.geometry.coordinates);
    bounds.extend(pos);
    const marker = L.marker(pos,{title:f.properties.name,icon:L.divIcon({className:"pin",html:String(i+1),iconSize:[24,24],iconAnchor:[12,12]})})
      .addTo(map).bindTooltip(names[i],{permanent:true,direction:"right",offset:[10,0],className:"place-label"}).bindPopup(() => popup(f,i));
    pins.set(id,marker);
    const row = el("button",null,"station");
    row.append(el("b",(i+1) + "  " + f.properties.name),el("em"),el("span"));
    row.onclick = () => { map.panTo(pos); marker.openPopup(); };
    $("stations").append(row);
    stationRows.set(id,row);
    const h = el("div",null,"height-row");
    h.append(el("span",names[i]),el("b",survey.elevations[id] + " m"));
    $("heights").append(h);
  });
  $("fit").onclick = fit;
  fit();
}
function renderRain(data, updated = false) {
  $("rain").replaceChildren();
  const hours = data.hourly.time;
  const future = hours.findIndex(t => Date.parse(t+"Z") >= Date.parse(data.retrieved));
  const selector = el("select");
  selector.setAttribute("aria-label","Forecast hour");
  for (let i=Math.max(0,future);i<hours.length;i++) {
    if (Number.isFinite(data.hourly.precipitation[i])) selector.add(new Option(dateLabel(hours[i]+"Z"),i));
  }
  const amount = el("div",null,"rain-value");
  const explain = el("p",(updated ? "Open-Meteo hourly forecast." : "Archived Open-Meteo hourly total.")+" Retrieved " + dateLabel(data.retrieved) + ". Storm replay uses its own readings.");
  const latest = el("button","Fetch latest forecast");
  latest.type = "button";
  const notice = el("p");
  notice.setAttribute("role","status");
  latest.onclick = async () => {
    latest.disabled = true; notice.textContent = "Checking Open-Meteo…";
    try { renderRain(await json("/api/forecast/latest"),true); }
    catch(e) { notice.textContent=e.message; latest.disabled=false; }
  };
  function change() {
    const rain = data.hourly.precipitation[Number(selector.value)];
    amount.textContent = rain.toFixed(1) + " mm";
    $("runoff-result").textContent = "";
    $("capacity-form").onsubmit = event => {
      event.preventDefault();
      const flow = rain * Number($("area").value) * Number($("coefficient").value) / 360;
      const ratio = flow / Number($("capacity").value);
      let result = "Hourly runoff estimate " + flow.toFixed(3) + " m³/s · " + Math.round(ratio*100) + "% of entered capacity.";
      if ($("spill").value && state) {
        const station = state.stations[$("risk-station").value];
        const time = Date.parse(state.now), hourEnd = Date.parse(hours[selector.value]+"Z");
        const overlap = time >= hourEnd-3600000 && time+600000 <= hourEnd;
        if (station.freshness !== "fresh" || station.rate == null) {
          result += " Road screening needs two recent station readings.";
        } else if (state.mode === "bench" && (!overlap || !updated)) {
          result += " For a combined bench estimate, fetch a forecast hour covering the next 10 minutes.";
        } else {
          const spill = Number($("spill").value);
          const reached = Math.max(station.depth,station.depth+station.rate/100*10) >= spill;
          const flags = Number(ratio >= 1)+Number(reached);
          result += " "+(state.mode === "simulation" ? "What-if exercise" : "Bench screening")+" at "+dateLabel(state.now)+" · "+station.name+". "+flags+" of 2 screening conditions: "+
            (ratio >= 1 ? "runoff meets or exceeds capacity" : "runoff below capacity")+"; "+
            (reached ? "current depth or 10-minute trend reaches " : "10-minute trend remains below ")+depth(spill)+" above sensor zero. Actual road depth requires observation.";
        }
      }
      $("runoff-result").textContent = result;
    };
  }
  selector.onchange = change;
  $("rain").append(amount,selector,explain,latest,notice);
  if (future >= 0 && selector.options.length) change();
  else { amount.textContent = "Awaiting valid forecast hours"; $("capacity-form").onsubmit = e => e.preventDefault(); $("runoff-result").textContent = ""; }
}
function switchView() {
  const hash = location.hash.slice(1);
  if (["telemetry","alerts","response","overview"].includes(hash)) { location.replace("/operations#"+hash); return; }
  view = hash === "commuter" ? "commuter" : "municipal";
  $("headline").textContent = view === "commuter" ? "Commuter route desk" : "Municipal field desk";
  for (const id of ["municipal","commuter"]) {
    $(id).hidden = id !== view;
    const link = document.querySelector('nav [href="#'+id+'"]');
    if (id === view) link.setAttribute("aria-current","page"); else link.removeAttribute("aria-current");
  }
  $("map-caption").textContent = view === "municipal" ? "Proposed checkpoints numbered from outlet to gate. Crossings are survey candidates." : "Dashed line follows mapped streets. Access permissions, one-way restrictions and passability require a field check.";
  if (journeyEnds) view === "commuter" ? journeyEnds.addTo(map) : map.removeLayer(journeyEnds);
  if (state) renderJourney();
  fit();
  if (map) window.scrollTo(0,0);
}
function openCase(item) {
  edit = {item, run:state.run_id, mode:state.mode};
  $("case-form").reset();
  $("case-title").textContent = displayReach(item.reach) + " · " + item.status + " · " + edit.mode;
  $("to").replaceChildren(...item.next.map(s => new Option(s,s)));
  $("save-error").textContent = "";
  $("editor").showModal();
}
function openCheck(id) {
  if (!state) return;
  checkRun = {mode:state.mode,run_id:state.run_id};
  $("check-form").reset();
  $("check-site").value = id || "";
  $("check-mode").textContent = state.mode === "simulation" ? "Training observation · Saved to this storm run." : "Manual field observation · Timestamped at entry.";
  $("check-error").textContent = "";
  $("check-dialog").showModal();
}
function renderChecks() {
  const records = state.crossing_checks, key = JSON.stringify([state.mode,state.run_id,records]);
  if (key === checksKey) return;
  checksKey = key;
  $("checks-summary").textContent = "Crossing field checks · "+records.length;
  $("checks-log").replaceChildren();
  for (const [id,c] of crossingsById) {
    c.marker.setStyle({fillColor:records.some(r => r.site === id) ? "#6e4479" : "#dd9859"});
  }
  for (const r of records) {
    $("checks-log").append(el("p",r.finding+" · "+crossingsById.get(r.site)?.road+" · "+r.site+" · "+r.observer+" · "+dateLabel(r.recorded)+" · "+r.note));
  }
  if (!records.length) $("checks-log").append(el("p","No crossing observations recorded for this data source and run."));
}
function displayReach(reach) {
  return reach.split(" / ").map(id => state.stations[id]?.name || id).join(" → ");
}
function renderCases() {
  const records = state.inspections, key = JSON.stringify([state.mode,state.run_id,records]);
  if (key === queueKey) return;
  queueKey = key;
  const order = {Confirmed:0,Assigned:1,Suspected:2,Resolved:3,Dismissed:4};
  const sorted = records.slice().sort((a,b) => order[a.status]-order[b.status] || b.observed-a.observed);
  $("case-count").textContent = sorted.filter(x => x.next.length).length + " open";
  $("queue").replaceChildren();
  if (!records.length) $("queue").append(el("p",state.mode === "simulation" ? "No inspection signal in this run. Use Culvert inspection to replay a paired rise." : "No inspection records in this bench session.","quiet"));
  sorted.forEach(item => {
    const card = el("article",null,"case");
    card.append(el("small",item.status.toUpperCase()+" · "+(state.mode === "simulation" ? "EXERCISE" : "BENCH")),el("h3",displayReach(item.reach)),el("p",item.evidence));
    if (item.notes.length) {
      const log = el("details");
      log.append(el("summary","History · "+item.notes.length));
      item.notes.forEach(n => log.append(el("p",dateLabel(n.time)+" · "+n.actor+" · "+n.status+" · "+n.note)));
      card.append(log);
    }
    if (item.next.length) {
      const action = el("button","Update inspection");
      action.onclick = () => openCase(item);
      card.append(action);
    }
    $("queue").append(card);
  });
}
function renderJourney() {
  const a = state.arrival, gate = state.stations.SENSOR_03;
  const key = JSON.stringify([view,state.mode,a,gate.level,gate.depth,state.gate.closed_by_security]);
  if (routeKey === key) return;
  routeKey = key;
  route.setLatLngs(view === "commuter" ? a.path : []);
  const card = el("div",null,"journey");
  card.append(el("small",(state.mode === "simulation" ? "SIMULATION" : "BENCH")+" · MODELED ROUTE"),el("h3",a.label+(a.minutes ? " · "+a.minutes+" min" : "")),
    el("p","Gate 4 observation · "+gate.level+" · "+depth(gate.depth)));
  const reason = state.gate.closed_by_security ? "An operator has recorded a gate closure." : gate.level === "Red" ? "The proposed gate station is already at Red." : a.projected_red ? "If the current rise holds, the station reaches "+depth(a.threshold_m)+" in about "+a.seconds_to_red+" seconds, before arrival." : a.projection_m == null ? "Arrival screening needs two recent readings at the gate station and an arrival within 15 minutes." : "The projected depth is below the station’s Red threshold.";
  card.append(el("p",reason));
  if (a.projection_m != null && !a.projected_red) card.append(el("p","At the named road in "+a.arrival_minutes+" min · "+depth(a.projection_m)+" projected · "+depth(a.threshold_m)+" Red threshold."));
  if (a.length_m) card.append(el("p",(a.length_m/1000).toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2})+" km on mapped streets · assumed "+site.approaches.speed_kmh+" km/h."));
  card.append(el("p","The proposed sensor is about "+Math.round(site.approaches.station_to_named_road_m/10)*10+" m from the named road. This exercise uses it as a proxy. Confirm access with security."));
  $("journey").replaceChildren(card);
}
function render() {
  const simulation = state.mode === "simulation", s = state.simulation;
  $("controls").hidden = !simulation;
  $("phase").textContent = s.label+" · +"+Math.floor(s.elapsed/60)+":"+String(s.elapsed%60).padStart(2,"0");
  $("scenario").value = s.scenario;
  $("play").textContent = s.playing ? "Pause" : s.complete ? "Replay storm" : "Run storm";
  $("step").disabled = busy || s.complete;
  for (const [id,row] of stationRows) {
    const st = state.stations[id];
    row.children[1].textContent = depth(st.depth)+(st.observed_at ? " · "+st.freshness+" · "+st.age_seconds+" s ago" : " · ESP32 bench");
    row.children[2].className = "band "+st.level;
    row.children[2].textContent = st.level;
    pins.get(id).getElement().style.backgroundColor = colors[st.level];
  }
  const g = state.lake_gauge;
  $("lake-level").textContent = g ? depth(g.stage)+" relative to "+g.datum+" · "+g.observer+" · "+dateLabel(g.recorded)+(simulation ? " · Exercise" : " · Manual entry") : "Awaiting a referenced lake-level reading.";
  renderCases(); renderChecks(); renderJourney();
}
async function refresh() {
  const token = ++request;
  try {
    const q = new URLSearchParams({mode:$("mode").value,departure:$("delay").value,alternate:String($("alternate").checked)});
    const data = await json("/api/state?"+q);
    if (token !== request) return;
    if (state && (state.run_id !== data.run_id || state.mode !== data.mode)) $("runoff-result").textContent = "";
    state = data; render(); message("");
  } catch (e) { if (token === request) { message("Updates paused. "+e.message); } }
}
async function control(action) {
  if (busy) return;
  busy = true; ++request;
  for (const id of ["scenario","play","step","reset"]) $(id).disabled = true;
  try {
    await json("/api/simulation",{action,scenario:$("scenario").value,speed:5});
  } catch(e) { message(e.message); }
  finally {
    busy = false;
    for (const id of ["scenario","play","step","reset"]) $(id).disabled = false;
    await refresh();
  }
}
async function start() {
  if (sessionStorage.getItem("stream-source") === "bench") $("mode").value = "bench";
  switchView();
  const [settings,context,base,lake,crossings,rain] = await Promise.all(["/api/site","/api/survey/context","/assets/manyata-basemap.geojson","/api/survey/lake","/api/survey/crossings","/api/survey/rain"].map(url => json(url)));
  site = settings; survey = context;
  for (const [key,s] of Object.entries(site.scenarios)) $("scenario").add(new Option(s.title,key));
  initMap(base,lake,crossings); renderRain(rain);
  $("scenario").onchange = () => control("reset");
  $("reset").onclick = () => control("reset");
  $("step").onclick = () => control("step");
  $("play").onclick = () => control(state?.simulation.playing ? "pause" : "play");
  for (const id of ["alternate","delay"]) $(id).onchange = refresh;
  $("mode").onchange = () => { sessionStorage.setItem("stream-source",$("mode").value); refresh(); };
  window.addEventListener("hashchange",switchView);
  $("cancel").onclick = () => $("editor").close();
  $("new-check").onclick = () => openCheck();
  $("check-cancel").onclick = () => $("check-dialog").close();
  $("check-form").onsubmit = async e => {
    e.preventDefault();
    const submit = e.submitter; submit.disabled = true;
    try {
      await json("/api/crossing-check",{...checkRun,site:$("check-site").value,finding:$("finding").value,observer:$("check-observer").value,note:$("check-note").value},$("check-code").value);
      $("check-code").value = ""; $("check-dialog").close(); map.closePopup(); await refresh();
    } catch(error) { $("check-error").textContent = error.message; } finally { submit.disabled = false; }
  };
  $("log-stage").onclick = () => {
    if (!state) return;
    gaugeRun = {mode:state.mode,run_id:state.run_id};
    $("gauge-form").reset();
    $("gauge-mode").textContent = state.mode === "simulation" ? "Exercise entry · Saved to this storm run." : "Manual observation · Read the gauge now and identify its reference.";
    $("gauge-error").textContent = "";
    $("gauge-dialog").showModal();
  };
  $("gauge-cancel").onclick = () => $("gauge-dialog").close();
  $("gauge-form").onsubmit = async e => {
    e.preventDefault();
    const submit = e.submitter; submit.disabled = true;
    try {
      await json("/api/lake-gauge",{...gaugeRun,stage:Number($("stage").value),datum:$("datum").value,observer:$("observer").value},$("gauge-code").value);
      $("gauge-code").value = ""; $("gauge-dialog").close(); await refresh();
    } catch(error) { $("gauge-error").textContent = error.message; } finally { submit.disabled = false; }
  };
  $("case-form").onsubmit = async e => {
    e.preventDefault();
    const submit = e.submitter; submit.disabled = true;
    try {
      await json("/api/inspection/"+edit.item.id,{mode:edit.mode,run_id:edit.run,expected:edit.item.status,status:$("to").value,actor:$("actor").value,note:$("note").value},$("code").value);
      $("code").value = ""; $("editor").close(); await refresh();
    } catch(error) { $("save-error").textContent = error.message; } finally { submit.disabled = false; }
  };
  await refresh();
  setInterval(() => { if (!busy && !document.hidden) refresh(); },1800);
}
start().catch(e => message("Could not load the field desk. "+e.message));
