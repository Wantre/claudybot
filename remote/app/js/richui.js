// Affichage riche des réponses : blocs ```cbui (JSON) -> vraie carte (vectorielle, tracé routier réel), trajets, produits,
// lieux, liens, tableau, boutons. Tout le texte est échappé, les liens doivent être http(s), les images passent par /api/img
// (relais du PC, CSP intacte), la carte par /api/vt (OpenFreeMap relayé et mis en cache par le PC), le tracé par /api/geo/route.
import { locale } from "./i18n.js";
import { esc, haptic } from "./ui.js";
import { icon } from "./icons.js";

const okUrl = (u) => (typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
const img = (u, cls = "", alt = "") => (okUrl(u) ? `<img class="${cls}" src="/api/img?u=${encodeURIComponent(u)}" alt="${esc(alt)}" loading="lazy" decoding="async">` : "");
const num = (x) => (typeof x === "number" && isFinite(x) ? x : typeof x === "string" && x.trim() !== "" && isFinite(+x) ? +x : null);
const ext = (u, label, cls = "cbx-pill") => (okUrl(u) ? `<a class="${cls}" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${label}</a>` : "");
const J = (u) => fetch(u, { credentials: "same-origin" }).then((r) => r.json());
const fmtMin = (m) => (m == null ? "" : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, "0")}`);
const fr = (x, d = 1) => x.toLocaleString(locale(), { maximumFractionDigits: d });

// ------------------------------------------------------------------ modes de transport : icônes au trait
const SV = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const MI = {
  train: SV('<rect x="5" y="3" width="14" height="13" rx="3"/><path d="M5 10h14M9 16l-2 4M15 16l2 4M8.5 13h.01M15.5 13h.01"/>'),
  car: SV('<path d="M4 15l1.6-5.1A2 2 0 0 1 7.5 8.5h9a2 2 0 0 1 1.9 1.4L20 15v3H4z"/><path d="M7 18v2M17 18v2M7.5 14.5h.01M16.5 14.5h.01"/>'),
  bike: SV('<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l3.5-7H15l3 7M12 16l3-7M8 6h3"/>'),
  walk: SV('<circle cx="13" cy="4.5" r="1.8"/><path d="M10 21l2-6 3 3v3M12 15l-1-5 4-1 2 4 2 1M11 10l-3 2v3"/>'),
  bus: SV('<rect x="5" y="3" width="14" height="15" rx="2.5"/><path d="M5 11h14M8 18v2M16 18v2M8.5 14.5h.01M15.5 14.5h.01"/>'),
  plane: SV('<path d="M21 15.5v-2l-8-5V4a1.5 1.5 0 0 0-3 0v4.5l-7 5v2l7-2v4l-2 1.5V20l3.5-1 3.5 1v-1.5L13 17v-4z"/>'),
  boat: SV('<path d="M3 18c2 1.4 4 1.4 6 0s4-1.4 6 0 4 1.4 6 0M5 15l1-5h12l1 5M9 10V6h6v4"/>'),
  bag: SV('<path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'),
};
const MODES = [[/v[ée]lo|bike|cycl/i, "bike"], [/pied|marche|walk/i, "walk"], [/voiture|car\b|auto|taxi|vtc|covoit|driv/i, "car"],
  [/avion|vol\b|plane|flight|a[ée]rien/i, "plane"], [/bus|car_bus|autocar/i, "bus"], [/bateau|ferry|boat/i, "boat"], [/train|tgv|ter|rer|m[ée]tro|tram|transilien|ouigo|intercit/i, "train"]];
const kindOf = (m) => { for (const [re, k] of MODES) if (re.test(String(m || ""))) return k; return "car"; };
const modeIc = (m) => `<span class="cbx-mi">${MI[kindOf(m)]}</span>`;
const ROAD = { car: "voiture", bike: "vélo", walk: "à pied" };
const TRAVEL = { car: "driving", bike: "bicycling", walk: "walking" };

// liens Google Maps (ouvre l'appli Google Maps du téléphone)
const llTxt = (p) => `${fr(p.lat, 6).replace(",", ".")},${fr(p.lon, 6).replace(",", ".")}`;
const gDir = (a, b, mode) => `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(a.name || llTxt(a))}&destination=${encodeURIComponent(b.name || llTxt(b))}&travelmode=${TRAVEL[kindOf(mode)] || "transit"}`;
const gPlace = (p) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name ? [p.name, p.address].filter(Boolean).join(", ") : llTxt(p))}`;

