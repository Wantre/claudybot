// Couche API ClaudyBot Remote.
// Adaptateur « live » = serveur remote/server (REST same-origin + SSE /api/runs/:id/events, cookie cbr, en-tête X-CBR).
// Adaptateur « demo » = mock.js (aucun réseau). Sélection : ?mock / ?demo force la démo ; sinon /api/me décide,
// et la démo prend le relais si le serveur est injoignable (fichier statique, hors ligne...).
import { Mock } from "./mock.js";
import * as Cache from "./cache.js";
Cache.warm();

const CFG_KEY = "cbr.cfg", INBOX_KEY = "cbr.inbox";
const localInbox = () => safeJSONArr(localStorage.getItem(INBOX_KEY));
function safeJSONArr(s) { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } }
export const cfg = Object.assign({ base: "", pc: "", forceDemo: false }, safeJSON(localStorage.getItem(CFG_KEY)));
export function saveCfg(p) { Object.assign(cfg, p); localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); }
function safeJSON(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }

// ---- journal de l'application (ce téléphone) : tentatives de connexion, erreurs réseau et JS. 200 lignes, localStorage.
const LOG_KEY = "cbr.log";
export function alog(level, msg) {
  try {
    const l = safeJSONArr(localStorage.getItem(LOG_KEY)); l.push({ ts: new Date().toISOString(), level, src: "app", msg: String(msg).slice(0, 400) });
    localStorage.setItem(LOG_KEY, JSON.stringify(l.slice(-200)));
  } catch { /* quota */ }
}
export function appLogs() {
  const own = safeJSONArr(localStorage.getItem(LOG_KEY));
  let native = [];   // journal de la coque Android (si présente) : un objet {ts, level, msg} par ligne
  try { if (window.CBNative && CBNative.getLog) native = JSON.parse(CBNative.getLog()).map((x) => ({ ...x, src: "apk" })); } catch { /* ignore */ }
  return [...own, ...native].sort((a, b) => (a.ts || "").localeCompare(b.ts || ""));
}
export function clearAppLogs() { localStorage.removeItem(LOG_KEY); try { window.CBNative && CBNative.clearLog && CBNative.clearLog(); } catch { /* ignore */ } }
addEventListener("error", (e) => alog("error", `JS : ${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})`));
addEventListener("unhandledrejection", (e) => alog("error", `JS promesse : ${(e.reason && e.reason.message) || e.reason}`));

export class ApiError extends Error {
  constructor(status, message, body) { super(message); this.status = status; this.body = body; }
}

// Routes qui ne sont jamais relayées vers un autre PC (?pc=)
const LOCAL_ONLY = new Set(["/api/me", "/api/login", "/api/logout", "/api/pcs", "/api/devices", "/api/pin/setup", "/api/hello"]);

export function buildURL(path, q = {}, pc = cfg.pc) {
  const u = new URL((cfg.base || location.origin).replace(/\/$/, "") + path);
  for (const [k, v] of Object.entries(q)) if (v != null && v !== "") u.searchParams.set(k, v);
  if (pc && Live.me && pc !== Live.me.pc && !LOCAL_ONLY.has(path) && !path.startsWith("/api/push")) u.searchParams.set("pc", pc);
  return u.toString();
}

// ---- cache local (stale-while-revalidate) pour les lectures : affichage instantané, revalidation par ETag
const CACHEABLE = /^\/api\/(sessions|session\/|projects|agents|pcs|devices|limits|models|usage|tasks|routines|memory|files|search)/;
let freshUntil = 0; const inflight = new Map();
const KEEP = /^\/api\/(artifacts|cloud|conv|conv\/trash|changelog|forge|notify\/settings|tasks\/board|voice)$/;
async function req(method, path, o = {}) {
  if (method !== "GET") { const r = await reqNet(method, path, o); freshUntil = Date.now() + 2500; return r; }   // après une modification : relire le réseau
  if (KEEP.test(path) && !o.q?.force && !o.q?.check && Date.now() > freshUntil)
    return Cache.kept(buildURL(path, o.q, o.pc === undefined ? cfg.pc : o.pc), () => reqNet(method, path, o));
  if (!CACHEABLE.test(path) || o.fresh) return reqNet(method, path, o).then((d) => { if (CACHEABLE.test(path)) Cache.put(buildURL(path, o.q, o.pc === undefined ? cfg.pc : o.pc), d); return d; });
  const key = buildURL(path, o.q, o.pc === undefined ? cfg.pc : o.pc);
  const hit = await Cache.get(key);
  if (hit && Date.now() > freshUntil) { if (Date.now() - hit.t > 3000) revalidate(key, method, path, o, hit); return hit.data; }
  const d = await reqNet(method, path, { ...o, onEtag: (e) => (o._etag = e) }); Cache.put(key, d, o._etag); return d;
}
function revalidate(key, method, path, o, hit) {
  if (inflight.has(key)) return inflight.get(key);
  Cache.syncing(1);
  const p = reqNet(method, path, { ...o, etag: hit.etag, onEtag: (e) => (o._etag = e) })
    .then((d) => {
      if (d === NOT_MODIFIED) { Cache.touch(key); return; }
      const same = JSON.stringify(d) === JSON.stringify(hit.data); Cache.put(key, d, o._etag);
      if (!same) dispatchEvent(new CustomEvent("cb:fresh", { detail: { key, path } }));
    })
    .catch(() => { /* hors ligne : on garde le cache */ })
    .finally(() => { Cache.syncing(-1); inflight.delete(key); });
  inflight.set(key, p); return p;
}
export { Cache };
/** URL d'un fichier brut (image, PDF, document…) : confinée côté serveur aux projets / racines autorisées. */
export const rawURL = (q) => buildURL("/api/raw", q);
export const projectNew = (b) => req("POST", "/api/projects/new", { body: b });   // créer ou ouvrir un dossier (2.24)
// données d'exemple de la démonstration (?demo)
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
function demoArtifacts() {
  const x = (id, title, source, img, min, extra = {}) => ({ id, title, source, image: img, url: img, viewable: true, versions: 1, updated: ago(min), pc: "MonPC", project: "demo", ...extra });
  return { pcs: ["MonPC"], gallery: "https://claude.ai/code/artifacts", artifacts: [x("a1", "Plan du jardin", "claudybot", "/demo/plan.svg", 12, { versions: 3 }),
    x("a2", "Musiques du jeu", "claude", "/demo/musiques.svg", 200), x("a3", "Suivi des essais", "import", "/demo/tableau.svg", 3100)] };
}
function demoCloud() {
  return { sessions: [{ id: "session_01DemoDemoDemoDemo", title: "Ajouter des tests à la connexion", project: "site", source: "créée", updated: ago(35), url: "https://claude.ai/code" }],
    mirrored: [{ id: "cse_01Demo", title: "Corriger le bouton d'arrêt", project: "claudybot", pc: "MonPC", updated: ago(90), url: "https://claude.ai/code" }] };
}
export const exportURL = (id, pc) => buildURL("/api/conv/export", { id, dl: 1 }, pc);   // conversation en Markdown (2.24)
export const browserShotURL = (key) => buildURL(`/api/browser/${encodeURIComponent(key)}/shot`, { t: Date.now() });   // vue en direct (2.17)
export const desktopShotURL = (w) => buildURL("/api/desktop/frame", { w, t: Date.now() });   // fenêtre prêtée en direct (2.23)
export const sessImgURL = (sid, ref) => buildURL(`/api/session/${encodeURIComponent(sid)}/image`, { ref });   // image collée dans une conversation (2.15)
const NOT_MODIFIED = Symbol("304");

