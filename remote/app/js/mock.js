// Adaptateur de démonstration : même contrat que l'adaptateur live (voir api.js), sans réseau.
const now = () => Date.now();
const ago = (min) => new Date(now() - min * 60000).toISOString();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Math.random().toString(16).slice(2, 10);
const ROOT = "C:/Users/Monsieur/ClaudyBot";

const PROJECTS = [
  { id: "appli-atelier", name: "Appli Atelier", cwd: `${ROOT}/appli-atelier`, sessions: 14, updated: ago(6) },
  { id: "jeu-des-iles", name: "Jeu des îles", cwd: `${ROOT}/jeux/jeu-des-iles`, sessions: 9, updated: ago(95) },
  { id: "extension-notes", name: "Extension Notes", cwd: `${ROOT}/extension-notes`, sessions: 6, updated: ago(60 * 26) },
  { id: "site-boulangerie", name: "Site de la boulangerie", cwd: `${ROOT}/site-boulangerie`, sessions: 21, updated: ago(60 * 50) },
  { id: "archive", name: "Archive", cwd: `${ROOT}/Archive`, sessions: 3, updated: ago(60 * 24 * 6), read_only: true },
];
const SESSIONS = [
  { id: "s-remote-ui", project: "appli-atelier", title: "Brancher l'appli mobile sur le serveur", msgs: 28, upd: 6,
    last: "Les routes /api/runs et /api/permissions répondent. J'attaque le flux SSE." },
  { id: "s-perm", project: "appli-atelier", title: "Relais des permissions vers le téléphone", msgs: 16, upd: 52,
    last: "perm_mcp.py transmet chaque demande, délai de 10 min puis refus." },
  { id: "s-jeu-boss", project: "jeu-des-iles", title: "Équilibrer les boss des mondes 3 et 4", msgs: 34, upd: 95,
    last: "Le boss du volcan passe de 45 s à 60 s, jauge plus clémente." },
  { id: "s-jeu-sound", project: "jeu-des-iles", title: "Ajouter le mixage audio et le bouton muet", msgs: 12, upd: 60 * 5,
    last: "Le bouton muet est mémorisé entre deux parties." },
  { id: "s-notes-fav", project: "extension-notes", title: "Favicons réels au lieu des monogrammes", msgs: 19, upd: 60 * 26,
    last: "API _favicon branchée, globe neutre en repli." },
  { id: "s-boulangerie-carte", project: "site-boulangerie", title: "Page de la carte et des horaires", msgs: 41, upd: 60 * 50,
    last: "Publié, md5 en ligne identique au build local." },
  { id: "s-boulangerie-qa", project: "site-boulangerie", title: "Accessibilité et affichage de 360 à 1920 px", msgs: 9, upd: 60 * 74,
    last: "0 violation, 0 erreur console sur les 7 pages." },
  { id: "s-archive-audit", project: "archive", title: "Lecture seule : audit du planificateur", msgs: 7, upd: 60 * 24 * 6,
    last: "Rapport rédigé, aucune modification (dossier protégé)." },
];
const proj = (id) => PROJECTS.find((p) => p.id === id);
const sessionRow = (s) => ({ id: s.id, project: s.project, cwd: proj(s.project).cwd, title: s.title,
  last: { role: "assistant", text: s.last }, updated: ago(s.upd), messages: s.msgs, read_only: !!proj(s.project).read_only });