// ------------------------------------------------------------------ données de carte : points, vraie route
const pointsOf = (arr) => (Array.isArray(arr) ? arr : []).map((m, i) => ({ lat: num(m && m.lat), lon: num(m && (m.lon ?? m.lng)), label: (m && (m.label || m.name)) || String(i + 1), desc: (m && (m.desc || m.address)) || "" })).filter((m) => m.lat != null && m.lon != null);
const lineOf = (arr) => (Array.isArray(arr) ? arr : []).map((p) => [num(p && p[0]), num(p && p[1])]).filter((p) => p[0] != null && p[1] != null);
const geocode = async (q) => { try { const r = await J(`/api/geo/search?q=${encodeURIComponent(q)}&limit=1`); const x = r.results && r.results[0]; return x ? { lat: x.lat, lon: x.lon, label: q } : null; } catch { return null; } };
function arc(a, b) {   // tracé indicatif en courbe (avion) : pas de faux itinéraire
  const out = [], mx = (a.lat + b.lat) / 2 + (b.lon - a.lon) * 0.12, my = (a.lon + b.lon) / 2 - (b.lat - a.lat) * 0.12;
  for (let t = 0; t <= 1.0001; t += 1 / 48) out.push([(1 - t) ** 2 * a.lat + 2 * (1 - t) * t * mx + t * t * b.lat, (1 - t) ** 2 * a.lon + 2 * (1 - t) * t * my + t * t * b.lon]);
  return out;
}
async function resolveRoute(s, mode) {
  const m = s.map || {};
  let pts = pointsOf(m.markers);
  if (pts.length < 2) {
    if (!s.from || !s.to) return pts.length ? { pts, line: [], dashed: false } : null;
    const [a, b] = await Promise.all([geocode(s.from), geocode(s.to)]);
    if (!a || !b) return null;
    pts = [a, b];
  }
  pts[0].name = s.from || pts[0].label; pts[pts.length - 1].name = s.to || pts[pts.length - 1].label;
  pts[0].role = "start"; pts[pts.length - 1].role = "end";
  const given = lineOf(m.route), k = kindOf(mode);
  if (given.length >= 30) return { pts, line: given, dashed: false };
  if (ROAD[k]) {
    try {
      const r = await J(`/api/geo/route?p=${pts.slice(0, 10).map(llTxt).join(";")}&mode=${encodeURIComponent(ROAD[k])}`);
      if (r.route && r.route.length > 1) return { pts, line: r.route, dashed: false, km: r.distance_km, min: r.duration_min, road: true };
    } catch { /* tracé indicatif ci-dessous */ }
  }
  const a = pts[0], b = pts[pts.length - 1];
  return { pts, line: k === "plane" ? arc(a, b) : pts.map((p) => [p.lat, p.lon]), dashed: true };
}

