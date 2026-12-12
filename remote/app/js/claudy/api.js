// ClaudyBot : accès aux routes comptes / contexte / stockage / import / assistant (+ données de démo hors ligne).
import { api, cfg, Live, buildURL } from "../api.js";
import * as Cache from "../cache.js";

const LOCAL_ONLY = new Set(["/api/setup"]);
async function req(method, path, { q = {}, body, timeout = 30000, pc } = {}) {
  const u = new URL((cfg.base || location.origin).replace(/\/$/, "") + path);
  for (const [k, v] of Object.entries(q)) if (v != null && v !== "") u.searchParams.set(k, v);
  const target = pc === undefined ? cfg.pc : pc;
  if (target && Live.me && target !== Live.me.pc && !LOCAL_ONLY.has(path)) u.searchParams.set("pc", target);
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  let r;
  try {
    r = await fetch(u, { method, credentials: "same-origin", cache: "no-store", signal: ctl.signal,
      headers: { "X-CBR": "1", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { throw new Error(e.name === "AbortError" ? "Délai dépassé" : "Serveur injoignable"); } finally { clearTimeout(t); }
  let d = null; try { d = await r.json(); } catch { d = null; }
  if (!r.ok) { const err = new Error((d && d.error) || `Erreur ${r.status}`); err.status = r.status; throw err; }
  return d;
}
// lectures d'affichage gardées sur l'appareil (rien de vivant : ni tours, ni autorisations, ni progression)
const KEEP = /^\/api\/(away|home|setup|storage|accounts|accounts\/usage|ext\/skills|ext\/plugins|ext\/mcp|connectors|studio\/agents|studio\/gallery|groups|checkin)$/;
let posted = 0;
const G = (p, q, o) => {
  if (api.mode !== "live") return Promise.resolve(DEMO.get(p, q));
  const net = () => req("GET", p, { q, ...o });
  if (!KEEP.test(p) || q?.force || Date.now() - posted < 5000) return net();   // après une action : l'état réel, pas l'ancien
  return Cache.kept(`cb:${o?.pc ?? cfg.pc ?? ""}:${p}?${new URLSearchParams(q || {})}`, net);
};
const keyOf = (p) => `cb:${cfg.pc || ""}:${p}`;
/** Lecture « d'abord ce qu'on sait » : paint(données, ancien) est appelé avec la copie gardée (sans réseau), puis avec la réponse. */
async function stale(path, paint) {
  if (api.mode !== "live") { paint(await G(path), false); return; }
  const key = keyOf(path), old = await Cache.get(key).catch(() => null);
  if (old) paint(old.data, true);
  try {
    const data = await req("GET", path, {});
    Cache.put(key, data);
    if (!old || JSON.stringify(old.data) !== JSON.stringify(data)) paint(data, false);
  } catch (e) { if (!old) throw e; }
}
const P = (p, body, o) => { posted = Date.now(); return api.mode === "live" ? req("POST", p, { body: body || {}, ...o }).finally(() => { posted = Date.now(); }) : Promise.resolve(DEMO.post(p, body || {})); };

export const cb = {
  stale,
  accounts: () => G("/api/accounts"),
  usage: () => G("/api/accounts/usage"),
  addLogin: (label, email) => P("/api/accounts", { action: "create-login", label, email }, { timeout: 45000 }),
  addToken: (label, token, plan) => P("/api/accounts", { action: "add-token", label, token, plan }),
  addKey: (label, key) => P("/api/accounts", { action: "add-apikey", label, key }),
  loginStatus: (flow) => G(`/api/accounts/login/${flow}`),
  loginCode: (flow, code) => P(`/api/accounts/login/${flow}/code`, { code }, { timeout: 45000 }),
  loginCancel: (flow) => P(`/api/accounts/login/${flow}/cancel`),
  relogin: (id) => P(`/api/accounts/${id}/login`, {}, { timeout: 45000 }),
  updateAccount: (id, patch) => P(`/api/accounts/${id}`, patch),
  deleteAccount: (id) => P(`/api/accounts/${id}/delete`),
  refreshAccount: (id) => P(`/api/accounts/${id}/refresh`),
  clearLimit: (id) => P(`/api/accounts/${id}/clear-limit`),
  simulateLimit: (id) => P(`/api/accounts/${id}/simulate-limit`),
  order: (ids) => P("/api/accounts/order", { ids }),
  accSettings: (patch) => P("/api/accounts/settings", patch),
  planLimits: (account) => G("/api/limits/plan", { account }),
  context: (session, model, account, exact) => G("/api/context", { session, model, account, exact: exact ? 1 : undefined }, { timeout: 45000 }),
  setContext: (session_id, value, model) => P("/api/context", { session_id, value, model }),
  storage: () => G("/api/storage", {}, { timeout: 60000 }),
  disks: (force) => G("/api/storage/disks", { force: force ? 1 : "" }, { timeout: 60000 }),
  bench: (root) => P("/api/storage/bench", { root }, { timeout: 120000 }),
  addLocation: (path, max_gb, label) => P("/api/storage/location", { path, max_gb, label }),
  delLocation: (id) => P(`/api/storage/location/${id}/delete`),
  migrate: (category, location, dry) => P("/api/storage/migrate", { category, location, dry }, { timeout: 600000 }),
  rollbackMig: (id) => P("/api/storage/rollback", { id }),
  storageSetup: (root, max_gb) => P("/api/storage/setup", { root, max_gb }, { timeout: 600000 }),
  archive: () => P("/api/storage/archive", {}, { timeout: 300000 }),
  replica: () => G("/api/storage/replica", {}, { timeout: 30000 }),
  replicaSend: (peer, dry) => P("/api/storage/replica", { peer, dry }, { timeout: 300000 }),
  convsync: () => G("/api/convsync", {}, { timeout: 30000 }),
  convsyncNow: () => P("/api/convsync", {}, { timeout: 600000 }),
  importSources: () => G("/api/import/sources", {}, { timeout: 60000 }),
  importPlan: (path, format) => P("/api/import/plan", { path, format }, { timeout: 600000 }),
  importApply: (id, kinds) => P(`/api/import/${id}/apply`, { kinds }, { timeout: 600000 }),
  importRollback: (id) => P(`/api/import/${id}/rollback`),
  importHistory: () => G("/api/import/history"),
  setup: () => G("/api/setup", {}, { pc: "" }),
  setupStep: (step, extra = {}) => P("/api/setup", { step, ...extra }, { pc: "" }),
  // accueil Agents (2.5)
  home: () => G("/api/home"),
  homeAgent: (slug) => G(`/api/home/agent/${encodeURIComponent(slug)}`),
  agentMemory: (slug, id) => G(`/api/home/agent/${encodeURIComponent(slug)}/memory/${id}`),
  agentSkills: (slug, add, remove) => P(`/api/home/agent/${encodeURIComponent(slug)}/skills`, { add: add || [], remove: remove || [] }),
  agentUpdate: (slug, patch) => P(`/api/studio/agent/${encodeURIComponent(slug)}`, patch),
  skills: (q, where) => G("/api/ext/skills", { ...(q ? { q } : {}), ...(where ? { where } : {}), limit: 400 }),
  skillGet: (n) => G(`/api/ext/skills/${encodeURIComponent(n)}`),
  skillToggle: (n, on) => P(`/api/ext/skills/${encodeURIComponent(n)}/${on ? "activate" : "deactivate"}`),
  skillQuarantine: (n) => P(`/api/ext/skills/${encodeURIComponent(n)}/quarantine`),
  skillSave: (n, text) => P(`/api/ext/skills/${encodeURIComponent(n)}/save`, { text }),
  plugins: () => G("/api/ext/plugins", {}, { timeout: 120000 }),
  pluginCatalog: (q, market, offset = 0) => G("/api/ext/plugins", { available: 1, ...(q ? { q } : {}), ...(market ? { market } : {}), offset, limit: 40 }, { timeout: 240000 }),
  pluginAudit: (id) => G("/api/ext/plugins/audit", { id }, { timeout: 240000 }),
  pluginAction: (action, id, extra = {}) => P(`/api/ext/plugins/${action}`, { id, ...extra }, { timeout: 330000 }),
  marketplace: (action, o = {}) => P(`/api/ext/marketplaces/${action}`, o, { timeout: 330000 }),
  mcpList: () => G("/api/ext/mcp", {}, { timeout: 120000 }),
  mcpTools: (name) => G(`/api/ext/mcp/${encodeURIComponent(name)}/tools`, {}, { timeout: 60000 }),
  mcpCall: (name, tool, args) => P(`/api/ext/mcp/${encodeURIComponent(name)}/call`, { tool, arguments: args }, { timeout: 90000 }),
  mcpAdd: (spec) => P("/api/ext/mcp", spec, { timeout: 90000 }),
  mcpRemove: (name, scope) => P(`/api/ext/mcp/${encodeURIComponent(name)}/remove`, { scope }, { timeout: 90000 }),
  mcpOauthStart: (name, url, scope) => P("/api/ext/mcp/oauth/start", { name, url, scope, base: location.origin }, { timeout: 60000 }),
  skillInstall: (url, activate) => P("/api/ext/skills/install", { url, activate: !!activate }, { timeout: 240000 }),
  homeStart: (slug) => P(`/api/home/agent/${encodeURIComponent(slug)}/start`),
  homeSection: (slug, section) => P(`/api/home/agent/${encodeURIComponent(slug)}/section`, { section }),
  homeLink: (slug, session) => P(`/api/home/agent/${encodeURIComponent(slug)}/link`, { session }),
  homeOrder: (order) => P("/api/home/order", { order }),
  homeHero: (slug) => P("/api/home/hero", { slug }),
  studioCreate: (a) => P("/api/studio/agent", a),
  studioMeta: () => G("/api/studio/agents"),
  studioGet: (slug) => G(`/api/studio/agent/${encodeURIComponent(slug)}`),
  studioRestore: (slug, version) => P(`/api/studio/agent/${encodeURIComponent(slug)}/restore`, { version }),
  studioDuplicate: (slug) => P(`/api/studio/agent/${encodeURIComponent(slug)}/duplicate`),
  studioTrash: (slug) => P(`/api/studio/agent/${encodeURIComponent(slug)}/delete`),
  studioTrashList: () => G("/api/studio/trash"),
  studioTrashRestore: (id) => P("/api/studio/trash/restore", { id }),
  studioExport: (slug) => G(`/api/studio/agent/${encodeURIComponent(slug)}/export`),
  studioImport: (data, folder) => P("/api/studio/import", { data, folder }),
  studioGallery: () => G("/api/studio/gallery"),
  studioFromGallery: (id, name, folder) => P("/api/studio/gallery", { id, name, folder }),
  studioEvalsSave: (slug, evals) => P(`/api/studio/agent/${encodeURIComponent(slug)}/evals`, { evals }),
  studioEvalRun: (slug) => P(`/api/studio/agent/${encodeURIComponent(slug)}/eval`, {}, { timeout: 900000 }),
  studioTry: (slug, prompt) => P(`/api/studio/agent/${encodeURIComponent(slug)}/try`, { prompt }, { timeout: 200000 }),
  // ---- Espace Code (git, diff, worktrees, terminal, PR) : cwd = dossier du projet
  // ---- Mode autonome (2.32)
  planPage: (session, lang) => P("/api/plan/artifact", { session, lang }),
  carnet: (q) => G("/api/carnet", { all: 1, q }, { pc: null }),
  carnetGet: (id, pc) => G(`/api/carnet/${id}`, undefined, { pc }),
  carnetSegs: (id, b, pc) => P(`/api/carnet/${id}/segs`, b, { pc }),
  carnetFinish: (id, pc) => P(`/api/carnet/${id}/finish`, {}, { pc }),
  carnetAct: (id, act, b, pc) => P(`/api/carnet/${id}/${act}`, b, { pc, timeout: act === "ask" ? 200000 : 30000 }),
  carnetAdd: (b) => P("/api/carnet/note", b),
  carnetSuggest: (b) => P("/api/carnet/suggest", b, { timeout: 70000 }),
  carnetExport: (id, lang, pc, transcript) => G(`/api/carnet/${id}/export`, { lang, transcript }, { pc }),
  carnetURL: (id, lang, pc) => buildURL(`/api/carnet/${id}/export`, { lang, dl: 1 }, pc),
  publicList: () => G("/api/public", { all: 1 }, { pc: null }),
  publicCheck: (b, pc) => P("/api/public/check", b, { pc, timeout: 60000 }),
  publicPublish: (b, pc) => P("/api/public/publish", b, { pc, timeout: 200000 }),
  publicAct: (id, act, b, pc) => P(`/api/public/${id}/${act}`, b, { pc, timeout: 200000 }),
  publicSettings: (b, pc) => P("/api/public/settings", b, { pc }),
  missions: (session) => G("/api/missions", session ? { session } : undefined),
  mission: (id) => G(`/api/missions/${encodeURIComponent(id)}`),
  missionStart: (b) => P("/api/missions", b, { timeout: 45000 }),
  missionDo: (id, op, extra) => P(`/api/missions/${encodeURIComponent(id)}`, { op, ...(extra || {}) }),
  sessionTitle: (id, title) => P(`/api/session/${encodeURIComponent(id)}/title`, { title }),
  codeInfo: (cwd) => G("/api/code/info", { cwd }),
  codeStatus: (cwd) => G("/api/code/status", { cwd }),
  codeDiff: (cwd, file, staged) => G("/api/code/diff", { cwd, file, staged: staged ? 1 : "" }, { timeout: 45000 }),
  codeLog: (cwd, n = 50) => G("/api/code/log", { cwd, n }),
  codeShow: (cwd, commit) => G("/api/code/show", { cwd, commit }, { timeout: 45000 }),
  codeBranches: (cwd) => G("/api/code/branches", { cwd }),
  codeBranch: (cwd, name, create) => P("/api/code/branch", { cwd, name, create: !!create }),
  codeStage: (cwd, files, on = true) => P(on ? "/api/code/stage" : "/api/code/unstage", { cwd, files }),
  codeCommit: (cwd, message) => P("/api/code/commit", { cwd, message }, { timeout: 70000 }),
  codeDiscard: (cwd, files) => P("/api/code/discard", { cwd, files }),
  codeBackups: (cwd) => G("/api/code/backups", { cwd }),
  codeRestore: (id) => P("/api/code/backup/restore", { id }),
  codeWorktreeAdd: (cwd, name, base) => P("/api/code/worktree", { cwd, name, base }, { timeout: 130000 }),
  codeWorktreeRemove: (cwd, path) => P("/api/code/worktree/remove", { cwd, path }, { timeout: 130000 }),
  codePrDraft: (cwd, base) => G("/api/code/pr-draft", { cwd, base }),
  codePr: (cwd, b) => P("/api/code/pr", { cwd, ...b, confirm: true }, { timeout: 320000 }),
  codeInit: (cwd) => P("/api/code/init", { cwd }),
  codeRun: (cwd, cmd) => P("/api/code/run", { cwd, cmd }),
  codeJob: (cwd, id, since) => G("/api/code/job", { cwd, id, since }),
  codeJobs: (cwd) => G("/api/code/jobs", { cwd }),
  codeJobInput: (cwd, id, text) => P("/api/code/job/input", { cwd, id, text }),
  codeJobStop: (cwd, id) => P("/api/code/job/stop", { cwd, id }),
  codeTurn: (cwd, run) => G("/api/code/turn", { cwd, run }, { timeout: 45000 }),
  codeTurns: (cwd, session) => G("/api/code/turns", { cwd, session }, { timeout: 45000 }),
  codeTurnRevert: (cwd, run, files) => P("/api/code/turn/revert", { cwd, run, files }),
  codeCi: (cwd) => G("/api/code/ci", { cwd }, { timeout: 70000 }),
  ptyList: (cwd) => G("/api/code/pty/list", { cwd }),
  ptyOpen: (cwd, cols, rows) => P("/api/code/pty/open", { cwd, cols, rows }),
  ptyRead: (cwd, id, since) => G("/api/code/pty/read", { cwd, id, since, wait: 20 }, { timeout: 30000 }),
  ptyWrite: (cwd, id, data) => P("/api/code/pty/write", { cwd, id, data }),
  ptyResize: (cwd, id, cols, rows) => P("/api/code/pty/resize", { cwd, id, cols, rows }),
  ptyClose: (cwd, id) => P("/api/code/pty/close", { cwd, id }),
  away: (since) => G("/api/away", { since }),
  agentsStatus: () => G("/api/agents/status", { pcs: "all" }, { pc: null }),   // 2.30 : ce que font les agents sur tous les PC
  connectors: (fresh) => G("/api/connectors", fresh ? { fresh: 1 } : {}, { timeout: fresh ? 150000 : 20000 }),
  connectorCatalog: (p) => G("/api/connectors/catalog", p, { timeout: 45000 }),
  connectorDetail: (slug) => G(`/api/connectors/catalog/${encodeURIComponent(slug)}`, {}, { timeout: 45000 }),
  connectorToggle: (name, on) => P("/api/connectors/toggle", { name, on }),
  stopAll: () => P("/api/stop-all"),
  desktop: () => G("/api/desktop"),
  desktopWindows: () => G("/api/desktop/windows"),
  desktopAct: (act, body) => P(`/api/desktop/${act}`, body),
  phoneAct: (act, body) => P(`/api/phone/${act}`, body),
  browser: () => G("/api/browser"),
  browserAct: (key, action, body) => P(`/api/browser/${encodeURIComponent(key)}`, { ...body, action }, { timeout: 70000 }),
  groups: () => G("/api/groups"),
  groupSave: (id, data) => P(id ? `/api/groups/${id}` : "/api/groups", data),
  groupDelete: (id) => P(`/api/groups/${id}/delete`),
  groupRestore: (id) => P(`/api/groups/${id}/restore`),
  suggestions: (session) => G("/api/suggestions", { session }),
  suggestDecide: (id, action) => P(`/api/suggestions/${id}`, { action }),
  checkin: () => G("/api/checkin"),
  checkinSet: (freq) => P("/api/checkin", { freq }),
  checkinRun: () => P("/api/checkin", { run: true }),
  awaySeen: () => P("/api/away/seen"),
  awayTell: (since) => P("/api/away/digest", { since }, { timeout: 140000 }),
};

// ------------------------------------------------------------------ démo (aucun PC contacté)
const PLANS = { pro: { label: "Pro", price: "20 $/mois", five_hour: true, weekly: true, note: "Limite de session 5 h + limite hebdomadaire." },
  ultra: { label: "Ultra (ex-Max 20x)", price: "200 $/mois", five_hour: false, weekly: true, note: "Compte vérifié : aucune limite 5 h, seulement l'hebdomadaire (10× Pro)." },
  max: { label: "Max (ex-Max 5x)", price: "100 $/mois", five_hour: true, weekly: true, note: "5× Pro toutes les 5 h et chaque semaine." } };
const acc = (id, label, kind, plan, state = "ok", extra = {}) => ({ id, label, kind, enabled: true, priority: 0, system: kind === "system", has_secret: true, plan, plan_info: PLANS[plan],
  status: { loggedIn: true, email_hint: "vo…@exemple.com" }, health: { state, logged_in: true, days_left: kind === "token" ? 361 : 17, limited_until: state === "limite" ? new Date(Date.now() + 5400e3).toISOString() : null }, ...extra });
const DEMO_DISKS = [{ letter: "C", root: "C:\\", label: "", total: 996e9, free: 87e9, kind: "NVMe", preferred: false, bench: { write_mbs: 1850, read_mbs: 2900, small_files_s: 410 } },
  { letter: "W", root: "W:\\", label: "Sauvegarde", total: 1000e9, free: 609e9, kind: "USB", preferred: true, bench: { write_mbs: 96, read_mbs: 110, small_files_s: 38 } },
  { letter: "E", root: "E:\\", label: "", total: 2.7e9, free: 2.6e9, kind: "inconnu", preferred: false, bench: null }];
let demoPhone = null;
let demoDesk = { supported: true, active: false, hotkey: "Ctrl+Alt+F12" };
const DAGO = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const dag = (slug, name, shape, color, section, last, h, role = "assistant") => ({ slug, name, section, purpose: `Agent ${name}`, avatar: { shape, color },
  conversations: last ? 3 : 0, last: last ? { text: last, updated: DAGO(h), role, session: "demo-" + slug } : null });
const DEMO_HOME = { hero: dag("majordome", "Majordome", "cloud", "#D97757", "Agents", "Monsieur, tout est en ordre.", 1),
  order: ["Données", "Recherche", "Web", "Réseaux"], sections: [
    { name: "Données", agents: [dag("analyste", "Analyste", "drop", "#1FA58C", "Données", "Monsieur, le tableau du mois est prêt.", 200)] },
    { name: "Recherche", agents: [dag("enqueteur", "Enquêteur", "round", "#F2E9DD", "Recherche", "Monsieur, le dossier de sources est prêt.", 2)] },
    { name: "Web", agents: [dag("web-designer", "Web Designer", "star", "#F2E9DD", "Web", "Monsieur, la maquette est terminée.", 4),
      dag("relecteur", "Relecteur", "star", "#1FA58C", "Web", "Message envoyé au Majordome.", 26, "user")] },
    { name: "Réseaux", agents: [dag("veilleur", "Veilleur", "drop", "#3B82F6", "Réseaux", "Monsieur, la veille du matin est faite.", 3),
      dag("redacteur", "Rédacteur", "blob", "#8B5CF6", "Réseaux", "Voici trois idées de légendes.", 1200, "user")] }] };
/** Notes et réunion d'exemple de la démonstration. */
const demoCarnet = () => {
  const p = { name: "site", cwd: "C:\\Projets\\site" }, n = (id, title, text, added, h, project = p) => ({ id, kind: "note", title, text, added, project, created: DAGO(h), updated: DAGO(h), state: "done", pc: "MonPC", said: text });
  return [n("n0000000000000001", "Page d'accueil plus courte", "Garder trois blocs seulement :\n\n- le titre et un bouton\n- les dernières nouveautés\n- le contact", ["Décider ce que devient le bloc « Avis » retiré.", "Vérifier la page sur un petit téléphone avant de publier."], 2),
    n("n0000000000000002", "Rappel des rendez-vous", "Envoyer un rappel la veille, à 18 h, avec l'adresse.", ["Prévoir un lien pour annuler."], 5),
    n("n0000000000000003", "Idée de cadeau", "Un carnet en cuir pour l'anniversaire de Léa.", [], 30, null),
    { id: "r0000000000000001", kind: "reunion", title: "Point sur le nouveau site", created: DAGO(26), updated: DAGO(25), state: "done", pc: "MonPC", dur: 1860000, summary: "Le nouveau site sort **le 15**. La page d'accueil est validée, il reste les photos et le formulaire de contact.",
      segs: [{ t: 4000, text: "On commence par la date : on sort le quinze." }, { t: 61000, text: "La page d'accueil est validée, il manque les photos." }, { t: 125000, text: "Je m'occupe du formulaire avant vendredi." }], marks: [{ t: 5000, text: "" }],
      decisions: [{ text: "Sortie du site le 15.", seg: 0 }], actions: [{ text: "Finir le formulaire de contact", due: "vendredi", seg: 2 }, { text: "Choisir les photos", done: true, seg: 1 }], questions: [{ text: "Qui répond aux messages du formulaire ?" }],
      topics: [{ title: "Date de sortie", points: ["Le 15, sans report."], seg: 0 }], sources: [] }];
};
const DEMO = {
  get(p) {
    if (p === "/api/home") return DEMO_HOME;
    if (p === "/api/agents/status") return { status: { "enqueteur": { state: "working", what: "Travaille" }, "web-designer": { state: "waiting", what: "Attend votre réponse" } } };
    if (p === "/api/groups") return { groups: [] };
    if (p === "/api/public") return { mode: "ask", host: "", pc: "MonPC", pcs: ["MonPC"], hosts: [{ id: "github", name: "GitHub Pages", account: "camille", why: null }, { id: "brewpage", name: "BrewPage", why: null, days: 30 }],
      pages: [{ id: "p00000000001", title: "Invitation à la fête de quartier", host: "github", hostName: "GitHub Pages", url: "https://camille.github.io/claudybot-pages/invitation-a1b2c3/", updated: DAGO(5), created: DAGO(5), versions: 1, bytes: 48200, files: 3, state: "on", online: true, pc: "MonPC" }] };
    if (p === "/api/carnet") return { pc: "MonPC", pcs: ["MonPC"], entries: demoCarnet().map(({ segs, marks, decisions, questions, topics, sources, ...e }) => (e.kind === "reunion" ? { ...e, actions: 2, open: 1, words: 1480 } : e)) };
    if (/^\/api\/carnet\/d\w+$/.test(p)) return { id: p.slice(12), kind: "dictee", state: "done", notes: demoCarnet().slice(0, 2) };
    if (p.startsWith("/api/carnet/")) return demoCarnet().find((e) => p.includes(e.id)) || demoCarnet()[0];
    if (p === "/api/browser") return { sessions: [], width: 1280, height: 800 };
    if (p === "/api/desktop") return demoDesk;
    if (p === "/api/desktop/windows") return { windows: [{ id: 1, app: "notepad", title: "Liste de courses.txt - Bloc-notes", allowed: true, why: "" },
      { id: 2, app: "winword", title: "Devis boulangerie.docx - Word", allowed: true, why: "" }, { id: 3, app: "mspaint", title: "Affiche.png - Paint", allowed: true, why: "" },
      { id: 4, app: "msedge", title: "", allowed: false, why: "ce type de programme n'est jamais prêté" }, { id: 5, app: "windowsterminal", title: "", allowed: false, why: "ce type de programme n'est jamais prêté" }] };
    if (p === "/api/connectors") return { connectors: [{ name: "claude.ai Gmail", label: "Gmail", source: "claude.ai", status: "connected", enabled: true, prefix: "mcp__claude_ai_Gmail", icon: "" }], fetched: 1, manage: "https://claude.ai/customize/connectors" };
    if (p === "/api/connectors/catalog") return { items: [{ slug: "notion", title: "Notion", line: "Chercher et mettre à jour vos pages", cats: ["Productivité"], verified: true, icon: "" }], total: 1, catalog: 1, categories: [] };
    if (p === "/api/suggestions") return { suggestions: [] };
    if (p === "/api/checkin") return { freq: "off", choices: { off: "Désactivé", "2x": "Matin et soir", "4h": "Toutes les 4 h" }, agent: { slug: "majordome", name: "Majordome" } };
    if (p.startsWith("/api/home/agent/")) {
      const a = [DEMO_HOME.hero, ...DEMO_HOME.sections.flatMap((x) => x.agents)].find((x) => p.endsWith("/" + encodeURIComponent(x.slug))) || DEMO_HOME.hero;
      return { ...a, model: "sonnet", skills: ["recherche"], memory_files: 4, source: "claudybot", cwd: "C:\ClaudyBot\projects\agents\\" + a.slug,
        conversations: a.last ? [{ id: a.last.session, title: `${a.name} — conversation`, updated: a.last.updated, messages: 42, last: a.last }] : [] };
    }
    if (p === "/api/accounts") return { accounts: [acc("principal", "Compte du PC", "system", "pro"), acc("perso-2-a1b2", "Compte perso 2", "login", "ultra"), acc("secours-c3d4", "Secours", "token", "max", "limite")],
      settings: { auto_switch: true, notify_switch: true, active: "auto", opus_account: "perso-2-a1b2" }, plans: PLANS,
      kinds: [{ id: "login", label: "Connexion à l'abonnement (sans clé API)", how: "Lien Claude à ouvrir, puis code à coller ici" }, { id: "token", label: "Jeton longue durée (claude setup-token)", how: "Valable 1 an" }, { id: "apikey", label: "Clé API Console", how: "Facturée à l'usage" }] };
    if (p === "/api/accounts/usage") return { usage: { principal: { turns: 42, tokens: 1840000, cost: 3.1, limits: 1, switches: 1 }, "perso-2-a1b2": { turns: 17, tokens: 920000, cost: 1.4, limits: 0, switches: 0 } }, switches: [{ ts: new Date().toISOString(), from: "principal", to: "perso-2-a1b2", auto: true }] };
    if (p === "/api/context") return { window: 1000000, window_label: "1M", setting: "auto", effective: 400000, effective_label: "400K", compacts_at: 367000, tokens: 182000, pct_compact: 49.6, pct_window: 18.2, compactions: 1, how: "1M natif",
      options: [{ value: "auto", label: "Auto", desc: "Réglé par Anthropic : ~400K" }, { value: "200000", label: "200K", desc: "Économe" }, { value: "400000", label: "400K", desc: "Équilibré" }, { value: "600000", label: "600K" }, { value: "1000000", label: "1M", desc: "Tout le contexte" }],
      suggestion: { value: "200000", label: "200K", why: "Abonnement Pro : une fenêtre plus petite fait durer votre limite 5 h et hebdo." } };
    if (p === "/api/storage") return { machine: "PC-BUREAU", disks: DEMO_DISKS, locations: [{ id: "loc-a1b2c3", path: "W:\\ClaudyBot", max_gb: 300, online: true, used: 4.2e9, pct: 1.4, label: "W:\\ClaudyBot" }],
      assign: {}, paths: { projects: "W:\\ClaudyBot\\projects", agents: "W:\\ClaudyBot\\agents", conversations: "W:\\ClaudyBot\\conversations", memory: "W:\\ClaudyBot\\memory", imports: "W:\\ClaudyBot\\imports", backups: "W:\\ClaudyBot\\backups" },
      categories: { projects: { label: "Projets locaux", hot: true }, agents: { label: "Dossiers des agents", hot: true }, conversations: { label: "Archive des conversations" }, memory: { label: "Mémoire (copie)" }, imports: { label: "Imports" }, backups: { label: "Sauvegardes" } },
      suggest: { preferred_present: true, categories: { projects: { root: "W:\\", why: ["disque W: choisi par Monsieur", "USB, ~96 Mo/s (mesuré), 609 Go libres", "plus rapide possible : C:\\ (NVMe)"] } } }, migrations: [] };
    if (p === "/api/import/sources") return { sources: [{ path: "W:\\Export-Agents", format: "grokbot" }, { path: "W:\\OpenBot-Export\\openbot.zip", format: "zip", size: 65061808 }] };
    if (p === "/api/import/history") return { imports: [] };
    if (p === "/api/setup") return { done: false, steps: {}, auto: { accounts: 1, storage_locations: 0, imports: 0 } };
    if (p === "/api/limits/plan") return { plan: "pro", plan_info: PLANS.pro };
    return {};
  },
  post(p, b) {
    if (p === "/api/carnet/suggest") return { ideas: b.before?.length ? [] : [{ type: "manque", text: "Prévoir le cas où la personne annule : un lien dans le rappel libère le créneau." }, { type: "question", text: "Le rappel part aussi pour un rendez-vous pris le jour même ?" }] };
    if (/^\/api\/carnet\/\w+\/(segs|finish)$/.test(p)) return { ok: true, n: b.from + (b.segs || []).length || 0, state: p.endsWith("finish") ? "work" : "rec" };
    if (p === "/api/desktop/start") return (demoDesk = { supported: true, active: true, hotkey: "Ctrl+Alt+F12", id: "demo", mode: b.mode, left: b.minutes * 60, paused: null, log: [], windows: [{ id: 1, app: "notepad", title: "Liste de courses.txt - Bloc-notes" }] });
    if (p === "/api/phone/start") return (demoPhone = { active: true, token: "demo", queue: [{ id: "g1", do: "look" }, { id: "g2", do: "tap", x: 10, y: 20 }] });
    if (p === "/api/phone/next") return demoPhone?.queue.length ? { cmd: demoPhone.queue.shift() } : new Promise((ok) => setTimeout(() => ok(demoPhone ? {} : { over: true }), 1000));
    if (p === "/api/phone/result") { (window.__phoneResults ||= []).push(b); return { ok: true }; }
    if (p === "/api/phone/stop") { demoPhone = null; return { active: false }; }
    if (p === "/api/desktop/stop") return (demoDesk = { supported: true, active: false, hotkey: "Ctrl+Alt+F12" });
    if (p.startsWith("/api/home/")) return p.endsWith("/start") ? { cwd: "C:\ClaudyBot\projects\agents\demo", agent: "demo" } : { ok: true };
    if (p === "/api/studio/agent") return { slug: "demo-nouvel-agent", name: b.name };
    if (p === "/api/accounts" && b.action === "create-login") return { account: { id: "demo-x", label: b.label }, flow: { flow: "0123456789abcdef", state: "waiting_code", url: "https://claude.ai/oauth/authorize?demo=1", expires_in: 600 } };
    if (p.includes("/code")) return { state: "done" };
    if (p === "/api/import/plan") return { id: "20261209-120000-abcd", format: "grokbot", total: 1450, skipped: 3, skipped_examples: [{ what: "Agent exclu", why: "agent bloqué (règle de Monsieur)" }],
      counts: { agent: { "nouveau": 12, "mise à jour": 2, "identique": 40 }, conversation: { "nouveau": 26, "mise à jour": 0, "identique": 0 }, memory: { "nouveau": 31, "mise à jour": 0, "identique": 4 }, skill: { "nouveau": 380, "mise à jour": 0, "identique": 900 } } };
    if (p.endsWith("/apply")) return { created: 449, replaced: 2 };
    if (p === "/api/context") return { ok: true, value: b.value, label: b.value === "auto" ? "Auto" : `${Math.round(b.value / 1000)}K` };
    if (p === "/api/storage/bench") return { bench: { write_mbs: 96, read_mbs: 110, small_files_s: 38 } };
    if (p === "/api/storage/setup") return { paths: {}, categories: {} };
    if (p === "/api/setup") return { done: !!b.done || b.step === "done", steps: {} };
    return { ok: true };
  },
};
export const fmtBytes = (n) => (n == null ? "—" : n >= 1e12 ? (n / 1e12).toFixed(1) + " To" : n >= 1e9 ? Math.round(n / 1e9) + " Go" : n >= 1e6 ? Math.round(n / 1e6) + " Mo" : Math.round(n / 1e3) + " Ko");
export const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(".0", "") + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(n || 0));
export const KIND_LABEL = { system: "Compte du PC", login: "Abonnement (lien)", token: "Jeton 1 an", apikey: "Clé API" };
export const STATE_LABEL = { ok: "Prêt", limite: "À sa limite", deconnecte: "Déconnecté", expire_bientot: "Expire bientôt" };