const HISTORY = {
  "s-remote-ui": [
    { role: "user", kind: "text", text: "Vérifie que l'app mobile parle bien au serveur : routes, flux SSE et permissions." },
    { role: "assistant", kind: "thinking", text: "Je dois lire server.py pour lister les routes, puis comparer avec les appels de l'app. Le flux SSE reprend avec ?from=, il faut le gérer côté client." },
    { role: "assistant", kind: "text", text: "Je commence par l'inventaire des routes côté serveur." },
    { role: "assistant", kind: "tool", tool: "Grep", text: JSON.stringify({ pattern: "/api/", path: "remote/server/server.py" }) },
    { role: "tool", kind: "tool_result", text: "165: /api/me\n174: /api/pcs\n176: /api/projects\n181: /api/sessions\n192: /api/agents\n194: /api/permissions\n198: /api/runs/(\\w+)/events\n257: /api/chat" },
    { role: "assistant", kind: "tool", tool: "Edit", text: JSON.stringify({ file_path: "remote/app/js/api.js",
      old_string: "es.onerror = () => es.close();", new_string: "es.onerror = () => {\n  es.close();\n  timer = setTimeout(open, backoff());\n};" }) },
    { role: "tool", kind: "tool_result", text: "Fichier modifié : remote/app/js/api.js" },
    { role: "assistant", kind: "text", text: "**C'est branché.** Récapitulatif :\n\n- `GET /api/runs/:id/events` : reprise automatique avec `?from=` après une coupure ;\n- `POST /api/permissions/:id` : décision `allow` ou `deny` ;\n- `POST /api/runs/:id/cancel` : arrêt du tour.\n\n```js\nconst close = api.stream(run, onEvent, { from: 0 });\n```\n\nIl reste à tester la reprise derrière Tailscale Serve." },
  ],
};
function defaultHistory(s) {
  return [
    { role: "user", kind: "text", text: s.title + "." },
    { role: "assistant", kind: "text", text: s.last + "\n\nDites-moi si je poursuis, Monsieur." },
  ];
}

let PENDING = []; const RUNS = {};
const AGENTS = [
  { slug: "chef", name: "Chef d'orchestre", model: "sonnet", role: "orchestrateur", purpose: "Coordonne les autres agents et les PC." },
  { slug: "web-designer", name: "Web Designer", model: "opus", role: "design", purpose: "Maquettes, pages et QA visuelle." },
  { slug: "reviewer", name: "Relecteur", model: "sonnet", role: "qualité", purpose: "Revue de code stricte avant fusion." },
  { slug: "chercheur", name: "Chercheur", model: "sonnet", role: "recherche", purpose: "Recherche web et sources ouvertes, dans les règles." },
];
const MODELS = [{ id: "auto", label: "Auto (routeur)" }, { id: "haiku", label: "Haiku — rapide" },
  { id: "sonnet", label: "Sonnet — standard" }, { id: "opus", label: "Opus — difficile" }];