// ------------------------------------------------------------------ vraie carte (MapLibre + OpenFreeMap relayé par le PC)
const V = "/vendor/maplibre-6.21.0/", OFM = "https://tiles.openfreemap.org/";
let libP = null, glOk = null;
const lib = () => libP || (libP = (() => { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = V + "maplibre-gl.css"; document.head.append(l); return import(V + "maplibre-gl.mjs"); })());
const hasGL = () => glOk ?? (glOk = (() => { try { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch { return false; } })());
const isDark = () => document.documentElement.dataset.theme === "dark";
const accent = () => (getComputedStyle(document.documentElement).getPropertyValue("--terra").trim() || "#D97757");
function bbox(g) {
  const all = [...g.pts.map((p) => [p.lat, p.lon]), ...(g.line || [])];
  let [s, w, n, e] = [90, 180, -90, -180];
  all.forEach(([a, b]) => { s = Math.min(s, a); n = Math.max(n, a); w = Math.min(w, b); e = Math.max(e, b); });
  if (n - s < 0.004) { s -= 0.004; n += 0.004; } if (e - w < 0.006) { w -= 0.006; e += 0.006; }
  return [[w, s], [e, n]];
}
async function glMap(el, g, { interactive, pad = 36 }) {
  const ml = await lib(), ac = accent(), dark = isDark();
  const map = new ml.Map({
    container: el, style: OFM + "styles/" + (dark ? "dark" : "positron"), interactive, attributionControl: false,
    transformRequest: (url) => ({ url: url.startsWith(OFM) ? location.origin + "/api/vt/" + url.slice(OFM.length) : url }),
    bounds: bbox(g), fitBoundsOptions: { padding: pad, maxZoom: 15 }, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
    fadeDuration: 0, canvasContextAttributes: { preserveDrawingBuffer: !interactive, antialias: true },
  });
  map.addControl(new ml.AttributionControl({ compact: true }), "bottom-right");
  if (interactive) map.touchZoomRotate.disableRotation();
  map.on("load", () => {
    map.resize(); map.fitBounds(bbox(g), { padding: pad, maxZoom: 15, animate: false });
    // noms en français quand la carte les a (sinon le nom local)
    for (const l of map.getStyle().layers || []) {
      if (l.type !== "symbol") continue;
      const tf = map.getLayoutProperty(l.id, "text-field");
      if (tf && JSON.stringify(tf).includes("name")) map.setLayoutProperty(l.id, "text-field", ["coalesce", ["get", "name:fr"], ["get", "name"]]);
    }
    if (g.line && g.line.length > 1) {
      map.addSource("r", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: g.line.map(([a, b]) => [b, a]) } } });
      map.addLayer({ id: "r-case", type: "line", source: "r", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": dark ? "#141312" : "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 4, 6, 15, 11] } });
      map.addLayer({ id: "r", type: "line", source: "r", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": ac, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 3.5, 15, 6.5], ...(g.dashed ? { "line-dasharray": [0.1, 2] } : {}) } });
    }
    const numbered = g.pts.length > 2 || g.numbered;
    map.addSource("p", { type: "geojson", data: { type: "FeatureCollection", features: g.pts.map((p, i) => ({ type: "Feature", properties: { i, n: String(i + 1), end: p.role === "end" ? 1 : 0, start: p.role === "start" ? 1 : 0 }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } })) } });
    map.addLayer({ id: "p", type: "circle", source: "p", paint: {
      "circle-radius": numbered ? 11 : ["case", ["==", ["get", "end"], 1], 7, 6],
      "circle-color": numbered ? ac : ["case", ["==", ["get", "start"], 1], dark ? "#1d1c1a" : "#ffffff", ac],
      "circle-stroke-color": numbered ? (dark ? "#1d1c1a" : "#ffffff") : ["case", ["==", ["get", "start"], 1], ac, dark ? "#1d1c1a" : "#ffffff"],
      "circle-stroke-width": numbered ? 2.5 : 3 } });
    if (numbered) map.addLayer({ id: "pn", type: "symbol", source: "p", layout: { "text-field": ["get", "n"], "text-font": ["Noto Sans Bold"], "text-size": 12, "text-allow-overlap": true, "icon-allow-overlap": true }, paint: { "text-color": "#ffffff" } });
  });
  return map;
}
// aperçu dans le fil : la carte réelle figée en image (fluide au défilement, aucun contexte WebGL gardé) ; un appui l'ouvre en grand
function preview(box, g, meta) {
  box.className = "cbx-map"; box.setAttribute("role", "button"); box.tabIndex = 0;
  box.setAttribute("aria-label", "Ouvrir la carte" + (meta.title ? " : " + meta.title : ""));
  box.innerHTML = `<div class="cbx-map-gl"></div><span class="cbx-map-open" aria-hidden="true">${icon("route")}</span>`;
  const open = () => { haptic(6); openMap(g, meta); };
  box.onclick = open; box.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
  if (!hasGL()) { rasterMap(box.firstElementChild, g); box.onclick = null; return; }
  const el = box.firstElementChild;
  const start = () => glMap(el, g, { interactive: false }).then((map) => {
    const done = () => {
      try {
        const url = map.getCanvas().toDataURL("image/png");
        const im = new Image(); im.alt = ""; im.className = "cbx-map-img"; im.decoding = "async"; im.src = url;
        im.onload = () => { map.remove(); el.replaceChildren(im, Object.assign(document.createElement("span"), { className: "cbx-attr", textContent: "© OpenMapTiles © OpenStreetMap" })); box.dataset.ready = "1"; };
      } catch { box.dataset.ready = "1"; }
    };
    let t = setTimeout(done, 9000);
    map.once("idle", () => { clearTimeout(t); t = null; requestAnimationFrame(done); });
  }).catch((e) => { console.warn("carte", e); rasterMap(el, g); box.dataset.ready = "1"; });
  // ne se dessine qu'une fois visible
  const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { io.disconnect(); start(); } }, { rootMargin: "300px" });
  io.observe(box);
}
let fsOpen = null;
function openMap(g, meta) {
  if (fsOpen) fsOpen();
  const d = document.createElement("div");
  d.className = "cbx-fs"; d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true"); d.setAttribute("aria-label", meta.title || "Carte");
  d.innerHTML = `<div class="cbx-fs-map"></div><button type="button" class="cbx-fs-x" aria-label="Fermer la carte">${icon("x")}</button>
    <div class="cbx-fs-card"><div class="cbx-fs-info">${meta.info || ""}</div>${meta.go ? `<a class="cbx-go" href="${esc(meta.go)}" target="_blank" rel="noopener noreferrer">${icon("route")}<span>${esc(meta.goLabel || "Ouvrir dans Google Maps")}</span></a>` : ""}</div>`;
  document.body.append(d);
  requestAnimationFrame(() => d.classList.add("on"));
  let map = null;
  const close = () => { if (!d.isConnected) return; fsOpen = null; d.classList.remove("on"); window.removeEventListener("keydown", key); window.removeEventListener("popstate", pop); setTimeout(() => { try { map && map.remove(); } catch { /* */ } d.remove(); }, 200); };
  const key = (e) => { if (e.key === "Escape") { e.preventDefault(); history.state && history.state.cbmap ? history.back() : close(); } };
  const pop = () => close();
  history.pushState({ ...(history.state || {}), cbmap: 1 }, "");
  window.addEventListener("popstate", pop); window.addEventListener("keydown", key);
  d.querySelector(".cbx-fs-x").onclick = () => (history.state && history.state.cbmap ? history.back() : close());
  fsOpen = close;
  if (!hasGL()) { rasterMap(d.querySelector(".cbx-fs-map"), g); return; }
  glMap(d.querySelector(".cbx-fs-map"), g, { interactive: true, pad: { top: 70, bottom: 170, left: 40, right: 40 } }).then((m) => {
    map = m;
    m.on("click", "p", (e) => {
      const p = g.pts[e.features[0].properties.i]; if (!p) return; haptic(5);
      d.querySelector(".cbx-fs-info").innerHTML = `<b>${esc(p.name || p.label)}</b>${p.desc ? `<small>${esc(p.desc)}</small>` : ""}`;
      const a = d.querySelector(".cbx-go"); if (a && meta.place) a.href = gPlace({ ...p, name: p.name || p.label, address: p.desc });
    });
    m.on("mouseenter", "p", () => (m.getCanvas().style.cursor = "pointer")); m.on("mouseleave", "p", () => (m.getCanvas().style.cursor = ""));
  }).catch(() => rasterMap(d.querySelector(".cbx-fs-map"), g));
}