async function reqNet(method, path, { q, body, timeout = 20000, pc, etag, onEtag } = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  let r; const t0 = performance.now();
  try {
    r = await fetch(buildURL(path, q, pc === undefined ? cfg.pc : pc), { method, credentials: "same-origin", signal: ctl.signal, cache: "no-store",
      headers: { "X-CBR": "1", ...(etag ? { "If-None-Match": etag } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { alog("error", `${method} ${path} : ${e.name === "AbortError" ? "délai dépassé" : "injoignable"} (${location.host})`); throw new ApiError(0, navigator.onLine ? "Serveur injoignable" : "Hors ligne", null); }
  finally { clearTimeout(t); }
  if (r.status === 304) return NOT_MODIFIED;
  onEtag && r.headers.get("ETag") && onEtag(r.headers.get("ETag"));
  if (!r.ok || performance.now() - t0 > 4000) alog(r.ok ? "warn" : "error", `${method} ${path} → ${r.status} en ${Math.round(performance.now() - t0)} ms`);
  let data = null;
  const ct = r.headers.get("Content-Type") || "";
  if (ct.includes("json")) { try { data = await r.json(); } catch { data = null; } }
  else if (path.startsWith("/api/")) throw new ApiError(r.status || 0, "Réponse inattendue (pas d'API ici)", null);
  if (!r.ok) throw new ApiError(r.status, (data && data.error) || `Erreur ${r.status}`, data);
  return data;
}

// ---------------------------------------------------------------- live
// Dernière identité confirmée par le PC : elle permet d'ouvrir tout de suite (et hors ligne) sur ce qui est gardé ici.
// Oubliée à la déconnexion, et au bout de 7 jours sans nouvelles du PC.
const ME_KEY = "cbr.me", ME_MS = 7 * 86400000;
const keepMe = (me) => { try { if (me && me.authed) localStorage.setItem(ME_KEY, JSON.stringify({ t: Date.now(), me })); else localStorage.removeItem(ME_KEY); } catch { /* stockage plein */ } };
const knownMe = () => { try { const s = JSON.parse(localStorage.getItem(ME_KEY)); return s && Date.now() - s.t < ME_MS ? s.me : null; } catch { return null; } };

export const Live = {
  name: "live", me: null,
  async me_() { const me = await req("GET", "/api/me", { timeout: 6000 }); Live.me = me; keepMe(me); return me; },
  login: (pin) => req("POST", "/api/login", { body: { pin } }),
  setupPin: (pin) => req("POST", "/api/pin/setup", { body: { pin } }),
  devices: () => req("GET", "/api/devices", { timeout: 15000 }),
  pcLink: () => req("GET", "/api/pcs/link", { timeout: 20000, pc: null }),
  pcAct: (body, timeout = 320000) => req("POST", "/api/pcs/act", { body, timeout, pc: null }),
  serverLogs: ({ pc, level, q, n = 300, source } = {}) => req("GET", "/api/logs", { q: { level, q, n, source }, pc: pc || cfg.pc, timeout: 15000 }),
  logout: () => req("POST", "/api/logout", { body: {} }).finally(() => { keepMe(null); Cache.clear(); try { caches.delete("cbr-media-1"); } catch { /* ignore */ } }),
  pcs: () => req("GET", "/api/pcs").then((d) => d.pcs),
  projects: () => req("GET", "/api/projects").then((d) => d.projects),
  sessions: ({ project, q, limit = 100, all } = {}) => req("GET", "/api/sessions", { q: { project, q, limit, all: all ? 1 : undefined }, ...(all ? { pc: null } : {}) }).then((d) => d.sessions),
  session: (id, o = {}) => req("GET", `/api/session/${encodeURIComponent(id)}`, o),
  /** Dernière version gardée sur le téléphone (affichage immédiat), sans réseau. */
  sessionPeek: async (id) => { const hit = await Cache.get(buildURL(`/api/session/${encodeURIComponent(id)}`)); return hit ? hit.data : null; },
  sessionAfter: (id, n, wait) => reqNet("GET", `/api/session/${encodeURIComponent(id)}`, { q: wait ? { after: n, wait: 1, t: 25 } : { after: n }, timeout: wait ? 34000 : 15000 }),   // seulement les messages après N
  agents: () => req("GET", "/api/agents"),                       // {agents, models}
  permissions: () => req("GET", "/api/permissions").then((d) => d.pending),
  runs: () => req("GET", "/api/runs", { q: { pcs: "all" }, pc: null }).then((d) => d.runs),   // 2.30 : les tours de tous les PC, chacun avec son PC
  route: (text) => req("GET", "/api/route", { q: { text } }),    // {class, model, effort, ...}
  chat: (b, pc) => req("POST", "/api/chat", { body: b, timeout: 30000, pc }), // {run, model, effort}
  cancel: (run, pc) => req("POST", `/api/runs/${run}/cancel`, { body: {}, pc }),
  agentStop: (run, task) => req("POST", `/api/runs/${run}/agent-stop`, { body: { task } }),
  agentDetail: (sid, id) => req("GET", `/api/sessions/${encodeURIComponent(sid)}/agents/${encodeURIComponent(id)}`),
  prefs: (b) => (b ? req("POST", "/api/prefs", { body: b }) : req("GET", "/api/prefs")),
  /** 2.30 : sur quel PC est cette conversation (là où elle tourne, sinon la plus récente) : {best, pcs:[{pc, has, running, updated}]} */
  where: (session) => req("GET", "/api/where", { q: { session }, pc: null, timeout: 3000 }),
  decide: (id, decision) => req("POST", `/api/permissions/${id}`, { body: { decision } }),
  permSettings: () => req("GET", "/api/permissions/settings"),
  setPermSettings: (b) => req("POST", "/api/permissions/settings", { body: b }),
  answerAsk: (id, body) => req("POST", `/api/permissions/${id}`, { body }),
  vaultList: () => req("GET", "/api/vault").then((d) => d.items),
  ephKeep: (session_id) => req("POST", "/api/ephemeral/keep", { body: { session_id } }),
  ephGet: () => req("GET", "/api/ephemeral/settings"),
  ephSet: (minutes) => req("POST", "/api/ephemeral/settings", { body: { minutes } }),
  vaultSet: (name, value, label) => req("POST", "/api/vault", { body: { name, value, label } }),
  vaultDel: (name) => req("POST", "/api/vault/delete", { body: { name } }),
  // 2.28 : coffre personnel, toujours sur le PC joint en direct (jamais relayé)
  safe: () => req("GET", "/api/safe", { pc: null }),
  safeSave: (body) => req("POST", "/api/safe/save", { body, pc: null }),
  safeDelete: (id) => req("POST", "/api/safe/delete", { body: { id }, pc: null }),
  safeReveal: (body) => req("POST", "/api/safe/reveal", { body, pc: null }),
  safeLock: () => req("POST", "/api/safe/lock", { body: {}, pc: null }),
  // 2.28 : partage d'un projet avec des comptes GitHub
  share: (cwd) => req("GET", "/api/share", { q: { cwd }, timeout: 60000 }),
  shareInvite: (cwd, user, pin) => req("POST", "/api/share/invite", { body: { cwd, user, pin }, timeout: 60000 }),
  shareRemove: (cwd, user, invitation, pin) => req("POST", "/api/share/remove", { body: { cwd, user, invitation, pin }, timeout: 60000 }),
  pushSubscribe: (subscription) => req("POST", "/api/push/subscribe", { body: { subscription } }),
  pushUnsubscribe: (subscription) => req("POST", "/api/push/unsubscribe", { body: { subscription } }),
  pushTest: () => req("POST", "/api/push/test", { body: {} }),
  notifyGet: () => req("GET", "/api/notify/settings"),
  notifySet: (patch) => req("POST", "/api/notify/settings", { body: patch }),
  notifyFeed: (since, all) => req("GET", `/api/notify/feed?since=${since || 0}${all ? "&all=1" : ""}`),
  autostartGet: () => req("GET", "/api/autostart"),
  tasksBoard: () => req("GET", "/api/tasks/board"),
  taskOp: (body) => req("POST", "/api/tasks", { body }),
  routineDry: (body) => req("POST", "/api/routines/essai", { body }),
  routine: (id) => req("GET", `/api/routines/${encodeURIComponent(id)}`),
  routineSave: (body) => req("POST", "/api/routines/save", { body }),
  routinePreview: (schedule) => req("POST", "/api/routines/preview", { body: { schedule } }),
  routineAct: (id, act) => req("POST", `/api/routines/${encodeURIComponent(id)}/${act}`, { body: {} }),
  ghStatus: (auth = true) => req("GET", "/api/gh/status" + (auth ? "" : "?auth=0"), { timeout: 30000 }),
  ghInstall: () => req("POST", "/api/gh/install", { body: {} }),
  ghLogin: () => req("POST", "/api/gh/login", { body: {}, timeout: 30000 }),
  ghLoginCancel: () => req("POST", "/api/gh/login/cancel", { body: {} }),
  pcapp: () => req("GET", "/api/pcapp"),
  pcappAct: (act) => req("POST", `/api/pcapp/${act}`, { body: {} }),
  autostartSet: (on) => req("POST", "/api/autostart", { body: { open_app: !!on } }),
  usage: () => req("GET", "/api/usage"),
  limits: (refresh) => req("GET", "/api/limits" + (refresh ? "?refresh=1" : ""), { timeout: 30000 }),
  callAsk: (session_id, question) => req("POST", "/api/call/ask", { body: { session_id, question } }),
  enhance: (text, session) => req("POST", "/api/enhance", { body: { text, session }, timeout: 100000 }),
  cleanNote: (text) => req("POST", "/api/note", { body: { text }, timeout: 100000 }),
  limitsAccounts: (refresh) => req("GET", "/api/limits/accounts" + (refresh ? "?refresh=1" : ""), { timeout: 60000 }),
  models: () => req("GET", "/api/models", { fresh: true }),   // jamais la copie gardée : un nouveau modèle doit se voir tout de suite
  tasks: () => req("GET", "/api/tasks").then((d) => d.tasks),
  toggleTask: (id) => req("POST", "/api/tasks", { body: { action: "toggle", id } }),
  routines: () => req("GET", "/api/routines").then((d) => d.routines),
  machines: () => req("GET", "/api/routines").then((d) => d.machines || []),
  toggleRoutine: (id, on) => req("POST", `/api/routines/${encodeURIComponent(id)}/${on ? "enable" : "disable"}`, { body: {} }),
  runRoutine: (id) => req("POST", `/api/routines/${encodeURIComponent(id)}/run`, { body: {} }),
  memory: () => req("GET", "/api/memory").then((d) => d.memory),
  saveMemory: (m) => req("POST", "/api/memory", { body: { id: m.id, scope: m.scope, text: m.text } }),
  deleteMemory: (id) => req("DELETE", `/api/memory/${encodeURIComponent(id)}`),
  /** {NOM: {online, latency, runs}} à partir de /api/pcs (sondage des pairs côté serveur). */
  pcStatus: () => req("GET", "/api/pcs").then((d) => Object.fromEntries(d.pcs.map((p) => [p.name, p.online ? { online: true, latency: p.latency, runs: p.runs } : { online: false }]))),
  changePin: (old, pin) => req("POST", "/api/pin", { body: { old, new: pin } }),
  /** Pièce jointe binaire ou image : base64 → {id, name, size}. */
  upload: (name, b64, pc) => req("POST", "/api/upload", { body: { name, data: b64 }, timeout: 120000, pc }),
  files: ({ project, cwd, path, fresh } = {}) => req("GET", "/api/files", { q: { project, cwd, path }, fresh }),
  office: (q) => req("GET", "/api/office", { q, fresh: true }),
  costs: (days) => req("GET", "/api/costs", { q: { days }, fresh: true, timeout: 60000 }),
  autoQuota: (on) => req("POST", "/api/costs", { body: { auto_quota: on } }),
  queue: () => reqNet("GET", "/api/queue", { timeout: 12000 }),
  uploadReplace: (id, data) => req("POST", "/api/upload/replace", { body: { id, data } }),
  queueAdd: (b) => req("POST", "/api/queue", { body: b }),
  queueAct: (id, b) => req("POST", `/api/queue/${id}`, { body: b }),
  resumes: () => req("GET", "/api/resume", { fresh: true }),
  resumeAdd: (b) => req("POST", "/api/resume", { body: b }),
  resumeAct: (id, action) => req("POST", `/api/resume/${id}`, { body: { action } }),
  searchAll: (q, only) => req("GET", "/api/search", { q: { q, all: 1, in: only }, fresh: true, timeout: 30000 }),
  fileText: ({ project, cwd, file }) => req("GET", "/api/files", { q: { project, cwd, file }, timeout: 30000 }),
  saveFile: (b) => req("POST", "/api/files/save", { body: b, timeout: 180000 }),
  /** Flux SSE d'un tour. Reprend automatiquement à partir du dernier index reçu. Retourne close(). */
  stream(run, onEvent, { from = 0, onState } = {}) {
    let next = from, closed = false, es = null, retry = 0, timer = 0;
    const open = () => {
      if (closed) return;
      es = new EventSource(buildURL(`/api/runs/${run}/events`, { from: next }), { withCredentials: true });
      onState && onState("open");
      es.onmessage = (m) => {
        retry = 0;
        let ev; try { ev = JSON.parse(m.data); } catch { return; }
        if (typeof ev.i === "number") next = ev.i + 1;
        onEvent(ev);
        if (ev.t === "done") close();
      };
      es.onerror = () => {
        es.close(); if (closed) return;
        onState && onState("retry");
        timer = setTimeout(open, Math.min(8000, 600 * 2 ** retry++));
      };
    };
    const close = () => { closed = true; clearTimeout(timer); es && es.close(); onState && onState("closed"); };
    open();
    return close;
  },
};

// ---------------------------------------------------------------- facade
// Les écrans n'appellent que `api.*`. `api.demoOnly` liste ce qui n'existe pas encore côté serveur (plus rien depuis la v2.1).
const tidy = (t) => { const s = String(t).trim(); return s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?…:]$/.test(s) ? "" : "."); };
// coffre de la démo : numéro de carte d'essai publié, rien de réel
const F = (key, label, kind = "text", secret = false) => ({ key, label, kind, secret });
const DEMO_SAFE = { pc: "PC de démonstration", open: false, types: [
  { type: "login", name: "Identifiant", icon: "key", fields: [F("site", "Site web", "url"), F("username", "Nom d'utilisateur ou e-mail"), F("password", "Mot de passe", "password", true)] },
  { type: "card", name: "Carte bancaire", icon: "card", fields: [F("holder", "Nom sur la carte"), F("number", "Numéro de carte", "number", true), F("expiry", "Expiration (MM/AA)", "month")] },
  { type: "identity", name: "Identité et adresse", icon: "agent", fields: [F("firstname", "Prénom"), F("lastname", "Nom"), F("address", "Adresse"), F("city", "Ville")] },
  { type: "bank", name: "Compte bancaire (IBAN)", icon: "archive", fields: [F("holder", "Titulaire"), F("iban", "IBAN", "text", true)] },
  { type: "wifi", name: "Réseau Wi-Fi", icon: "globe", fields: [F("network", "Nom du réseau"), F("password", "Mot de passe", "password", true)] },
  { type: "note", name: "Note privée", icon: "file", fields: [F("text", "Contenu", "multiline", true)] }],
  items: [{ id: "d1", type: "login", name: "Boutique en ligne", hint: "", summary: "camille@example.com", filled: ["username", "password"], visible: { username: "camille@example.com" } },
    { id: "d2", type: "card", name: "Carte du quotidien", hint: "", summary: "•••• 4242 · 12/29", filled: ["holder", "number", "expiry"], visible: { holder: "Camille Martin", expiry: "12/29" } },
    { id: "d3", type: "identity", name: "Adresse de livraison", hint: "", summary: "Camille Martin · Lyon", filled: ["firstname", "lastname", "city"], visible: { firstname: "Camille", lastname: "Martin", city: "Lyon" } },
    { id: "d4", type: "wifi", name: "Box du salon", hint: "", summary: "Maison-5G", filled: ["network", "password"], visible: { network: "Maison-5G" } }] };

export const api = {
  mode: "demo",           // "live" | "demo"
  me: null,
  demoOnly: new Set(),
  get a() { return this.mode === "live" ? Live : Mock; },

  async init() {
    const p = new URLSearchParams(location.search);
    if (p.has("mock") || p.has("demo") || cfg.forceDemo || location.protocol === "file:") return this.useDemo("forcé");
    const known = knownMe();
    if (known) { this.me = Live.me = known; this.mode = "live"; return { mode: "live", me: known, early: true }; }   // confirmé ensuite par verify()
    try {
      this.me = await Live.me_(); this.mode = "live";
      return { mode: "live", me: this.me };
    } catch (e) {
      if (e.status === 403) { this.mode = "live"; return { mode: "refused", reason: e.body && e.body.reason }; }
      return this.useDemo(e.message);
    }
  },
  /** Après une ouverture immédiate : ce que le PC en dit vraiment. */
  async verify() {
    try { this.me = await Live.me_(); return { me: this.me }; }
    catch (e) {
      if (e.status === 403) { keepMe(null); return { refused: (e.body && e.body.reason) || "" }; }
      if (e.status === 401) { keepMe(null); return { me: { ...this.me, authed: false } }; }
      return { offline: true };
    }
  },
  async useDemo(why) { this.mode = "demo"; this.me = await Mock.me_(); return { mode: "demo", me: this.me, why }; },

  login: (pin) => api.a.login(pin), logout: () => api.a.logout(),
  pcs: () => api.a.pcs(), projects: () => api.a.projects(),
  sessions: (o) => api.a.sessions(o), session: (id, o) => api.a.session(id, o),
  sessionPeek: (id) => (api.mode === "live" ? Live.sessionPeek(id) : Promise.resolve(null)),
  permSettings: () => (api.mode === "live" ? Live.permSettings() : Promise.resolve({ auto_all: false, rules: [], note: "" })),
  setPermSettings: (b) => (api.mode === "live" ? Live.setPermSettings(b) : Promise.resolve({ auto_all: !!b.auto_all, rules: [], note: "" })),
  sessionAfter: (id, n, wait) => (api.mode === "live" ? Live.sessionAfter(id, n, wait) : new Promise((ok) => setTimeout(() => ok({ items: [], total: n, offset: n }), wait ? 4000 : 0))),
  agents: () => api.a.agents(), permissions: () => api.a.permissions(), runs: () => api.a.runs(),
  route: (t) => api.a.route(t), chat: (b, pc) => api.a.chat(b, pc), cancel: (r, pc) => api.a.cancel(r, pc),
  where: (sid) => (api.mode === "live" ? Live.where(sid) : Promise.resolve({ best: null, pcs: [] })),
  decide: (id, d) => api.a.decide(id, d), answerAsk: (id, b) => (api.mode === "live" ? Live.answerAsk(id, b) : Promise.resolve({ ok: true })),
  vaultList: () => (api.mode === "live" ? Live.vaultList() : Promise.resolve([{ name: "ALPACA_KEY", env: "CBR_SECRET_ALPACA_KEY", label: "Clé Alpaca", by: "Trader", present: true }])),
  ephKeep: (id) => (api.mode === "live" ? Live.ephKeep(id) : Promise.resolve({ ok: true })), ephGet: () => (api.mode === "live" ? Live.ephGet() : Promise.resolve({ minutes: 30 })),
  ephSet: (m) => (api.mode === "live" ? Live.ephSet(m) : Promise.resolve({ minutes: m })),
  notifyGet: () => (api.mode === "live" ? Live.notifyGet() : Promise.resolve(null)),
  notifySet: (p) => (api.mode === "live" ? Live.notifySet(p) : Promise.resolve(null)),
  notifyFeed: (s, all) => (api.mode === "live" ? Live.notifyFeed(s, all) : Promise.resolve({ items: [], now: Date.now() / 1000 })),
  autostartGet: () => (api.mode === "live" ? Live.autostartGet() : Promise.resolve(null)),
  autostartSet: (on) => (api.mode === "live" ? Live.autostartSet(on) : Promise.resolve(null)),
  share: (c) => (api.mode === "live" ? Live.share(c) : Promise.resolve({ repo: "camille/appli-atelier", url: "https://github.com/camille/appli-atelier", private: true, admin: true, people: ["marc-dev"], invitations: [] })),
  shareInvite: (c, u, p) => (api.mode === "live" ? Live.shareInvite(c, u, p) : Promise.resolve({ login: u, invited: true })), shareRemove: (c, u, i, p) => (api.mode === "live" ? Live.shareRemove(c, u, i, p) : Promise.resolve({ ok: true })),
  safe: () => (api.mode === "live" ? Live.safe() : Promise.resolve(DEMO_SAFE)),
  safeSave: (b) => (api.mode === "live" ? Live.safeSave(b) : Promise.resolve({ ok: true })), safeDelete: (id) => (api.mode === "live" ? Live.safeDelete(id) : Promise.resolve({ ok: true })),
  safeReveal: (b) => (api.mode === "live" ? Live.safeReveal(b) : Promise.resolve({ id: b.id, fields: { number: "4242 4242 4242 4242", password: "demo" } })), safeLock: () => (api.mode === "live" ? Live.safeLock() : Promise.resolve({ ok: true })),
  vaultSet: (n, v, l) => (api.mode === "live" ? Live.vaultSet(n, v, l) : Promise.resolve({ ok: true })), vaultDel: (n) => (api.mode === "live" ? Live.vaultDel(n) : Promise.resolve({ ok: true })), stream: (r, fn, o) => api.a.stream(r, fn, o),
  setupPin: (pin) => (api.mode === "live" ? Live.setupPin(pin) : Promise.resolve({ ok: true })),
  catalog: () => (api.mode === "live" ? Live.models() : Promise.resolve(DEMO_CATALOG)),
  modes: () => (api.mode === "live" ? req("GET", "/api/modes", { timeout: 20000 }) : Promise.resolve({ ultracode: { available: false, accounts: [], usable: [] }, profond: { available: true } })),
  limits: (r) => (api.mode === "live" ? Live.limits(r) : Promise.resolve(demoLimits())),
  callAsk: (s, q) => (api.mode === "live" ? Live.callAsk(s, q) : Promise.reject(new Error("démo"))),
  // démo : même geste, sans modèle (majuscule et point)
  enhance: (t, s) => (api.mode === "live" ? Live.enhance(t, s) : new Promise((ok) => setTimeout(() => ok({ text: tidy(t) }), 900))),
  cleanNote: (t) => (api.mode === "live" ? Live.cleanNote(t) : new Promise((ok) => setTimeout(() => ok({ text: tidy(t) }), 500))),
  // 2.20 : pages, duel, échanges entre agents, santé, nouveautés, forge. Les pages restent sur le PC qui sert l'app (pc: null).
  lab: ((live) => ({
    pages: live(() => req("GET", "/api/pages", { pc: null, fresh: true }).then((d) => d.pages)),
    page: live((id) => req("GET", `/api/pages/${id}`, { pc: null, fresh: true })),
    pageCreate: live((b) => req("POST", "/api/pages", { body: b, pc: null })),
    pageAct: live((id, act, body = {}) => req("POST", `/api/pages/${id}/${act}`, { body, pc: null })),
    duel: live((b) => req("POST", "/api/duel", { body: b, timeout: 40000 })),
    exchanges: live(() => req("GET", "/api/echanges", { fresh: true })),
    exPause: live((paused) => req("POST", "/api/echanges/pause", { body: { paused } })),
    exStop: live((run) => req("POST", `/api/echanges/${run}/stop`, { body: {} })),
    health: live((pc) => req("GET", "/api/health/detail", { pc, fresh: true, timeout: 40000 })),
    changelog: live((force) => req("GET", "/api/changelog", { q: { force: force ? 1 : undefined }, fresh: true, timeout: 30000 })),
    forge: live(() => req("GET", "/api/forge", { fresh: true }).then((d) => d.proposals)),
    forgeIgnore: live((id) => req("POST", `/api/forge/${id}/ignore`, { body: {} })),
  }))((fn) => (...a) => (api.mode === "live" ? fn(...a) : Promise.reject(new Error("Pas disponible en démo.")))),
  // 2.21 : mises à jour (par PC), empreinte, synchro et sauvegardes (sur le PC qui sert l'app)
  sys: ((live) => ({
    update: live((pc) => req("GET", "/api/update", { pc, fresh: true })),
    updateAct: live((act, body, pc) => req("POST", `/api/update/${act}`, { body, pc, timeout: 120000 })),
    bioEnroll: live((key, name, pin) => req("POST", "/api/bio/enroll", { body: { key, name, pin }, pc: null })),
    bioRevoke: live((id) => req("POST", "/api/bio/revoke", { body: { id }, pc: null })),
    bioChallenge: live((id) => req("POST", "/api/bio/challenge", { body: { id }, pc: null })),
    bioUnlock: live((id, challenge, signature) => req("POST", "/api/bio/unlock", { body: { id, challenge, signature }, pc: null })),
    syncStatus: live(() => req("GET", "/api/pcsync", { pc: null, fresh: true })),
    syncPlan: live((peer) => req("POST", "/api/pcsync/plan", { body: { peer }, pc: null, timeout: 90000 })),
    syncRun: live((peer) => req("POST", "/api/pcsync/run", { body: { peer }, pc: null, timeout: 180000 })),
    syncResolve: live((peer, cat, rel, keep) => req("POST", "/api/pcsync/resolve", { body: { peer, cat, rel, keep }, pc: null, timeout: 60000 })),
    safebox: live(() => req("GET", "/api/safebox", { pc: null, fresh: true })),
    safeboxAct: live((act, body) => req("POST", `/api/safebox/${act}`, { body, pc: null, timeout: 180000 })),
    mail: live(() => req("GET", "/api/mail", { fresh: true })),
    mailSave: live((body) => req("POST", "/api/mail", { body, timeout: 60000 })),
    mailForget: live(() => req("POST", "/api/mail/forget", { body: {} })),
    guests: live((session) => req("GET", "/api/guest", { q: { session }, fresh: true })),
    guestCreate: live((session, hours) => req("POST", "/api/guest", { body: { session, hours } })),
    guestRevoke: live((id) => req("POST", `/api/guest/${id}/revoke`, { body: {} })),
  }))((fn) => (...a) => (api.mode === "live" ? fn(...a) : Promise.reject(new Error("Pas disponible en démo.")))),
  // 2.24 : artefacts et cloud (tous les PC), conversations. Épingles, archives, sections et styles sont gardés par le PC qui sert l'app.
  hub: ((live, orDemo) => ({
    artifacts: orDemo(({ artifacts: demoArtifacts, cloud: demoCloud, flags: () => ({ flags: {}, sections: [] }) }).artifacts, (session) => req("GET", "/api/artifacts", { q: { all: 1, session }, pc: null, fresh: true, timeout: 30000 })),
    artifactAdd: live((b) => req("POST", "/api/artifacts", { body: b, pc: null, timeout: 90000 })),
    artifactAct: live((id, act, pc) => req("POST", `/api/artifacts/${id}/${act}`, { body: {}, pc: pc || null })),
    cloud: orDemo(({ artifacts: demoArtifacts, cloud: demoCloud, flags: () => ({ flags: {}, sections: [] }) }).cloud, () => req("GET", "/api/cloud", { q: { all: 1 }, pc: null, fresh: true, timeout: 30000 })),
    cloudAct: live((act, body, pc) => req("POST", `/api/cloud/${act}`, { body, pc: pc || null, timeout: 100000 })),
    flags: orDemo(({ artifacts: demoArtifacts, cloud: demoCloud, flags: () => ({ flags: {}, sections: [] }) }).flags, () => req("GET", "/api/conv", { pc: null, fresh: true })),
    setFlags: live((ids, f) => req("POST", "/api/conv", { body: { ids, ...f }, pc: null })),
    trashed: live((pc) => req("GET", "/api/conv/trash", { pc, fresh: true })),
    trash: live((id, pc) => req("POST", "/api/conv/trash", { body: { id }, pc })),
    restore: live((id, pc) => req("POST", "/api/conv/restore", { body: { id }, pc })),
    exportConv: live((id, pc) => req("GET", "/api/conv/export", { q: { id }, pc, fresh: true, timeout: 60000 })),
    awake: live((pc) => req("GET", "/api/awake", { pc, fresh: true })),
    awakeSet: live((minutes, pc) => req("POST", "/api/awake", { body: { minutes }, pc })),
  }))((fn) => (...a) => (api.mode === "live" ? fn(...a) : Promise.reject(new Error("Pas disponible en démo."))),
    (show, fn) => (...a) => (api.mode === "live" ? fn(...a) : Promise.resolve(show()))),
  // voix sur le PC (2.19) : modèles, écoute, parole
  voice: {
    state: (check) => (api.mode === "live" ? req("GET", "/api/voice", { q: { check: check ? 1 : undefined }, timeout: 90000 }) : Promise.reject(new Error("Les voix du PC ne sont pas disponibles en démo."))),
    voices: (engine, lang) => req("GET", "/api/voice/voices", { q: { engine, lang }, timeout: 30000 }).then((d) => d.voices),
    model: (id, action) => req("POST", `/api/voice/models/${encodeURIComponent(id)}`, { body: { action } }),
    engine: (action) => req("POST", "/api/voice/engine", { body: { action } }),
    settings: (patch) => req("POST", "/api/voice/settings", { body: patch }),
    stt: (engine, audio, lang) => req("POST", "/api/voice/stt", { body: { engine, audio, lang }, timeout: 150000 }),
    async tts(body) {
      const r = await fetch(buildURL("/api/voice/tts"), { method: "POST", credentials: "same-origin", headers: { "X-CBR": "1", "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
      if (!r.ok) { let m = `Erreur ${r.status}`; try { m = (await r.json()).error || m; } catch { /* pas de JSON */ } throw new ApiError(r.status, m, null); }
      return r.blob();
    },
  },
  limitsAccounts: (r) => (api.mode === "live" ? Live.limitsAccounts(r) : Promise.resolve({ accounts: [] })),
  devices: () => (api.mode === "live" ? Live.devices() : Promise.resolve(DEMO_DEVICES)),
  pcAct: (body, t) => (api.mode === "live" ? Live.pcAct(body, t) : Promise.resolve({ output: "(démo)", rc: 0, done: true, pc: "Démo", os: "Windows 11" })),
  serverLogs: (o) => (api.mode === "live" ? Live.serverLogs(o) : Promise.resolve(DEMO_LOGS)),
  pushSubscribe: (s) => api.a.pushSubscribe(s), pushUnsubscribe: (s) => api.a.pushUnsubscribe(s), pushTest: () => api.a.pushTest(),

  usage: () => api.a.usage(), tasks: () => api.a.tasks(), routines: () => api.a.routines(),
  machines: () => (api.a.machines ? api.a.machines() : Promise.resolve([])),
  toggleRoutine: (id, on) => api.a.toggleRoutine(id, on), runRoutine: (id) => api.a.runRoutine(id),
  toggleTask: (id) => api.a.toggleTask(id),
  tasksBoard: () => api.a.tasksBoard(), taskOp: (b) => api.a.taskOp(b), routineDry: (b) => api.a.routineDry(b),
  routine: (id) => api.a.routine(id), routineSave: (b) => api.a.routineSave(b), routinePreview: (s) => api.a.routinePreview(s), routineAct: (id, a) => api.a.routineAct(id, a),
  ghStatus: (au) => (api.mode === "live" ? Live.ghStatus(au) : Promise.resolve({ installed: true, version: "2.106.1", local: true, autoinstall: true, install: "idle", auth: { ok: true, account: "Monsieur" }, login: { state: "idle" } })),
  ghInstall: () => (api.mode === "live" ? Live.ghInstall() : Promise.resolve({ ok: true, started: true })),
  ghLogin: () => (api.mode === "live" ? Live.ghLogin() : Promise.resolve({ state: "waiting", code: "DEMO-1234", url: "https://github.com/login/device" })),
  ghLoginCancel: () => (api.mode === "live" ? Live.ghLoginCancel() : Promise.resolve({ state: "idle" })),
  pcapp: () => (api.mode === "live" ? Live.pcapp() : Promise.resolve(null)),
  pcappAct: (a) => (api.mode === "live" ? Live.pcappAct(a) : Promise.resolve(null)),
  memory: () => api.a.memory(), saveMemory: (m) => api.a.saveMemory(m), deleteMemory: (id) => api.a.deleteMemory(id),
  changePin: (old, pin) => (api.mode === "live" ? Live.changePin(old, pin) : Promise.resolve({ ok: true })),
  upload: (name, b64, pc) => (api.mode === "live" ? Live.upload(name, b64, pc) : Promise.resolve({ id: "demo" + Date.now().toString(16), name, size: b64.length * 0.75 })),
  // Boîte de notifications : en live, journal local des événements vus par ce téléphone (fins de tour, permissions).
  inbox: () => (api.mode === "live" ? Promise.resolve(localInbox()) : Mock.inbox()),
  addInbox(item) { if (api.mode !== "live") return; const l = localInbox(); if (l.some((x) => x.id === item.id)) return;
    l.unshift({ unread: true, at: new Date().toISOString(), ...item }); localStorage.setItem(INBOX_KEY, JSON.stringify(l.slice(0, 60))); },
  pcStatus: () => api.a.pcStatus().catch(() => ({})),
  files: (o) => (api.mode === "live" ? Live.files(o) : Promise.resolve({ path: o?.path || "", entries: [{ name: "captures", dir: true }, { name: "maquette.png", size: 48213, mtime: new Date().toISOString() }, { name: "README.md", size: 1800, mtime: new Date().toISOString() }, { name: "plan.pdf", size: 220000, mtime: new Date().toISOString() }] })),
  office: (q) => (api.mode === "live" ? Live.office(q) : Promise.reject(new Error("démo"))),
  costs: (d) => (api.mode === "live" ? Live.costs(d) : Promise.reject(new Error("Les dépenses s'affichent une fois relié à un PC."))),
  autoQuota: (on) => (api.mode === "live" ? Live.autoQuota(on) : Promise.resolve({ auto_quota: on })),
  queue: () => (api.mode === "live" ? Live.queue() : Promise.resolve({ items: [] })),
  uploadReplace: (id, data) => (api.mode === "live" ? Live.uploadReplace(id, data) : Promise.resolve({})),
  queueAdd: (b) => (api.mode === "live" ? Live.queueAdd(b) : Promise.reject(new Error("démo"))),
  agentStop: (r, t) => (api.mode === "live" ? Live.agentStop(r, t) : Promise.resolve({ ok: false })),
  agentDetail: (s, i) => (api.mode === "live" ? Live.agentDetail(s, i) : Promise.resolve({ steps: [] })),
  prefs: (b) => (api.mode === "live" ? Live.prefs(b) : Promise.resolve({ parallel_agents: "auto", ...(b || {}) })),
  queueAct: (i, b) => (api.mode === "live" ? Live.queueAct(i, b) : Promise.resolve({ items: [] })),
  resumes: () => (api.mode === "live" ? Live.resumes() : Promise.resolve({ items: [] })),
  resumeAdd: (b) => (api.mode === "live" ? Live.resumeAdd(b) : Promise.reject(new Error("démo"))),
  resumeAct: (i, x) => (api.mode === "live" ? Live.resumeAct(i, x) : Promise.resolve({ items: [] })),
  searchAll: (q, only) => (api.mode === "live" ? Live.searchAll(q, only) : Promise.resolve({ groups: [], words: [] })),
  fileText: (o) => (api.mode === "live" ? Live.fileText(o) : Promise.resolve({ text: "# Démo\nAperçu d'un fichier texte.", path: o.file })),
  saveFile: (b) => (api.mode === "live" ? Live.saveFile(b) : Promise.resolve({ path: (b.dir ? b.dir + "/" : "") + b.name, size: 1 })),
  isPreview(feature) { return this.mode === "live" && this.demoOnly.has(feature); },
};

const DEMO_DEVICES = { backend: "Running", health: [], suffix: "exemple.ts.net", devices: [
  { name: "tour-monsieur", os: "windows", ips: ["100.64.0.10"], ip4: "100.64.0.10", online: true, direct: true, latency: 0, mine: true, self: true, server: { pc: "TOUR-MONSIEUR", version: "2.23.1", port: 8791, url: "http://100.64.0.10:8791/", ms: 0 } },
  { name: "portable-x1", os: "windows", ips: ["100.64.0.11"], ip4: "100.64.0.11", online: true, direct: true, latency: 38, mine: true, self: false, server: { pc: "PORTABLE-X1", version: "2.23.1", port: 8791, url: "http://100.64.0.11:8791/", ms: 38 } },
  { name: "pixel", os: "android", ips: ["100.64.0.12"], ip4: "100.64.0.12", online: true, direct: true, latency: null, mine: true, self: false, server: null },
  { name: "nas", os: "linux", ips: ["100.64.0.13"], ip4: "100.64.0.13", online: false, last_seen: new Date(Date.now() - 5.5 * 3600e3).toISOString(), direct: false, relay: "par", latency: null, mine: true, self: false, server: null }] };
const DEMO_LOGS = { pc: "démo", version: "2.23.1", count: 4, lines: [
  { ts: new Date(Date.now() - 600e3).toISOString(), level: "info", src: "server", msg: "serveur 2.2.0 démarré : 127.0.0.1:8791" },
  { ts: new Date(Date.now() - 400e3).toISOString(), level: "info", src: "audit", msg: "login" },
  { ts: new Date(Date.now() - 300e3).toISOString(), level: "warn", src: "audit", msg: "pin-fail ip=100.64.0.12" },
  { ts: new Date(Date.now() - 100e3).toISOString(), level: "error", src: "server", msg: "relais vers PORTABLE-X1 impossible : TimeoutError" }] };

const DEMO_CATALOG = { source: "démo", claude_default: "sonnet", models: [
  { id: "claude-fable-5-2", family: "fable", label: "Fable 5.2", context: "1M", in: 8, out: 40, status: "current", recent: null },
  { id: "claude-opus-5-6", family: "opus", label: "Opus 5.6", context: "1M", in: 4, out: 20, status: "current", recent: "x" },
  { id: "claude-sonnet-5-6", family: "sonnet", label: "Sonnet 5.6", context: "1M", in: 2, out: 10, status: "current", recent: "x" },
  { id: "claude-haiku-5-5", family: "haiku", label: "Haiku 5.5", context: "1M", in: 0.1, out: 0.5, status: "current", recent: null },
  { id: "claude-opus-5-5", family: "opus", label: "Opus 5.5", context: "1M", in: 4, out: 20, status: "older", recent: null },
  { id: "claude-sonnet-5-5", family: "sonnet", label: "Sonnet 5.5", context: "1M", in: 2, out: 10, status: "older", recent: null }],
  latest: { opus: { id: "claude-opus-5-6", label: "Opus 5.6" }, sonnet: { id: "claude-sonnet-5-6", label: "Sonnet 5.6" }, haiku: { id: "claude-haiku-5-5", label: "Haiku 5.5" } }, moves: {} };
function demoLimits() {
  const now = Date.now(), iso = (ms) => new Date(ms).toISOString();
  const days = Array.from({ length: 14 }, (_, i) => { const t = now - (13 - i) * 864e5, k = [0.4, 0.9, 0.2, 1.2, 0.7, 0.1, 0.3, 1.0, 1.4, 0.8, 0.5, 1.1, 0.6, 1.3][i];
    return { date: iso(t).slice(0, 10), tokens: Math.round(k * 900000), input: Math.round(k * 20000), output: Math.round(k * 60000), cache: Math.round(k * 820000), cost: +(k * 1.8).toFixed(2), msgs: Math.round(k * 40) }; });
  return { now: iso(now), exact: null, source: "démo", events: 412, note: "Valeurs de démonstration.", limit_hit: null,
    session: { active: true, estimated: false, start: iso(now - 2.4 * 36e5), end: iso(now + 2.6 * 36e5), remaining_s: 2.6 * 3600, tokens: 187000, cost: 2.01, msgs: 38, pct: 62, limit_tokens: 300000 },
    week: { estimated: false, tokens: 4200000, cost: 18.4, pct: 48, limit_tokens: 8750000, window: "7 jours glissants" },
    opus_week: { applies: true, estimated: true, tokens: 1300000, cost: 9.6, pct: 31, limit_tokens: 4200000, window: "7 jours glissants" },
    days, by_model: [{ family: "opus", tokens: 1300000, cost: 9.6 }, { family: "sonnet", tokens: 2400000, cost: 7.9 }, { family: "haiku", tokens: 500000, cost: 0.9 }] };
}