let TASKS = [
  { id: "t1", title: "Brancher le flux SSE sur l'écran de chat", project: "Appli Atelier", status: "doing", agent: "Chef d'orchestre", due: "aujourd'hui" },
  { id: "t7", title: "Valider le nouveau logo avec le client", project: "Site de la boulangerie", status: "blocked", due: "hier", overdue: true, desc: "En attente de son retour par e-mail." },
  { id: "t2", title: "Tester la reprise après coupure Tailscale", project: "Appli Atelier", status: "todo", due: "aujourd'hui" },
  { id: "t3", title: "Empaqueter l'APK (TWA) et signer", project: "Appli Atelier", status: "todo", due: "demain" },
  { id: "t4", title: "Écouter le mixage audio sur un vrai téléphone", project: "Jeu des îles", status: "todo", due: "jeudi" },
  { id: "t5", title: "Vérifier les 7 pages publiées", project: "Site de la boulangerie", status: "done", agent: "Web Designer" },
  { id: "t6", title: "Vraies icônes dans Extension Notes", project: "Extension Notes", status: "done" },
];
let ROUTINES = [
  { id: "r1", title: "Point du matin", desc: "Résumé des tours de la nuit, coûts et permissions en attente.", when: "Chaque jour · 08:00", on: true, last: { ok: true, at: ago(31) }, model: "haiku", schedule: "0 8 * * *" },
  { id: "r5", title: "Veille bourse Europe", desc: "Surveille le CAC 40 et prévient si un seuil est franchi.", when: "En semaine · 18:00", on: true, last: { ok: true, at: ago(60 * 20) }, model: "haiku", schedule: "0 18 * * 1-5", agent: "chercheur", by: "agent:chercheur", by_agent: true },
  { id: "r2", title: "Veille des dépendances", desc: "npm outdated + audit sur les projets actifs, rapport sans modification.", when: "Lundi · 09:30", on: true, last: { ok: true, at: ago(60 * 24 * 2) }, model: "sonnet" },
  { id: "r3", title: "Sauvegarde des sessions", desc: "Archive les journaux de ~/.claude/projects vers le NAS.", when: "Chaque nuit · 03:00", on: true, last: { ok: false, at: ago(60 * 5.5), note: "NAS injoignable" }, model: "haiku" },
  { id: "r4", title: "Revue hebdomadaire", desc: "Ce qui a été livré, ce qui bloque, prochaines priorités.", when: "Vendredi · 18:00", on: false, last: null, model: "opus" },
];
let MEMORY = [
  { id: "m1", scope: "Profil", text: "S'adresser à l'utilisateur en l'appelant « Monsieur », en français, brièvement.", updated: ago(60 * 24 * 40) },
  { id: "m2", scope: "Règles", text: "Ne jamais modifier Archive : lecture seule, toujours.", updated: ago(60 * 24 * 12) },
  { id: "m3", scope: "Règles", text: "Site de la boulangerie : montrer des captures avant toute mise en ligne.", updated: ago(60 * 24 * 47) },
  { id: "m4", scope: "Préférences", text: "Pas d'emojis décoratifs, pas de cyan dans les interfaces.", updated: ago(60 * 24 * 3) },
  { id: "m5", scope: "Projets", text: "ClaudyBot Remote : PWA + APK, accès uniquement via le tailnet, PIN obligatoire.", updated: ago(60 * 3) },
  { id: "m6", scope: "Préférences", text: "QA systématique : 0 erreur console, 0 violation axe, pas de débordement horizontal.", updated: ago(60 * 24 * 9) },
  { id: "m7", scope: "Projets", text: "Site de la boulangerie : captures sur téléphone avant la mise en ligne, horaires à vérifier.", updated: ago(60 * 24 * 2) },
  { id: "m8", scope: "Projets", text: "Jeu des îles : tester le son sur un vrai téléphone avant chaque version.", updated: ago(60 * 24 * 5) },
  { id: "m9", scope: "Préférences", text: "Captures sur téléphone et sur ordinateur à chaque livraison.", updated: ago(60 * 24 * 1) },
  { id: "m10", scope: "Règles", text: "Aucune mise en ligne sans accord.", updated: ago(60 * 24 * 20) },
];
const INBOX = [
  { id: "n1", kind: "perm", title: "Permission demandée", body: "Bash · npm run build dans appli-atelier", at: ago(2), unread: true, href: "#/chat/s-remote-ui" },
  { id: "n2", kind: "done", title: "Tour terminé", body: "Équilibrer les boss des mondes 3 et 4 · 0,18 $", at: ago(95), unread: true, href: "#/chat/s-jeu-boss" },
  { id: "n3", kind: "fail", title: "Routine en échec", body: "Sauvegarde des sessions : NAS injoignable", at: ago(60 * 5.5), unread: false, href: "#/taches?routines" },
  { id: "n4", kind: "done", title: "Tour terminé", body: "Favicons réels au lieu des monogrammes · 0,07 $", at: ago(60 * 26), unread: false, href: "#/chat/s-notes-fav" },
];