// ------------------------------------------------------------------ repli sans WebGL : tuiles raster OSM (glisser, zoom)
const T = 256;
const px = (lat, lon, z) => { const s = T * 2 ** z, r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180; return [((lon + 180) / 360) * s, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * s]; };
function rasterMap(el, g) {
  el.innerHTML = `<div class="cbx-r"><div class="cbx-tiles"></div><svg class="cbx-rline" aria-hidden="true"><polyline/></svg><div class="cbx-pins"></div><span class="cbx-attr">© OpenStreetMap</span></div>`;
  const m = el.firstElementChild, tiles = m.querySelector(".cbx-tiles"), pins = m.querySelector(".cbx-pins"), poly = m.querySelector("polyline");
  const pts = [...g.pts.map((p) => [p.lat, p.lon]), ...(g.line || [])];
  let z = 2, cx = 0, cy = 0;
  const fit = () => {
    const W = m.clientWidth || 320, H = m.clientHeight || 200; let lo, hi;
    for (z = 16; z > 1; z--) { lo = [1e12, 1e12]; hi = [-1e12, -1e12]; pts.forEach(([a, b]) => { const [x, y] = px(a, b, z); lo = [Math.min(lo[0], x), Math.min(lo[1], y)]; hi = [Math.max(hi[0], x), Math.max(hi[1], y)]; }); if (hi[0] - lo[0] < W - 60 && hi[1] - lo[1] < H - 60) break; }
    [cx, cy] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  };
  const draw = () => {
    const W = m.clientWidth || 320, H = m.clientHeight || 200, ox = cx - W / 2, oy = cy - H / 2, n = 2 ** z, need = new Set();
    for (let tx = Math.floor(ox / T); tx <= Math.floor((ox + W) / T); tx++) for (let ty = Math.floor(oy / T); ty <= Math.floor((oy + H) / T); ty++) {
      if (ty < 0 || ty >= n) continue; const k = `${z}/${((tx % n) + n) % n}/${ty}`; need.add(k);
      let t = tiles.querySelector(`[data-k="${k}"]`);
      if (!t) { t = document.createElement("img"); t.dataset.k = k; t.alt = ""; t.draggable = false; t.src = `/api/tiles/${k}.png`; tiles.append(t); }
      t.style.transform = `translate(${tx * T - ox}px, ${ty * T - oy}px)`;
    }
    [...tiles.children].forEach((t) => { if (!need.has(t.dataset.k)) t.remove(); });
    poly.setAttribute("points", (g.line || []).map(([a, b]) => { const [x, y] = px(a, b, z); return `${(x - ox).toFixed(1)},${(y - oy).toFixed(1)}`; }).join(" "));
    if (g.dashed) poly.classList.add("dash");
    pins.innerHTML = ""; g.pts.forEach((p, i) => { const [x, y] = px(p.lat, p.lon, z), s = document.createElement("span"); s.className = "cbx-rpin" + (p.role === "start" ? " start" : ""); s.textContent = g.pts.length > 2 ? i + 1 : ""; s.style.transform = `translate(${x - ox}px, ${y - oy}px)`; pins.append(s); });
  };
  const ptr = new Map();
  m.addEventListener("pointerdown", (e) => { m.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); });
  m.addEventListener("pointermove", (e) => { if (!ptr.has(e.pointerId)) return; const [a, b] = ptr.get(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); cx -= e.clientX - a; cy -= e.clientY - b; draw(); });
  m.addEventListener("pointerup", (e) => ptr.delete(e.pointerId));
  requestAnimationFrame(() => { fit(); draw(); });
}