// Scénario d'un tour simulé : réflexion, texte en streaming, outils, permission, diff, résultat.
function script(msg, model) {
  const ask = msg.length > 60 ? msg.slice(0, 57) + "…" : msg;
  return [
    { t: "thinking", text: `Demande : « ${ask} ». Je lis d'abord le fichier concerné, puis je propose une modification minimale et je lance les tests.` },
    { t: "delta*", text: "Bien reçu, Monsieur. Je regarde l'état actuel du code avant de toucher quoi que ce soit." },
    { t: "tool", name: "Read", input: JSON.stringify({ file_path: "remote/app/js/chat.js", limit: 80 }) },
    { t: "tool_result", text: "1  import { api } from \"./api.js\";\n2  export function stop(run) {\n3    return api.cancel(run);\n4  }\n…" },
    { t: "tool", name: "Edit", input: JSON.stringify({ file_path: "remote/app/js/chat.js",
      old_string: "export function stop(run) {\n  return api.cancel(run);\n}", new_string: "export async function stop(run) {\n  haptic(12);\n  const r = await api.cancel(run);\n  toast(r.ok ? \"Tour arrêté\" : \"Déjà terminé\");\n  return r;\n}" }) },
    { t: "perm", tool: "Edit", input: JSON.stringify({ file_path: "remote/app/js/chat.js" }), always: "modifier les fichiers de appli-atelier" },
    { t: "tool_result", text: "Fichier modifié : remote/app/js/chat.js (+5 −2)" },
    { t: "tool", name: "Bash", input: JSON.stringify({ command: "npm test -- chat", description: "Tests du module chat" }) },
    { t: "tool_result", text: "PASS  tests/chat.test.js\n  ✓ stop() annule le tour (12 ms)\n  ✓ toast après arrêt (4 ms)\n\nTests: 2 passed, 2 total" },
    { t: "delta*", text: "C'est fait. **L'arrêt du tour** confirme maintenant l'action :\n\n1. vibration courte ;\n2. appel `POST /api/runs/:id/cancel` ;\n3. message « Tour arrêté ».\n\n```diff\n- export function stop(run) {\n-   return api.cancel(run);\n+ export async function stop(run) {\n+   haptic(12);\n+   const r = await api.cancel(run);\n```\n\nLes deux tests passent. Voulez-vous que je fasse la même chose pour l'écran des routines ?" },
    { t: "done", cost: model === "opus" ? 0.214 : model === "haiku" ? 0.006 : 0.041 },
  ];
}