// ------------------------------------------------------------------ rendus par type
const head = (s, sub = "") => (s.title || sub ? `<header class="cbx-h">${s.title ? `<b>${esc(s.title)}</b>` : ""}${sub ? `<small>${sub}</small>` : ""}</header>` : "");

function rMap(box, s) {
  const pts = pointsOf(s.markers);
  if (!pts.length) { box.remove(); return; }
  box.innerHTML = `${head(s)}<div class="cbx-mapslot"></div>`;
  const g = { pts, line: lineOf(s.route), dashed: false, numbered: pts.length > 1 };
  const one = pts.length === 1 ? { ...pts[0], name: pts[0].label, address: pts[0].desc } : null;
  preview(box.querySelector(".cbx-mapslot"), g, { title: s.title, info: `<b>${esc(s.title || (one ? one.name : "Carte"))}</b>`, place: true, go: one ? gPlace(one) : gDir({ ...pts[0], name: pts[0].label }, { ...pts[pts.length - 1], name: pts[pts.length - 1].label }, "voiture") });
}

function rRoute(box, s) {
  const opts = Array.isArray(s.options) ? s.options.slice(0, 20) : [];
  let mode = s.mode || (opts[0] && opts[0].mode) || "";
  const from = s.from || "", to = s.to || "";
  const sum = (o) => [o.depart || o.arrive ? o.label : null, o.changes != null ? (+o.changes ? `${o.changes} correspondance${o.changes > 1 ? "s" : ""}` : "Direct") : null, o.distance].filter(Boolean).map(esc).join(" · ");
  box.innerHTML = `<div class="cbx-mapslot cbx-mapslot-wait"></div>
    <div class="cbx-od">${from || to ? `<div class="cbx-od-l"><span class="cbx-od-a">${esc(from)}</span><span class="cbx-od-b">${esc(to)}</span></div>` : `<b class="cbx-od-t">${esc(s.title || "Trajet")}</b>`}<span class="cbx-eta" hidden></span></div>
    ${opts.length ? `<ol class="cbx-opts">${opts.map((o, i) => `<li class="cbx-opt">
      <button type="button" class="cbx-opt-main" aria-expanded="false" data-i="${i}">${modeIc(o.mode || mode)}
        <span class="cbx-opt-c"><b>${o.depart || o.arrive ? `${esc(o.depart || "")}${o.arrive ? ` – ${esc(o.arrive)}` : ""}` : esc(o.label || o.mode || "Option")}</b><small>${sum(o)}</small></span>
        <span class="cbx-opt-r">${o.price ? `<b>${esc(o.price)}</b>` : ""}${o.duration ? `<small>${esc(o.duration)}</small>` : ""}</span></button>
      <div class="cbx-opt-more" hidden>${Array.isArray(o.steps) && o.steps.length ? `<ol class="cbx-steps">${o.steps.slice(0, 30).map((t) => `<li>${esc(typeof t === "string" ? t : t.text || JSON.stringify(t))}</li>`).join("")}</ol>` : ""}${ext(o.url, `Réserver ${icon("share")}`, "cbx-pill cbx-pill-acc")}</div></li>`).join("")}</ol>` : ""}
    <div class="cbx-foot"></div>`;
  const slot = box.querySelector(".cbx-mapslot"), foot = box.querySelector(".cbx-foot"), eta = box.querySelector(".cbx-eta");
  let G = null;
  const paintFoot = () => {
    if (!G || G.pts.length < 2) { foot.innerHTML = from && to ? ext(gDir({ name: from }, { name: to }, mode), `${icon("route")}Itinéraire dans Google Maps`, "cbx-pill cbx-pill-go") : ""; return; }
    foot.innerHTML = ext(gDir(G.pts[0], G.pts[G.pts.length - 1], mode), `${icon("route")}Itinéraire dans Google Maps`, "cbx-pill cbx-pill-go");
  };
  box.querySelectorAll(".cbx-opt-main").forEach((b) => (b.onclick = () => {
    const mo = b.nextElementSibling, open = mo.hidden; mo.hidden = !open; b.setAttribute("aria-expanded", open); haptic(4);
    if (open) { mode = opts[+b.dataset.i].mode || mode; paintFoot(); }
  }));
  paintFoot();
  resolveRoute(s, mode).then((g) => {
    if (!g || !g.pts.length) { slot.remove(); return; }
    G = g; slot.classList.remove("cbx-mapslot-wait"); paintFoot();
    if (g.road && g.min != null) { eta.hidden = false; eta.textContent = `${fmtMin(g.min)} · ${fr(g.km)} km`; }
    const info = `<b>${esc(s.title || [from, to].filter(Boolean).join(" → ") || "Trajet")}</b><small>${g.road ? `Par la route : ${fmtMin(g.min)} · ${fr(g.km)} km` : g.dashed ? "Tracé indicatif : ouvrez Google Maps pour l'itinéraire exact" : ""}</small>`;
    preview(slot, g, { title: s.title || "Trajet", info, go: gDir(g.pts[0], g.pts[g.pts.length - 1], mode), goLabel: "Itinéraire dans Google Maps" });
  }).catch(() => slot.remove());
}