export const Mock = {
  name: "demo",
  async me_() { return { login: "monsieur@tailnet", authed: true, pc: "TOUR-MONSIEUR", pin_set: true, vapid: null, demo: true }; },
  async login(pin) { await wait(450); if (String(pin).length < 6) throw Object.assign(new Error("PIN incorrect"), { status: 401 }); return { ok: true }; },
  async logout() { return { ok: true }; },
  async pcs() { await wait(120); return [{ name: "TOUR-MONSIEUR", self: true }, { name: "PORTABLE-X1", self: false }, { name: "SERVEUR-NAS", self: false }]; },
  async pcStatus() { return { "TOUR-MONSIEUR": { online: true, latency: 38, cpu: 22, runs: Object.values(RUNS).filter((r) => !r.done).length + 1 },
    "PORTABLE-X1": { online: true, latency: 71, cpu: 9, runs: 0 }, "SERVEUR-NAS": { online: false, seen: ago(60 * 5.5) } }; },
  async projects() { await wait(260); return PROJECTS.map((p) => ({ ...p, read_only: !!p.read_only })); },
  async sessions({ project, q } = {}) {
    await wait(300);
    let ss = SESSIONS.filter((s) => !project || s.project === project);
    if (q) { const n = q.toLowerCase(); ss = ss.filter((s) => (s.title + " " + s.last).toLowerCase().includes(n)); }
    return ss.map(sessionRow);
  },
  async session(id) {
    await wait(220);
    const s = SESSIONS.find((x) => x.id === id);
    if (!s) throw Object.assign(new Error("session introuvable"), { status: 404 });
    const items = (HISTORY[id] || defaultHistory(s)).map((it, i) => ({ ...it, ts: ago(s.upd + 12 - i) }));
    return { session: sessionRow(s), items };
  },
  async agents() { return { agents: AGENTS, models: MODELS }; },
  async permissions() { return PENDING.map(({ id, run, tool, input }) => ({ id, run, tool, input })); },
  async runs() { return [...(RUNS["r-demo-bg"]?.done ? [] : [{ id: "r-demo-bg", session_id: "s-jeu-boss", done: false, cwd: proj("jeu-des-iles").cwd, title: "Équilibrer les boss des mondes 3 et 4", since: ago(3) }]),
    ...Object.values(RUNS).filter((r) => !r.done && r.id !== "r-demo-bg").map((r) => ({ id: r.id, session_id: r.sid, done: false, cwd: r.cwd }))]; },
  async route(text) {
    const t = (text || "").toLowerCase();
    if (/archi|refactor|migr|sécurité|audit|difficile|complexe/.test(t)) return { class: "complexe", model: "opus", effort: "high" };
    if (t.length < 50 || /résume|liste|traduis|corrige la faute|renomme/.test(t)) return { class: "simple", model: "haiku", effort: "low" };
    return { class: "code", model: "sonnet", effort: "medium" };
  },
  async chat(b) {
    await wait(380);
    let model = b.model || "auto", effort = b.effort || null;
    if (model === "auto") { const r = await Mock.route(b.message); model = r.model; effort = effort || r.effort; }
    const id = uid(); const sid = b.session_id || "s-new-" + id;
    RUNS[id] = { id, sid, cwd: b.cwd, events: [], done: false, model, effort, agent: b.agent, msg: b.message, listeners: new Set(), cancelled: false };
    play(RUNS[id]);
    return { run: id, model, effort };
  },
  async cancel(id) { const r = RUNS[id]; if (!r || r.done) return { ok: false }; r.cancelled = true; return { ok: true }; },
  async decide(pid, decision) { const p = PENDING.find((x) => x.id === pid); if (!p) return { ok: false }; p.decision = decision; PENDING = PENDING.filter((x) => x !== p); p.resolve(decision); return { ok: true }; },
  stream(id, onEvent, { from = 0 } = {}) {
    if (!RUNS[id] && id === "r-demo-bg") { RUNS[id] = { id, sid: "s-jeu-boss", cwd: proj("jeu-des-iles").cwd, events: [], done: false, model: "sonnet", effort: "medium",
      msg: "Équilibre le boss du monde 4", listeners: new Set(), cancelled: false }; play(RUNS[id]); }
    const r = RUNS[id]; if (!r) { setTimeout(() => onEvent({ t: "error", text: "run inconnu" })); return () => {}; }
    r.events.slice(from).forEach((e) => setTimeout(() => onEvent(e)));
    r.listeners.add(onEvent); return () => r.listeners.delete(onEvent);
  },
  async pushSubscribe() { return { ok: true }; }, async pushUnsubscribe() { return { ok: true }; }, async pushTest() { return { sent: 1 }; },

  async usage() {
    await wait(200);
    const days = [0.42, 1.18, 0.77, 2.05, 0.31, 1.46, 0.94];
    return { preview: true, currency: "$", today: 0.94, month: 23.61, budget: 60, days, labels: ["mer.", "jeu.", "ven.", "sam.", "dim.", "lun.", "mar."],
      byModel: [{ id: "haiku", cost: 1.92, turns: 212 }, { id: "sonnet", cost: 14.37, turns: 168 }, { id: "opus", cost: 7.32, turns: 19 }],
      turns: 399, tokens: "8,4 M", reset: "1er janvier" };
  },
  async tasks() { await wait(180); return TASKS.map((t) => ({ ...t })); },
  async toggleTask(id) { TASKS = TASKS.map((t) => t.id === id ? { ...t, status: t.status === "done" ? "todo" : "done" } : t); return { ok: true }; },
  async routines() { await wait(180); return ROUTINES.map((r) => ({ ...r })); },
  async tasksBoard() { await wait(160); return { tasks: TASKS.map((t) => ({ ...t, status: t.status || "todo" })), agents: AGENTS.map((a) => ({ slug: a.slug, name: a.name })) }; },
  async taskOp(b) {
    await wait(120);
    const due = (d) => (d ? new Date(d + "T12:00").toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) : null);
    if (b.action === "add") { const t = { id: "t" + Date.now().toString(36), title: b.title, project: b.tag || "ClaudyBot", tag: b.tag, status: b.status || "todo", agent: b.agent || null, desc: b.desc || "", due: due(b.due), due_date: b.due || null, notes: [] }; TASKS.unshift(t); return { ok: true, task: { ...t } }; }
    const t = TASKS.find((x) => x.id === b.id); if (!t && b.action !== "restore") throw new Error("tâche introuvable");
    if (b.action === "update") { Object.assign(t, { ...b, action: undefined, project: b.tag ?? t.project, due: "due" in b ? due(b.due) : t.due, due_date: "due" in b ? b.due || null : t.due_date }); return { ok: true, task: { ...t } }; }
    if (b.action === "toggle") { t.status = t.status === "done" ? "todo" : "done"; return { ok: true, task: { ...t } }; }
    if (b.action === "note") { (t.notes ||= []).push(new Date().toISOString() + " " + b.text); return { ok: true, task: { ...t } }; }
    if (b.action === "delete") { TASKS = TASKS.filter((x) => x !== t); return { ok: true, deleted: t.id, task: { ...t } }; }
    if (b.action === "restore") { TASKS.push(b.task); return { ok: true, task: b.task }; }
    return { ok: false };
  },
  async routinePreview(s) {
    const m = String(s || "").trim().match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/), ev = String(s || "").match(/^@every (\d+)([mh])$/);
    if (!m && !ev) return { ok: false, error: "horaire invalide (ex. 0 8 * * *, 30 9 * * 1-5, @every 30m)" };
    if (ev && ev[2] === "m" && +ev[1] < 5) return { ok: false, error: "trop fréquent : une routine tourne au plus toutes les 5 min" };
    const days = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"], next = [];
    if (ev) { for (let i = 1; i <= 5; i++) next.push(new Date(Date.now() + i * +ev[1] * (ev[2] === "m" ? 6e4 : 36e5)).toISOString()); return { ok: true, schedule: s, when: `Toutes les ${ev[1]} ${ev[2] === "m" ? "min" : "h"}`, next }; }
    const hm = `${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")}`; let d = new Date(); d.setSeconds(0, 0);
    for (let i = 0; next.length < 5 && i < 60 * 24 * 15; i++) { d = new Date(d.getTime() + 6e4); const ok = d.getHours() === +m[2] && d.getMinutes() === +m[1] && (m[3] === "*" || (m[3] === "1-5" ? d.getDay() >= 1 && d.getDay() <= 5 : d.getDay() === +m[3])); if (ok) next.push(d.toISOString()); }
    return { ok: true, schedule: s, when: m[3] === "*" ? `Chaque jour · ${hm}` : m[3] === "1-5" ? `En semaine · ${hm}` : `${days[+m[3]]} · ${hm}`, next };
  },
  async routine(id) {
    await wait(150); const r = ROUTINES.find((x) => x.id === id); if (!r) throw new Error("routine inconnue");
    const pv = await Mock.routinePreview(r.schedule || "0 8 * * *");
    return { routine: { id: r.id, name: r.title, prompt: r.prompt || r.desc, schedule: r.schedule || "0 8 * * *", enabled: r.on, model: r.model, agent: r.agent || null, machine: "any", by: r.by || "remote" },
      when: r.when, next: r.on ? pv.next : [], by_agent: !!r.by_agent, by_label: r.by_agent ? "agent " + (r.agent || "") : "vous, depuis l'app",
      history: [{ ts: ago(60 * 24 * 3), action: "routine-save", by: r.by_agent ? "agent " + r.agent : "vous, depuis l'app" }],
      runs: r.last ? [{ ts: r.last.at, ok: r.last.ok, note: r.last.note || null }] : [], can_revert: !!r.prev };
  },
  async routineSave(b) {
    await wait(200); const pv = await Mock.routinePreview(b.schedule); if (b.schedule && !pv.ok) throw new Error(pv.error);
    let r = ROUTINES.find((x) => x.id === b.id);
    if (!r) { r = { id: "r" + Date.now().toString(36), last: null }; ROUTINES.unshift(r); } else r.prev = { ...r, prev: undefined };
    Object.assign(r, { title: b.name ?? r.title, desc: (b.prompt ?? r.prompt ?? r.desc ?? "").split("\n")[0], prompt: b.prompt ?? r.prompt, schedule: b.schedule ?? r.schedule, when: pv.ok ? pv.when : r.when,
      on: b.enabled ?? r.on ?? true, model: b.model ?? r.model ?? "haiku", agent: b.agent ?? r.agent, by: "remote", by_agent: false });
    return { ok: true, id: r.id, ...(await Mock.routine(r.id)) };
  },
  async routineAct(id, act) {
    await wait(150); const i = ROUTINES.findIndex((x) => x.id === id);
    if (act === "delete") { Mock._gone = ROUTINES[i]; ROUTINES.splice(i, 1); return { ok: true, deleted: id }; }
    if (act === "restore" && Mock._gone) { ROUTINES.push(Mock._gone); Mock._gone = null; return { ok: true, id }; }
    if (act === "revert" && ROUTINES[i]?.prev) { ROUTINES[i] = ROUTINES[i].prev; return { ok: true, ...(await Mock.routine(id)) }; }
    throw new Error("rien à annuler");
  },
  async toggleRoutine(id, on) { ROUTINES = ROUTINES.map((r) => r.id === id ? { ...r, on } : r); return { ok: true }; },
  async runRoutine(id) { await wait(500); ROUTINES = ROUTINES.map((r) => r.id === id ? { ...r, last: { ok: true, at: new Date().toISOString() } } : r); return { ok: true }; },
  async memory() { await wait(160); return MEMORY.map((m) => ({ ...m })); },
  async saveMemory(m) { if (m.id) MEMORY = MEMORY.map((x) => x.id === m.id ? { ...x, ...m, updated: new Date().toISOString() } : x);
    else MEMORY = [{ ...m, id: uid(), updated: new Date().toISOString() }, ...MEMORY]; return { ok: true }; },
  async deleteMemory(id) { MEMORY = MEMORY.filter((x) => x.id !== id); return { ok: true }; },
  async inbox() { return INBOX.map((n) => ({ ...n })); },
};