function rProducts(box, s) {
  const it = (Array.isArray(s.items) ? s.items : []).slice(0, 30);
  const card = (p) => {
    const inner = `<span class="cbx-prod-img">${img(p.image, "", p.title) || `<span class="cbx-noimg">${MI.bag}</span>`}${p.badge ? `<span class="cbx-badge">${esc(p.badge)}</span>` : ""}</span>
      <span class="cbx-prod-t">${esc(p.title || p.name || "")}</span>
      ${p.price ? `<span class="cbx-prod-p"><b>${esc(p.price)}</b>${p.old_price ? `<s>${esc(p.old_price)}</s>` : ""}</span>` : ""}
      ${num(p.rating) != null ? `<span class="cbx-prod-r"><span class="cbx-star" aria-hidden="true">★</span>${fr(Math.max(0, Math.min(5, num(p.rating))))}${num(p.reviews) != null ? ` <span>(${num(p.reviews).toLocaleString(locale())})</span>` : ""}</span>` : ""}
      ${p.merchant ? `<span class="cbx-prod-s">${esc(p.merchant)}</span>` : ""}`;
    return okUrl(p.url) ? `<a class="cbx-prod" role="listitem" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : `<div class="cbx-prod" role="listitem">${inner}</div>`;
  };
  box.innerHTML = `${head(s, `${it.length} résultat${it.length > 1 ? "s" : ""}`)}<div class="cbx-rail" role="list">${it.map(card).join("")}</div>`;
  box.querySelectorAll(".cbx-prod-img img").forEach((i) => (i.onerror = () => { const sp = document.createElement("span"); sp.className = "cbx-noimg"; sp.innerHTML = MI.bag; i.replaceWith(sp); }));
}

function rPlaces(box, s) {
  const it = (Array.isArray(s.items) ? s.items : []).slice(0, 30);
  const pts = it.map((p) => ({ lat: num(p.lat), lon: num(p.lon), label: p.name || "", name: p.name || "", desc: p.address || "" })).filter((x) => x.lat != null && x.lon != null);
  const nOf = (p) => pts.findIndex((x) => x.name === p.name) + 1;
  box.innerHTML = `${head(s, `${it.length} lieu${it.length > 1 ? "x" : ""}`)}${pts.length ? `<div class="cbx-mapslot"></div>` : ""}<ol class="cbx-places">${it.map((p) => `<li class="cbx-place">
      ${pts.length > 1 && nOf(p) ? `<span class="cbx-n">${nOf(p)}</span>` : ""}${img(p.image, "cbx-place-img", p.name)}
      <div class="cbx-place-c"><b>${esc(p.name || "")}</b>
        <small>${[num(p.rating) != null ? `★ ${fr(num(p.rating))}` : null, p.price, p.hours].filter(Boolean).map(esc).join(" · ")}</small>
        ${p.address ? `<small>${esc(p.address)}</small>` : ""}</div>
      <span class="cbx-acts">${p.phone ? `<a class="cbx-ib" href="tel:${esc(String(p.phone).replace(/[^\d+]/g, ""))}" aria-label="Appeler ${esc(p.name || "")}">${icon("phone")}</a>` : ""}${okUrl(p.url) ? `<a class="cbx-ib" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" aria-label="Site de ${esc(p.name || "")}">${icon("globe")}</a>` : ""}<a class="cbx-ib" href="${esc(gPlace({ ...p, lat: num(p.lat), lon: num(p.lon) }))}" target="_blank" rel="noopener noreferrer" aria-label="${esc(p.name || "")} dans Google Maps">${icon("route")}</a></span></li>`).join("")}</ol>`;
  if (pts.length) preview(box.querySelector(".cbx-mapslot"), { pts, line: [], numbered: pts.length > 1 }, { title: s.title || "Lieux", info: `<b>${esc(s.title || "Lieux")}</b><small>Touchez un repère</small>`, place: true, go: gPlace(pts[0]) });
}

function rLinks(box, s) {
  const it = (Array.isArray(s.items) ? s.items : []).filter((x) => okUrl(x.url)).slice(0, 20);
  box.innerHTML = `${head(s)}<ul class="cbx-links">${it.map((l) => `<li><a class="cbx-link" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${img(l.image, "cbx-link-img")}
    <span><b>${esc(l.title || l.url)}</b>${l.desc ? `<small>${esc(l.desc)}</small>` : ""}<small class="cbx-host">${esc(new URL(l.url).hostname.replace(/^www\./, ""))}</small></span></a></li>`).join("")}</ul>`;
}

function rTable(box, s) {
  const cols = Array.isArray(s.columns) ? s.columns.slice(0, 12) : [], rows = Array.isArray(s.rows) ? s.rows.slice(0, 200) : [];
  box.innerHTML = `${head(s)}<div class="cbx-tablewrap" tabindex="0"><table class="cbx-table"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${(Array.isArray(r) ? r : [r]).slice(0, 12).map((c) => `<td>${okUrl(c) ? ext(c, esc(new URL(c).hostname), "") : esc(c ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function rActions(box, s) {
  const it = (Array.isArray(s.items) ? s.items : []).filter((a) => a.label).slice(0, 8);
  box.innerHTML = `${head(s)}<div class="cbx-actions">${it.map((a, i) => (okUrl(a.url) ? ext(a.url, esc(a.label), "chip") : `<button type="button" class="chip" data-i="${i}">${esc(a.label)}</button>`)).join("")}</div>`;
  box.querySelectorAll("[data-i]").forEach((b) => (b.onclick = () => { const a = it[+b.dataset.i]; haptic(8); window.dispatchEvent(new CustomEvent("cb-send", { detail: String(a.send || a.label).slice(0, 4000) })); }));
}

const R = { map: rMap, route: rRoute, trajet: rRoute, products: rProducts, produits: rProducts, places: rPlaces, lieux: rPlaces, links: rLinks, table: rTable, actions: rActions };

const CACHE = new Map();
export function hydrate(root = document) {
  root.querySelectorAll(".cbui[data-j]:not([data-done])").forEach((box) => {
    const key = box.dataset.j, old = CACHE.get(key);
    // pendant l'écriture en direct le texte est réaffiché à chaque image : on garde le même rendu (carte déjà dessinée)
    if (old && !old.isConnected) { box.replaceWith(old); return; }
    box.dataset.done = "1"; CACHE.set(key, box); if (CACHE.size > 40) CACHE.delete(CACHE.keys().next().value);
    let s; try { s = JSON.parse(key); } catch { box.innerHTML = `<p class="cbx-err">Affichage indisponible (données mal formées).</p>`; return; }
    const blocks = Array.isArray(s) ? s : [s];
    box.innerHTML = "";
    blocks.slice(0, 6).forEach((b) => {
      const f = R[String((b && b.type) || "").toLowerCase()]; if (!f) return;
      const d = document.createElement("section"); d.className = `cbx cbx-t-${String(b.type).toLowerCase()}`; box.append(d);
      try { f(d, b); } catch (e) { d.innerHTML = `<p class="cbx-err">Affichage indisponible.</p>`; console.warn(e); }
    });
    box.removeAttribute("data-j");
  });
}

// toute réponse ajoutée au fil (direct, historique, recherche) est rendue dès qu'elle apparaît
let started = false;
export function startRichUI() {
  if (started) return; started = true;
  hydrate();
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches?.(".cbui") || n.querySelector?.(".cbui"))) { hydrate(n.parentNode || n); } })
    .observe(document.body, { childList: true, subtree: true });
}