async function play(r) {
  let i = 0;
  const emit = (ev) => { ev.i = i++; r.events.push(ev); r.listeners.forEach((fn) => fn(ev)); };
  await wait(250);
  emit({ t: "start", run: r.id, model: r.model, effort: r.effort, agent: r.agent || null });
  emit({ t: "init", session_id: r.sid, model: `claude-${r.model}` });
  const t0 = now();
  for (const step of script(r.msg, r.model)) {
    if (r.cancelled) break;
    if (step.t === "delta*") {
      const words = step.text.match(/\S+\s*/g) || [];
      for (let k = 0; k < words.length && !r.cancelled; k += 2) { emit({ t: "delta", text: words.slice(k, k + 2).join("") }); await wait(45 + Math.random() * 40); }
      emit({ t: "text", text: step.text }); await wait(300); continue;
    }
    if (step.t === "perm") {
      const pid = uid(); let resolve; const p = new Promise((res) => (resolve = res));
      PENDING.push({ id: pid, run: r.id, tool: step.tool, input: step.input, resolve });
      emit({ t: "perm", id: pid, tool: step.tool, input: step.input, always: step.always });
      let iv; const dec = await Promise.race([p, new Promise((res) => { iv = setInterval(() => { if (r.cancelled) res("deny"); }, 200); })]);
      clearInterval(iv);
      PENDING = PENDING.filter((x) => x.id !== pid);
      emit({ t: "perm_done", id: pid, decision: dec });
      if (dec !== "allow" && dec !== "always") { emit({ t: "tool_result", text: "Refusé par Monsieur depuis le téléphone." }); await wait(300);
        emit({ t: "text", text: "Entendu, je n'applique pas la modification. Je reste à disposition." }); break; }
      await wait(500); continue;
    }
    if (step.t === "done") break;
    emit(step); await wait(step.t === "thinking" ? 900 : step.t === "tool" ? 700 : 450);
  }
  const cost = r.model === "opus" ? 0.214 : r.model === "haiku" ? 0.006 : 0.041;
  emit({ t: "done", result: r.cancelled ? null : "ok", is_error: r.cancelled, cancelled: r.cancelled, cost, secs: Math.round((now() - t0) / 1000),
    session_id: r.sid, ...(r.cancelled ? { error: "Tour arrêté" } : {}) });
  r.done = true;
}
