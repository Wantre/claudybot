// Chat en streaming : historique, deltas, réflexion, appels d'outils repliables, diffs, cartes de permission, arrêt.
import { t as tr } from "../i18n.js";
import { locale } from "../i18n.js";
import { api, cfg } from "../api.js";
import { guestSheet } from "../guest.js";
import { convMenu } from "../convmenu.js";
import { loadFlags, setFlags, flagsOf } from "../convflags.js";
import { openArtefactBy } from "../artifacts.js";
import { state, set } from "../state.js";
import { $, $$, el, esc, when, money, toast, haptic, skeleton, settings, confirmSheet } from "../ui.js";
import { icon, TOOL_ICON } from "../icons.js";
import { askCard, resolveAsk } from "../asks.js";
import { mascotSVG } from "../mascot.js";
import { md, diffHTML, highlight } from "../md.js";
import { MODEL_META, effortName } from "./common.js";
import { createComposer } from "./composer.js";
import { createNotes } from "../notes.js";
import { openContextSheet } from "./contexte.js";
import { cb, fmtTok } from "../claudy/api.js";
import { agentDeck, AGENT_TOOLS, idleText } from "../agentcards.js";
import { item, thumbHTML, openViewer, download, kindOf, annotate, setDrawHandler } from "../media.js";
import { sessImgURL } from "../api.js";
import { saved as savedPrefs, remember as rememberPrefs } from "../convprefs.js";
import { diffSheet, statHTML } from "../diffview.js";
import { agentAvatar } from "../avatar.js";
import { groupSheet, suggestCard, stackAvatars } from "../team.js";
import { ensureConnectors, connectorTool, appIcon } from "../connectors.js";
import { newCid, queueSend, unqueue } from "../outbox.js";
import { queueRow, isOpen } from "../later.js";
import { missionBar, startSheet, openStarted } from "../mission.js";
import { ensurePc, switchPc } from "../pcroute.js";
import { setupQuotes, splitQuotes, quoteCards, findQuoted } from "../quote.js";
import { createSpeaker } from "../speech.js";
import { sheet } from "../ui.js";
import { smartImg, shotStrip } from "../shots.js";
import { todoPanel, PLAN_TOOLS } from "../todo.js";

// Médias cités dans un message ou un outil (captures, images lues/écrites, PDF…) : vignettes cliquables.
// Le serveur refuse tout chemin hors des projets / racines autorisées : la vignette disparaît alors d'elle-même.
const MEDIA_RE = /(?<![\w:/\\.])(?:[A-Za-z]:[\\/]|\/)(?:[^\s"'<>|*?`()\[\]]+[\\/])*[^\s"'<>|*?`()\[\]\\/]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg|pdf|mp4|webm|mov|mp3|wav|ogg|m4a|zip|7z|docx?|xlsx?|pptx?|csv|apk|exe|msi|html?|txt|md|json)\b/gi;
/** Pièces jointes d'un message (IA ou Monsieur) : une image = grand aperçu ; plusieurs = pile façon carrousel (« N images »,
 * visionneuse qui défile) ; autres fichiers = carte avec Ouvrir et Télécharger. */
export function attachBlock(its, { guess = false } = {}) {
  if (!its.length) return null;
  const imgs = its.filter((x) => x.kind === "image"), files = its.filter((x) => x.kind !== "image");
  const box = el(`<div class="att-block"></div>`);
  const view = (it) => { const live = imgs.filter((x) => !x.dead || x === it); openViewer(live, Math.max(0, live.indexOf(it))); };
  const gone = () => { if (box.querySelector(".tpic, .att-file")) return; const p = box.parentElement; box.remove(); if (p?.classList.contains("shared") && !p.children.length) p.remove(); };   // plus aucun fichier derrière
  if (imgs.length === 1) box.append(smartImg(imgs[0], { cls: "att-one", guess, onOpen: () => view(imgs[0]), onGone: gone }));
  else if (imgs.length > 1) {   // plusieurs images : rangée de vignettes, comme l'app Claude (6 au plus, puis « +N »)
    const g = el(`<div class="att-grid" role="list" aria-label="${imgs.length} images"></div>`);
    imgs.slice(0, 6).forEach((x, k) => {
      const s = smartImg(x, { cls: "att-th", label: `Voir l'image ${k + 1} sur ${imgs.length}`, guess, onOpen: () => view(x), onGone: gone });
      if (k === 5 && imgs.length > 6) $("button", s).append(el(`<span class="att-more">+${imgs.length - 6}</span>`));
      g.append(s);
    });
    box.append(g);
  }
  files.forEach((f, k) => box.append(el(`<div class="att-file"><span class="att-ic">${icon(f.kind === "pdf" ? "file" : f.kind === "video" ? "play" : f.kind === "audio" ? "mic" : "file")}</span>
      <span class="att-main"><b>${esc(f.name)}</b><small>${esc((f.name.split(".").pop() || "").toUpperCase())}${f.size ? " · " + esc(String(f.size)) : ""}</small></span>
      <button type="button" class="icon-btn" data-f="${k}" aria-label="Ouvrir ${esc(f.name)}">${icon("eye")}</button>
      <button type="button" class="icon-btn" data-dl="${k}" aria-label="Télécharger ${esc(f.name)}">${icon("download")}</button></div>`)));
  box.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => openViewer(files, +b.dataset.f)));
  box.querySelectorAll("[data-dl]").forEach((b) => (b.onclick = () => download(files[+b.dataset.dl])));
  return box;
}
let curSid = null;
// ce que le serveur ajoute pour Claude (chemins des pièces jointes) : les aperçus suffisent à l'écran
const NOTE_FILE = /^- (.+)$/gm;
/** Pièces jointes citées dans le message (chemins que le serveur ajoute pour Claude) : tous les types de fichiers, pas seulement les images. */
function noteFiles(text) {
  const note = (String(text || "").match(ATT_NOTE) || [])[0]; if (!note) return [];
  return [...note.matchAll(NOTE_FILE)].map((m) => {
    const p = m[1].trim(), up = /[\\/]remote-uploads[\\/]([0-9a-f]{16})[\\/]([^\\/]+)$/.exec(p);
    return up ? item({ upload: up[1], name: up[2] }) : item({ path: p, sid: curSid });
  });
}
const ATT_NOTE = /(\n\n)?Pièces jointes envoyées depuis le téléphone \(lis-les avec l'outil Read\) :\n(- [^\n]*(\n|$))+/;
const shown = (text) => String(text || "").replace(ATT_NOTE, "").trim();
/** @Nom d'un agent connu -> pastille (dans le HTML déjà échappé du message). */
export function mentionChips(html) {
  const ags = (state.agents || []).filter((a) => a.name).sort((a, b) => b.name.length - a.name.length);
  for (const a of ags) {
    const rx = new RegExp("(^|[\\s>(])@(" + esc(a.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")(?![\\p{L}\\p{N}_-])", "gu");
    html = html.replace(rx, (m0, pre, n) => `${pre}<span class="mention" title="Agent mentionné">@${n}</span>`);
  }
  return html;
}   // conversation affichée : les fichiers que Claude y a envoyés (SendUserFile) sont servis même hors des projets
// Fichiers jamais proposés (mêmes noms que le serveur refuse de servir) et programmes cités au passage dans une commande.
const SECRET_RE = /(^|[\\/])(\.env(\.[^\\/]*)?|id_[a-z0-9]+|[^\\/]*\.(pem|key|pfx|p12|kdbx|sqlite|db)|\.credentials\.json|credentials[^\\/]*|secrets?\.[^\\/]*|[^\\/]*token[^\\/]*\.json)$/i;
const VIEWABLE = /\.(png|jpe?g|gif|webp|avif|bmp|svg|pdf|mp4|webm|mov|mp3|wav|ogg|m4a)$/i;
function mediaRow(text, extra = [], only = null) {
  const found = [...new Set([...(String(text || "").replace(/\\\\/g, "\\").match(MEDIA_RE) || []), ...extra])]
    .filter((p) => !/^\/\//.test(p) && !SECRET_RE.test(p) && (extra.includes(p) || (only ? only.test(p) : !/\.(exe|msi)$/i.test(p)))).slice(0, 24);
  return found.length ? attachBlock(found.map((p) => item({ path: p, sid: curSid })), { guess: true }) : null;
}

// ---------- affichage minimaliste (comme l'app Claude) : réflexion et outils regroupés sur une ligne repliable
export const minimal = () => settings.minimal !== false;
const TKIND = (n) => /^(Bash|PowerShell|BashOutput|KillShell)$|pc_exec/.test(n || "") ? "cmd" : /^(Read|NotebookRead)$/.test(n) ? "read" : n === "Write" ? "new"
  : /Edit$/.test(n || "") ? "edit" : /^(Grep|Glob|LS)$/.test(n) ? "find" : /^Web/.test(n || "") ? "web" : /^(Task|Agent)$/.test(n) ? "agent" : n === "TodoWrite" ? "todo" : "other";
const GLAB = { cmd: ["exécuté 1 commande", "exécuté {n} commandes"], read: ["lu 1 fichier", "lu {n} fichiers"], new: ["créé 1 fichier", "créé {n} fichiers"],
  edit: ["modifié 1 fichier", "modifié {n} fichiers"], find: ["1 recherche", "{n} recherches"], web: ["1 recherche web", "{n} recherches web"],
  agent: ["1 agent lancé", "{n} agents lancés"], todo: ["liste de tâches mise à jour", "liste de tâches mise à jour"], other: ["1 action", "{n} actions"] };
const lines = (s) => { const t = String(s || "").replace(/\n$/, ""); return t ? t.split("\n").length : 0; };
export function groupLabel(g) {
  const c = g._c || {}, parts = [];
  if (c.think) parts.push("réflexion");
  for (const k of ["cmd", "new", "edit", "read", "find", "web", "agent", "todo", "other"]) if (c[k]) parts.push(GLAB[k][c[k] > 1 ? 1 : 0].replace("{n}", c[k]));
  const s = parts.map((x) => tr(x)).join(", "); return s ? s[0].toUpperCase() + s.slice(1) : "Travail";
}

const parse = (s) => { if (s && typeof s === "object") return s; try { return JSON.parse(s); } catch { return null; } };
function toolSummary(name, input) {
  const i = parse(input) || {};
  const short = (p) => String(p || "").split(/[\\/]/).slice(-2).join("/");
  switch (name) {
    case "Bash": return i.description || i.command || "";
    case "Read": case "Write": case "Edit": case "MultiEdit": case "NotebookEdit": return short(i.file_path || i.notebook_path);
    case "Grep": return `« ${i.pattern || ""} »${i.path ? " dans " + short(i.path) : ""}`;
    case "Glob": return i.pattern || "";
    case "WebFetch": return (i.url || "").replace(/^https?:\/\//, "");
    case "WebSearch": return i.query || "";
    case "Task": return i.description || "";
    case "TodoWrite": return `${(i.todos || []).length} tâches`;
    case "Task": case "Agent": return i.description || i.subagent_type || "";
    case "mcp__cbremote__browser_open": return (i.url || "").replace(/^https?:\/\//, "");
    case "mcp__cbremote__browser_click": return i.element || i.ref || `point ${i.x ?? ""}, ${i.y ?? ""}`;
    case "mcp__cbremote__browser_type": return `${i.element || i.ref || ""} · ${(i.text || "").slice(0, 60)}`;
    case "mcp__cbremote__browser_look": case "mcp__cbremote__browser_scroll": case "mcp__cbremote__browser_back": case "mcp__cbremote__browser_close": return i.page || "";
    case "mcp__cbremote__pc_exec": return `${i.pc || "ce PC"} · ${i.cmd || ""}`;
    case "mcp__cbremote__pc_switch": return `${i.pc || ""} · ${(i.reason || "").slice(0, 70)}`;
    case "mcp__cbremote__page_publish": case "mcp__cbremote__notes": return i.title || i.q || i.path || "";
    case "mcp__cbremote__artifact_publish": return i.title || "";
    case "mcp__cbremote__agent_ask": return `${i.agent || ""} · ${(i.message || "").slice(0, 60)}`;
    default: return typeof input === "string" ? input.slice(0, 80) : "";
  }
}
const VERB = { Bash: "Commande", Read: "Lecture", Write: "Écriture", Edit: "Modification", MultiEdit: "Modifications", Grep: "Recherche", Glob: "Fichiers",
  WebFetch: "Page web", WebSearch: "Recherche web", Task: "Sous-agent", Agent: "Sous-agent", Workflow: "Workflow", TodoWrite: "Tâches", NotebookEdit: "Notebook",
  mcp__cbremote__agent_ask: "Message à un agent", mcp__cbremote__agents_list: "Agents", mcp__cbremote__agent_create: "Nouvel agent", mcp__cbremote__agent_history: "Historique d'agent",
  mcp__cbremote__ask_user: "Question à Monsieur", mcp__cbremote__secret_request: "Coffre", mcp__cbremote__routine_save: "Routine", mcp__cbremote__routine_list: "Routines",
  mcp__cbremote__pc_list: "PC reliés", mcp__cbremote__pc_exec: "Commande sur un PC", mcp__cbremote__pc_launch: "Ouvrir sur un PC", mcp__cbremote__pc_read: "Lecture sur un PC",
  mcp__cbremote__pc_write: "Écriture sur un PC", mcp__cbremote__pc_project: "Projet sur un PC", mcp__cbremote__pc_claude: "Claude sur un PC", mcp__cbremote__pc_switch: "Changement de PC",
  mcp__cbremote__browser_open: "Navigateur", mcp__cbremote__browser_look: "Regarde la page", mcp__cbremote__browser_click: "Clic dans le navigateur",
  mcp__cbremote__browser_type: "Saisie dans le navigateur", mcp__cbremote__browser_scroll: "Défile la page", mcp__cbremote__browser_back: "Page précédente", mcp__cbremote__browser_close: "Ferme le navigateur",
  mcp__cbremote__page_publish: "Page publique", mcp__cbremote__notes: "Notes", mcp__cbremote__artifact_publish: "Artefact", mcp__cbremote__web_page: "Lecture d'une page", mcp__cbremote__trajet: "Itinéraire",
  mcp__cbremote__geo_search: "Recherche d'un lieu", mcp__cbremote__geo_route: "Itinéraire", mcp__cbremote__routine_suggest: "Propose une routine" };
// Ce que Claude est en train de faire, au présent (barre de travail en direct)
const DOING = { Bash: "Exécute une commande", Read: "Lit", Write: "Écrit", Edit: "Modifie", MultiEdit: "Modifie", Grep: "Cherche", Glob: "Parcourt les fichiers",
  WebFetch: "Lit une page web", WebSearch: "Cherche sur le web", Task: "Délègue à un sous-agent", Agent: "Délègue à un sous-agent", Workflow: "Orchestre un workflow",
  TodoWrite: "Planifie", NotebookEdit: "Modifie un notebook", ToolSearch: "Charge des outils", WaitForMcpServers: "Branche les connecteurs" };
Object.assign(VERB, { ToolSearch: "Chargement d'outils", WaitForMcpServers: "Connecteurs" });
const PLUMBING = new Set(["ToolSearch", "WaitForMcpServers", ...PLAN_TOOLS]);   // mécanique interne : pas montrée en mode minimaliste
const EDITS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
function toolBody(name, input) {
  const i = parse(input);
  if (!i) return `<pre class="tool-in" tabindex="0"><code>${esc(input || "")}</code></pre>`;
  if ((name === "Edit") && i.old_string != null) return diffHTML(i.old_string, i.new_string, i.file_path);
  if (name === "MultiEdit" && Array.isArray(i.edits)) return i.edits.map((e) => diffHTML(e.old_string, e.new_string, i.file_path)).join("");
  if (name === "Write" && i.content != null) return diffHTML("", i.content, i.file_path);
  if (name === "Bash") return `<pre class="tool-in term" tabindex="0"><code><span class="prompt" aria-hidden="true">$ </span>${highlight(i.command || "", "bash")}</code></pre>`;
  if (name === "ExitPlanMode" && i.plan) return `<div class="md">${md(i.plan)}</div>`;   // le plan à approuver, lisible
  if (name === "TodoWrite" && Array.isArray(i.todos)) return `<ul class="tool-todos">${i.todos.map((t) => `<li class="${t.status}"><span class="task-box ${t.status === "completed" ? "on" : ""}" aria-hidden="true"></span>${esc(t.content)}</li>`).join("")}</ul>`;
  return `<pre class="tool-in" tabindex="0"><code>${highlight(JSON.stringify(i, null, 2), "json")}</code></pre>`;
}

export async function render(root, { params, query, setBar }) {
  const isNew = params[0] === "new";
  let sid = isNew ? null : params[0]; curSid = sid;
  if (sid) { try { localStorage.setItem("cb.last.chat", sid); } catch { /* quota */ } }   // le copilote reprend ici
  let notes = null, activeCall = null;   // mode Notes (2.26)
  let session = null, run = null, closeStream = null, live = null, turn = null, t0 = 0, readOnly = false, cwd = query.get("cwd") || null;
  root.classList.add("chat-screen");
  root.innerHTML = `<div class="chat-scroll" id="cs"><div class="thread" id="thread" role="log" aria-label="Conversation" aria-live="polite">${isNew ? "" : skeleton(3, "msg")}</div></div>
    <button type="button" class="jump" id="jump" hidden aria-label="Aller en bas">${icon("down")}</button>`;
  const cs = $("#cs", root), thread = $("#thread", root), jump = $("#jump", root);
  if (sid) await ensurePc(sid);   // 2.30 : une conversation (agent, tour en cours, notification) qui vit sur un autre PC : on y passe avant de la lire
  // En-tête compact (comme Grok Bot) : avatar + nom seul ; appui sur le nom = profil et réglages de l'agent ; « … » = le reste
  let agentInfo = null, groupInfo = null, barState = "";
  const pcName = () => cfg.pc || state.me?.pc || "";
  let usedModel = "", barArgs = ["", ""];
  const setModel = (id) => { const m = String(id || "").replace(/\[[^\]]*\]$/, ""); if (!m || m === "auto" || m === usedModel) return; usedModel = m; paintModel(); };
  function paintModel() {
    const name = usedModel ? MODEL_META[usedModel]?.name || usedModel : "";
    const who = document.querySelector("#title .bar-agent");
    if (who) { let x = who.querySelector(".bar-model"); if (!x && name) { x = el(`<small class="bar-model"></small>`); who.append(x); } if (x) x.textContent = name; return; }
    const eb = document.getElementById("eyebrow"); if (!eb) return;
    eb.textContent = [barArgs[1], name].filter(Boolean).join(" · "); eb.hidden = !eb.textContent;
  }
  const bar = (title, eyebrow) => {
    barArgs = [title, agentInfo || groupInfo ? "" : eyebrow];
    const a = agentInfo;
    const g = groupInfo;
    const titleHTML = g ? `<button type="button" class="bar-agent bar-group" id="bar-grp" aria-label="Membres du groupe ${esc(g.name)}">${stackAvatars(g.members, 24)}<span>${esc(g.name)}</span></button>` : a ? `<a class="bar-agent" href="#/agent/${encodeURIComponent(a.slug)}" aria-label="Profil et réglages de ${esc(a.name)}">${agentAvatar(a.avatar || {}, 30)}<span>${esc(a.name)}</span></a>` : "";
    setBar({ title, titleHTML, eyebrow: a || g ? "" : eyebrow, back: true, actions: false, tabbar: false,
      chip: `<button type="button" class="cb-ctx-chip cb-use-chip" id="cb-ctx" aria-label="Utilisation du forfait"><i><b></b></i><span>Forfait</span></button><button type="button" class="icon-btn bar-more" id="cb-more" aria-label="Plus d'options (PC ${esc(pcName())})"><span class="pc-dot" aria-hidden="true"></span>${icon("dots")}</button>` });
    const gb = document.getElementById("bar-grp"); if (gb) gb.onclick = () => groupSheet({ group: groupInfo, onDone: (x) => { if (!x) { location.hash = "#/agents"; return; } groupInfo = x; composer.setGroup(x); bar(x.name, ""); } });
    setAvState(barState); paintModel();
    const c = document.getElementById("cb-ctx"); if (c) c.onclick = openCtx;
    const m = document.getElementById("cb-more"); if (m) m.onclick = moreMenu;
    ctxRefresh(); };
  // avatar de l'en-tête : l'agent réfléchit, travaille, attend ou a échoué
  function setAvState(st) {
    barState = st; const x = document.querySelector(".bar-agent:not(.bar-group) .agav"); if (!x) return;
    if (st) { x.dataset.st = st; if (!x.querySelector(".agav-st")) x.insertAdjacentHTML("beforeend", `<span class="agav-st" aria-hidden="true"></span>`); }
    else { delete x.dataset.st; x.querySelector(".agav-st")?.remove(); }
  }
  const openCtx = () => openContextSheet({ session: sid, model: foot.model, usage: usageL, onChange: (r) => (r.compact ? compactNow() : ctxRefresh()) });
  let forkNext = false, convStyle = "";
  function moreMenu() {
    const a = agentInfo;
    convMenu({
      sid, session, agent: a, cwd, usage: document.querySelector("#cb-ctx span")?.textContent || "",
      mission: () => startSheet({ cwd, session: sid || undefined, goal: composer.getText().trim(), onStarted: openStarted }),
      rename: renameConv, find: findInThread, forfait: openCtx, guest: () => guestSheet(sid), restyle: (v) => (convStyle = v),
      lastText: $$(".msg.user .bubble", thread).pop()?.textContent || "",
      fork: () => { forkNext = true; toast("Écrivez la suite : elle partira dans une copie, l'originale reste telle quelle.", { ms: 6000 }); composer.focus(); },
      shareAgent: async () => {
        const d = await cb.studioExport(a.slug); const blob = new Blob([JSON.stringify(d, null, 2)], { type: "application/json" }); const f = new File([blob], `${a.slug}.agent.json`, { type: "application/json" });
        if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: a.name });
        else { const u = URL.createObjectURL(blob); const l = document.createElement("a"); l.href = u; l.download = f.name; l.click(); setTimeout(() => URL.revokeObjectURL(u), 4000); }
      },
    });
  }
  function renameConv() {
    const b = el(`<form class="form"><label class="fld"><span>Nom de la conversation</span><input maxlength="80" required></label><button class="btn primary block" type="submit">${icon("check")}Renommer</button></form>`);
    b.querySelector("input").value = session?.title || "";
    const sh = sheet({ title: "Renommer", body: b });
    b.onsubmit = async (e) => { e.preventDefault(); const t = b.querySelector("input").value.trim(); if (!t) return;
      try { await cb.sessionTitle(sid, t); if (session) session.title = t; sh.close(); haptic(8); toast("Conversation renommée."); if (!agentInfo) bar(t, ""); } catch (e2) { toast(e2.message, { kind: "err" }); } };
  }
  function findInThread() {
    const b = el(`<form class="form cb-find"><input type="search" class="input" placeholder="Mot ou phrase" autofocus enterkeyhint="search" aria-label="Rechercher dans la conversation">
      <div class="row-btns"><button type="button" class="btn ghost" data-prev>Précédent</button><button type="submit" class="btn primary">Suivant</button></div><p class="note" aria-live="polite"></p></form>`);
    const sh = sheet({ title: "Rechercher", body: b }); let hits = [], i = -1, last = "";
    const go = (d) => {
      const q = b.querySelector("input").value.trim().toLowerCase(); if (!q) return;
      if (q !== last) { last = q; hits = $$(".msg .bubble, .turn .md, .turn p", thread).filter((x) => x.textContent.toLowerCase().includes(q)); i = -1; }
      $$(".cb-hit", thread).forEach((x) => x.classList.remove("cb-hit"));
      if (!hits.length) { b.querySelector(".note").textContent = "Aucun résultat."; return; }
      i = (i + d + hits.length) % hits.length; const h = hits[i];
      h.classList.add("cb-hit"); h.scrollIntoView({ block: "center", behavior: "smooth" }); stick = false;
      b.querySelector(".note").textContent = `${i + 1} / ${hits.length}`;
    };
    b.onsubmit = (e) => { e.preventDefault(); go(1); };
    b.querySelector("[data-prev]").onclick = () => go(-1);
    void sh;
  }
  // ClaudyBot : jauge du FORFAIT (session 5 h, sinon semaine) ; la fenêtre de contexte exacte et /compact s'ouvrent d'un appui
  let usageL = null;
  const ctxRefresh = async () => {
    const c = document.getElementById("cb-ctx"); if (!c) return;
    try {
      const L = usageL = await api.limits(); const s = L.session || {}, w = L.week || {};
      const five = s.pct != null, p = five ? s.pct : w.pct;
      const at = five && s.end ? ` · réinitialisation à ${new Date(s.end).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}`
        : !five && w.resets_at ? ` · jusqu'au ${new Date(w.resets_at).toLocaleDateString(locale(), { weekday: "short", day: "numeric" })}` : "";
      c.querySelector("span").textContent = p != null ? `${five ? "5 h" : "Sem."} ${Math.round(p)} %` : "Forfait";
      c.querySelector("b").style.width = Math.min(100, p || 0) + "%";
      c.dataset.level = p == null ? "" : p >= 90 ? "hi" : p >= 70 ? "mid" : "lo";
      c.title = p != null ? `Forfait ${five ? "session 5 h" : "semaine"} : ${Math.round(p)} %${at}` : "Forfait : valeur indisponible";
      c.setAttribute("aria-label", `${c.title}. Détails, fenêtre de contexte et /compact`);
    } catch { /* ancien serveur ou hors ligne */ }
  };
  const compactNow = async () => {
    if (!sid) return; userMsg("/compact"); stick = true; turn = null; newTurn(); typingEl = typing(); down(true);
    try { const r = await api.chat({ message: "/compact", session_id: sid }); attach(r.run); } catch (e) { toast(e.message, { kind: "err" }); }
  };
  bar(isNew ? "Nouvelle conversation" : "Conversation", query.get("project") || "");

  // ---------- défilement collant : on suit le texte seulement quand on est en bas ; remonter, même un peu, l'arrête
  let stick = true, lastTop = 0, touching = false;
  const gap = () => cs.scrollHeight - cs.scrollTop - cs.clientHeight;
  const follow = (on) => { stick = on; jump.hidden = on; };
  cs.addEventListener("scroll", () => {
    const top = cs.scrollTop, up = top < lastTop - 1; lastTop = top;
    if (gap() <= 2) follow(true);
    else if (up) follow(false);
    else if (gap() < 40) follow(true);
  }, { passive: true });
  cs.addEventListener("wheel", (e) => { if (e.deltaY < 0 && cs.scrollTop > 0) follow(false); }, { passive: true });
  // La fin du toucher est écoutée sur l'élément touché : s'il est redessiné pendant la réponse, elle n'arrive plus jusqu'au fil.
  cs.addEventListener("touchstart", (e) => {
    touching = true;
    const at = e.target, end = (x) => { if (x.touches.length) return; touching = false; at.removeEventListener("touchend", end); at.removeEventListener("touchcancel", end); };
    at.addEventListener("touchend", end, { passive: true }); at.addEventListener("touchcancel", end, { passive: true });
  }, { passive: true });
  /** force : on revient en bas quoi qu'il arrive (envoi d'un message, ouverture du fil). */
  const down = (force) => { if (force) follow(true); if (force || (stick && !touching)) { cs.scrollTop = cs.scrollHeight; lastTop = cs.scrollTop; } };
  jump.onclick = () => { follow(true); cs.scrollTo({ top: cs.scrollHeight, behavior: "smooth" }); };

  let past = false;   // message relu dans l'historique (et non en direct)
  // ---------- rendu
  const userMsg = (text, ts, files = []) => {
    grp = null;
    const m = el(`<div class="msg user"><div class="bubble"></div><time></time></div>`);
    const said = splitQuotes(shown(text));
    $(".bubble", m).innerHTML = mentionChips(md(said.rest));
    if (said.quotes.length) m.insertBefore(quoteCards(said.quotes, goTo), $(".bubble", m));
    if (ts) m.dataset.ts = ts; else m.dataset.ts = new Date().toISOString();
    // pièces jointes à côté de la bulle (pas dedans) : leur nom reste lisible et rien ne déborde
    const own = files.length ? files.map((f) => (f.url ? { name: f.name, kind: f.kind === "image" ? "image" : kindOf(f.name), url: f.url, dl: f.url, up: f.id } : f.id ? item({ upload: f.id, name: f.name, size: f.size }) : { name: f.name, kind: kindOf(f.name), url: "", dl: "" })) : noteFiles(text);
    for (const x of own) x.old = past;
    const ab = own.length ? attachBlock(own) : null; if (ab) m.insertBefore(ab, $(".bubble", m));
    const mr = mediaRow(shown(text), [], VIEWABLE); if (mr) m.insertBefore(mr, $("time", m));
    if ((mr || ab) && !said.rest.trim()) $(".bubble", m).hidden = true;
    $("time", m).textContent = ts ? when(ts) : "à l'instant"; thread.append(m);
    return m;
  };
  // 2.33 : liste des tâches de Claude au-dessus du champ
  const todo = todoPanel({ sid: () => sid, running: () => !!run, since: (ts) => { const t = Date.parse(ts || 0); return $$(".msg.user", thread).filter((m) => Date.parse(m.dataset.ts) > t + 1000).length; } });
  let grp = null;
  const G = () => {
    const host = T();   // avant de créer le groupe : T() peut ouvrir un nouveau tour (et remettre grp à zéro)
    if (grp && grp.isConnected && grp.parentNode === host) return $(".grp-body", grp);
    grp = el(`<details class="grp" data-state="ok"><summary><span class="grp-st" aria-hidden="true"></span><span class="grp-txt"><b></b><span class="grp-now"></span><span class="grp-diff mono"></span></span>${icon("down", "chev")}</summary><div class="grp-body"></div></details>`);
    grp._c = {}; grp._add = 0; grp._del = 0; host.append(grp); return $(".grp-body", grp);
  };
  const grpPaint = (g = grp) => {
    if (!g) return;
    $(".grp-txt b", g).textContent = groupLabel(g);
    const run = $(".tool[data-state=run]", g); g.dataset.state = run ? "run" : $(".tool[data-state=err]", g) ? "err" : "ok";
    $(".grp-now", g).textContent = run ? $(".tool-arg", run)?.textContent || "" : "";
    $(".grp-diff", g).innerHTML = g._add || g._del ? `<span class="plus">+${g._add}</span>${g._del ? ` <span class="minus">−${g._del}</span>` : ""}` : "";
  };
  const endGrp = () => { if (grp) grpPaint(grp); grp = null; };
  const B = () => (minimal() ? G() : T());
  const newTurn = () => { grp = null; turn = el(`<div class="msg bot"><div class="avatar" aria-hidden="true">${mascotSVG({ size: 26 })}</div><div class="turn"></div></div>`); thread.append(turn); return $(".turn", turn); };
  const T = () => (turn ? $(".turn", turn) : newTurn());
  const addText = (text) => { endGrp(); const d = el(`<div class="md"></div>`); d.innerHTML = md(text); T().append(d); const mr = mediaRow(text); if (mr) T().append(mr); return d; };
  const addThinking = (text, secs) => {
    const d = el(`<details class="think"><summary>${icon("spark")}<span>Réflexion${secs ? ` · ${secs} s` : ""}</span>${icon("down", "chev")}</summary><div class="think-body"></div></details>`);
    $(".think-body", d).textContent = text; B().append(d);
    if (minimal()) { grp._c.think = (grp._c.think || 0) + 1; grpPaint(); }
  };
  // artefact publié (par Claude ou par ClaudyBot) : une carte pour l'ouvrir, hors du groupe replié
  const artCard = (input) => {
    const i = parse(input) || {};
    const title = i.title || String(i.file_path || "").split(/[\\/]/).pop() || "Artefact";
    endGrp();
    const card = el(`<button type="button" class="art-card"><span class="art-card-ic">${icon("layers")}</span><span><b></b><small>Artefact · toucher pour l'ouvrir</small></span>${icon("chev")}</button>`);
    $("b", card).textContent = title;
    card.onclick = () => openArtefactBy({ id: card.dataset.id, session: sid, title });
    T().append(card);
  };
  const isPublish = (name, input) => name === "mcp__cbremote__artifact_publish" || (name === "Artifact" && !!parse(input)?.file_path && [undefined, "publish"].includes(parse(input)?.action));
  // 2.31 : agents lancés par Claude : une carte chacun, regroupées quand ils travaillent en parallèle
  const deck = agentDeck({ host: () => T(), endGrp: () => endGrp(), verb: (n) => VERB[n] || String(n || "").replace(/^mcp__\w+?__/, ""), run: () => run, sid: () => sid });
  const addTool = (name, input, running = false, tid = "", ts = null) => {
    if (AGENT_TOOLS.has(name) && tid) return deck.add(tid, input, { live: running, ts }).card;
    const cx = connectorTool(name);
    const d = el(`<details class="tool${cx ? " cx" : ""}" data-state="${running ? "run" : "ok"}"><summary>
      <span class="tool-ic">${cx ? appIcon(cx, 24) : icon(TOOL_ICON[name] || "bolt")}</span><span class="tool-txt"><b>${esc(cx ? cx.label : VERB[name] || name)}</b><span class="tool-arg mono"></span></span>
      <span class="tool-st" aria-hidden="true"></span><span class="sr-only tool-sr">${running ? "en cours" : "terminé"}</span>${icon("down", "chev")}</summary>
      <div class="tool-body">${toolBody(name, input)}<div class="tool-out" hidden><p class="tool-lab">Résultat</p><pre tabindex="0"><code></code></pre></div></div></details>`);
    $(".tool-arg", d).textContent = cx ? cx.action : toolSummary(name, input);
    if (tid) d.dataset.tid = tid;
    d._tool = { name, input };
    if ((name === "Edit" || name === "MultiEdit") && running) d.open = false;
    if (PLUMBING.has(name) && minimal()) { d.hidden = true; T().append(d); return d; }
    if (name === "SendUserFile" && minimal()) { d.hidden = true; T().append(d); return d; }   // montré en pièces jointes (addShared)
    if (isPublish(name, input)) { artCard(input); return d; }
    B().append(d);   // images et fichiers de l'outil : au moment du résultat (toolResult), quand le fichier existe
    if (minimal()) {
      const k = TKIND(name); grp._c[k] = (grp._c[k] || 0) + 1;
      if (cx && !$(`.grp-apps [data-app="${CSS.escape(cx.label)}"]`, grp)) {
        let apps = $(".grp-apps", grp); if (!apps) { apps = el(`<span class="grp-apps"></span>`); $(".grp-txt", grp).before(apps); }
        const a = el(appIcon(cx, 20)); a.dataset.app = cx.label; a.title = cx.label; apps.append(a);
      }
      const i = parse(input);   // historique tronqué : pas de compte de lignes plutôt qu'un faux
      if (i && name === "Write") grp._add += lines(i.content);
      if (i && name === "Edit") { grp._add += lines(i.new_string); grp._del += lines(i.old_string); }
      if (i && name === "MultiEdit") for (const e of i.edits || []) { grp._add += lines(e.new_string); grp._del += lines(e.old_string); }
      grpPaint();
    }
    return d;
  };
  // fichiers envoyés à Monsieur (SendUserFile) : visibles comme pièces jointes, hors du groupe replié
  const addShared = (files, caption) => {
    endGrp(); const box = el(`<div class="shared"></div>`);
    if (caption) box.append(el(`<p class="shared-cap">${esc(caption)}</p>`));
    const ab = attachBlock(files.map((p) => ({ ...item({ path: p, sid: curSid }), old: past }))); if (ab) box.append(ab);
    T().append(box);
  };
  // Images montrées dans le travail de Claude (2.29) : celles qu'il a analysées (image renvoyée par l'outil : lecture d'une image, capture d'écran),
  // celles qu'il envoie (SendUserFile, addShared) et le fichier qu'il écrit (Write). Jamais ce qui passe dans une commande ou dans un résultat.
  const toolMedia = (d, meta) => {
    const i = parse(d._tool?.input) || {}, its = [];
    const n = Array.isArray(meta.imgs) ? meta.imgs.length : +meta.imgs || 0;
    const base = d._tool?.name === "Read" && i.file_path ? String(i.file_path).split(/[\\/]/).pop() : "";
    for (let k = 0; k < Math.min(n, 8); k++) {
      const ref = Array.isArray(meta.imgs) ? meta.imgs[k] : `tool:${meta.id}.${k}`;
      its.push(item({ url: sessImgURL(curSid, ref), name: /\.(png|jpe?g|gif|webp)$/i.test(base) && n === 1 ? base : `image-${k + 1}.png`, dims: (meta.dims || [])[k] }));
    }
    if (d._tool?.name === "Write" && i.file_path && !SECRET_RE.test(i.file_path)) its.push({ ...item({ path: i.file_path, sid: curSid }), old: past });
    const imgs = its.filter((x) => x.kind === "image"), files = its.filter((x) => x.kind !== "image");
    if (files.length) d.after(attachBlock(files));
    if (imgs.length) {   // 2.33 : sous le groupe replié (ou sous l'outil), jamais dedans : on suit le travail des yeux sans rien ouvrir
      const at = d.closest(".grp") || d;
      if (!at._shots || !at._shots.el.isConnected) { at._shots = shotStrip(); at.after(at._shots.el); }
      at._shots.add(imgs);
    }
    return its.length > 0;
  };
  const toolResult = (text, meta = {}) => {
    if (meta.id && deck.has(meta.id) && deck.result(meta.id, text, meta)) return;
    const d = (meta.id && $(`.tool[data-tid="${CSS.escape(meta.id)}"]`, thread)) || $$(".tool", thread).reverse().find((x) => $(".tool-out", x).hidden) || $$(".tool", thread).pop(); if (!d) return;
    const out = $(".tool-out", d); out.hidden = false; $("code", out).textContent = text || (meta.imgs && (meta.imgs.length || meta.imgs > 0) ? "(image)" : "(vide)");
    const err = /^(Refusé|Error|Erreur|error:)/i.test(text || "");
    d.dataset.state = err ? "err" : "ok"; $(".tool-sr", d).textContent = err ? "échec" : "terminé";
    if (!err && !d._media) d._media = toolMedia(d, meta);
    const g = d.closest(".grp"); if (g) grpPaint(g);
  };
  const permCard = (ev, decided) => {
    const i = parse(ev.input) || {};
    const c = el(`<div class="perm" role="group" aria-labelledby="pt-${ev.id}" data-id="${esc(ev.id)}">
      <div class="perm-head">${connectorTool(ev.tool) ? appIcon(connectorTool(ev.tool), 40) : `<span class="perm-ic">${icon("shield")}</span>`}<div><p class="eyebrow">Autorisation requise</p><h2 id="pt-${ev.id}">${connectorTool(ev.tool) ? `${esc(connectorTool(ev.tool).label)} <span class="mono">${esc(connectorTool(ev.tool).action)}</span>` : `${esc(VERB[ev.tool] || ev.tool)} <span class="mono">${esc(toolSummary(ev.tool, i))}</span>`}</h2></div></div>
      <details class="perm-det"><summary>Voir le détail</summary>${toolBody(ev.tool, ev.input)}</details>
      ${ev.red ? `<p class="perm-red">${icon("alert")}<span>${esc(ev.red)} : toujours demandé, même avec « Tout autoriser ».</span></p>` : ""}
      <div class="perm-acts${ev.always ? " three" : ""}"><button type="button" class="btn ghost" data-d="deny">${icon("x")}Refuser</button>${ev.always ? `<button type="button" class="btn soft perm-always" data-d="always" aria-describedby="pr-${esc(ev.id)}">${icon("refresh")}Toujours</button>` : ""}<button type="button" class="btn primary" data-d="allow">${icon("check")}Autoriser</button></div>
      ${ev.always ? `<p class="perm-rule" id="pr-${esc(ev.id)}">« Toujours » : ${esc(ev.always)}, sans redemander.</p>` : ""}
      <p class="perm-done" hidden role="status"></p></div>`);
    $$("[data-d]", c).forEach((b) => b.onclick = async () => {
      $$("[data-d]", c).forEach((x) => (x.disabled = true)); haptic(b.dataset.d !== "deny" ? 12 : [8, 40, 8]);
      const id = c.dataset.id;   // change quand la demande est devenue tardive
      try { const r = await api.decide(id, b.dataset.d); if (!r.ok) toast("Décision déjà prise ou délai dépassé."); else if (b.dataset.d === "always") toast("Toujours autorisé : modifiable dans Réglages › Autorisations."); else if (id !== ev.id && b.dataset.d === "allow") toast("Accord transmis à Claude."); resolvePerm(id, b.dataset.d); }
      catch (e) { toast(e.message, { kind: "err" }); $$("[data-d]", c).forEach((x) => (x.disabled = false)); }
      set({ pending: state.pending.filter((p) => p.id !== ev.id) });
    });
    if (ev.from_agent) $(".eyebrow", c).textContent = `Autorisation requise · ${ev.from_agent}`;
    endGrp(); T().append(c); if (decided) resolvePerm(ev.id, decided); else restack();
    if (!decided) { haptic([14, 70, 14]); setTimeout(() => $("[data-d=allow]", c)?.focus({ preventScroll: true }), 50); }
  };
  const resolvePerm = (id, d, lateId) => {
    const c = $(`.perm[data-id="${CSS.escape(id)}"]`, thread); if (!c || c.classList.contains("decided")) return;
    if (d === "late" && lateId) {   // 2.31 : pas de réponse à temps : Claude continue le reste, la demande reste ouverte sur cette carte
      c.dataset.id = lateId; c.classList.add("late"); $("[data-d=always]", c)?.remove(); $(".perm-rule", c)?.remove(); $(".perm-acts", c).classList.remove("three");
      $(".eyebrow", c).textContent = "Encore en attente de votre accord";
      const p = $(".perm-done", c); p.hidden = false; p.innerHTML = `${icon("clock")}<span>Claude continue sans attendre. Si vous acceptez maintenant, il le fera.</span>`;
      $$("[data-d]", c).forEach((x) => (x.disabled = false)); return restack();
    }
    c.classList.add("decided", d === "always" ? "allow" : d); $(".perm-acts", c).hidden = true; const rl = $(".perm-rule", c); if (rl) rl.hidden = d !== "always";
    const p = $(".perm-done", c); p.hidden = false; p.innerHTML = d === "always" ? `${icon("check")}Toujours autorisé` : d === "allow" ? `${icon("check")}Autorisé` : `${icon("x")}Refusé`;
    restack();
  };
  // Plusieurs autorisations en attente : une pile, la plus ancienne devant (comme Grok Bot). Pas de « tout autoriser » :
  // chaque action se lit avant d'être permise ; seul « Tout refuser » est groupé.
  function restack() {
    $$(".perm-deckbar", thread).forEach((x) => x.remove());
    $$(".perm.stacked, .perm.deck", thread).forEach((x) => x.classList.remove("stacked", "deck"));
    const pend = $$(".perm[data-id]:not(.decided):not(.late)", thread);
    if (pend.length < 2) return;
    pend[0].classList.add("deck"); pend.slice(1).forEach((x) => x.classList.add("stacked"));
    const barEl = el(`<div class="perm-deckbar" role="status"><b>${pend.length} autorisations en attente</b><button type="button" class="btn small ghost">Tout refuser</button></div>`);
    $("button", barEl).onclick = async () => {
      haptic(12);
      for (const x of pend) { try { const r = await api.decide(x.dataset.id, "deny"); if (r.ok) resolvePerm(x.dataset.id, "deny"); } catch (e) { toast(e.message, { kind: "err" }); break; } }
    };
    pend[0].before(barEl);
  }
  // réponse d'un agent appelé (mention ou groupe) : affichée sous son nom
  const addAgentReply = (r) => {
    endGrp();
    const known = [...(groupInfo?.members || []), ...(state.agents || [])].find((a) => a.slug === r.agent || a.name === r.name);
    const box = el(`<div class="agent-msg"><p class="agent-msg-who">${agentAvatar(r.avatar || known?.avatar || {}, 24)}<b>${esc(r.name || known?.name || "Agent")}</b>${r.conversation ? `<a class="agent-msg-open" href="#/chat/${encodeURIComponent(r.conversation)}">Ouvrir</a>` : ""}</p><div class="md"></div></div>`);
    $(".md", box).innerHTML = md(r.text || (r.error ? "Le tour de cet agent a échoué." : ""));
    if (r.error) box.classList.add("err");
    T().append(box); const mr = mediaRow(r.text || ""); if (mr) T().append(mr);
  };
  const typing = () => { const t = el(`<div class="typing" role="status">${mascotSVG({ size: 30, cls: "busy" })}<span>Claude réfléchit</span><span class="ell" aria-hidden="true"><i></i><i></i><i></i></span></div>`); T().append(t); return t; };

  // ---------- barre de travail en direct (comme Claude) : action en cours, chrono, nombre d'étapes
  let wb = null, wbTimer = 0, wbSteps = 0, wbStart = 0, edited = new Map(), rafMd = 0;
  const workBar = (what) => {
    if (!wb) {
      wb = el(`<div class="workbar" role="status" aria-live="polite"><span class="wb-orb" aria-hidden="true"><i></i><i></i><i></i></span><span class="wb-txt"></span><span class="wb-meta mono"></span></div>`);
      wbStart = wbStart || performance.now(); wbSteps = 0;
      clearInterval(wbTimer); wbTimer = setInterval(() => wb && paintWb(), 1000);
    }
    if (what) wb.dataset.what = what;
    T().append(wb); paintWb();
  };
  const paintWb = () => {
    if (!wb) return; const sec = Math.round((performance.now() - wbStart) / 1000);
    $(".wb-txt", wb).textContent = wb.dataset.what || "Réfléchit";
    $(".wb-meta", wb).textContent = `${sec >= 60 ? Math.floor(sec / 60) + " min " : ""}${sec % 60} s${wbSteps ? " · " + wbSteps + " étape" + (wbSteps > 1 ? "s" : "") : ""}`;
  };
  const stopWb = () => { clearInterval(wbTimer); wb && wb.remove(); wb = null; wbStart = 0; };
  const filesDone = (t) => {
    if (!edited.size) return;
    const xs = [...edited.entries()];
    const box = el(`<div class="files-done"><p class="eyebrow">${icon("pencil")}${xs.length} fichier${xs.length > 1 ? "s" : ""} modifié${xs.length > 1 ? "s" : ""}</p><div class="fd-list"></div></div>`);
    xs.forEach(([path, d]) => { const b = el(`<button type="button" class="file-chip">${icon("file")}<span class="mono"></span></button>`);
      $("span", b).textContent = path.split(/[\\/]/).slice(-2).join("/"); b.title = path;
      b.onclick = () => { d.open = true; d.scrollIntoView({ behavior: "smooth", block: "center" }); }; $(".fd-list", box).append(b); });
    t.append(box);
    const made = xs.map(([path]) => path).filter((x) => new RegExp(MEDIA_RE.source, "i").test(x) && kindOf(x) !== "image");   // les images écrites sont déjà dans le fil
    const mr = made.length ? mediaRow("", made) : null; if (mr) t.append(mr);
    edited = new Map();
  };

  // ---------- événements du flux (contrat remote/server/runs.py)
  let typingEl = null, liveTxt = "", hadThink = 0, moved = null, idleNow = false, bgTasks = [];
  let callHook = null;
  function onEvent(ev) {
    if (callHook) { try { callHook(ev); } catch { /* l'appel ne casse jamais le fil */ } }
    const t = T();
    if (ev.t !== "start" && ev.t !== "init" && typingEl) { typingEl.remove(); typingEl = null; }
    if (!ev.from_agent) {
      if (["start", "thinking", "thinking_delta", "delta", "tool_result"].includes(ev.t)) setAvState("thinking");
      else if (ev.t === "tool") setAvState("working");
      else if (ev.t === "done") setAvState(ev.is_error && !ev.cancelled ? "blocked" : "");
    }
    if (ev.t === "perm" || ev.t === "ask" || ev.t === "secret") setAvState("waiting");
    switch (ev.t) {
      case "start": composer.setRunning(true); todo.refresh(); if (!typingEl) typingEl = typing(); wbStart = performance.now();
        if (ev.model) { foot.model = ev.model; setModel(ev.model); } if (ev.effort) foot.effort = ev.effort;
        if (ev.auto_note && !$(".cb-quota", T())) T().append(el(`<p class="turn-err soft cb-quota" role="status">${icon("gauge")}<span>Auto : ${esc(ev.auto_note)}.</span></p>`));
        break;
      case "init":
        if (ev.model) setModel(ev.model);
        if (ev.session_id) composer.draft(draftId(ev.session_id));
        if (ev.session_id && (!sid || (forkNext && ev.session_id !== sid))) {   // nouvelle conversation, ou copie qui prend la suite
          const copy = !!sid; sid = ev.session_id; curSid = sid; history.replaceState(null, "", `#/chat/${encodeURIComponent(sid)}`);
          rememberPrefs(sid, composer.getPrefs());   // la nouvelle conversation (ou la copie) garde les réglages avec lesquels elle est partie
          try { localStorage.setItem("cb.last.chat", sid); } catch { /* quota */ }
          if (copy) toast("Vous êtes dans la copie.");
          notes?.open();
          if (convStyle) setFlags(sid, { style: convStyle }).catch(() => {});
        }
        forkNext = false;
        if (!typingEl) typingEl = typing(); break;
      case "thinking": addThinking(ev.text, Math.max(1, Math.round((performance.now() - t0) / 1000))); hadThink++; workBar("Réfléchit"); break;
      case "delta":
        if (!live) { endGrp(); live = el(`<div class="md live"></div>`); t.append(live); liveTxt = ""; }
        liveTxt += ev.text; wb && wb.remove();
        if (!rafMd) rafMd = requestAnimationFrame(() => { rafMd = 0; if (live) { live.innerHTML = md(liveTxt) + `<span class="caret" aria-hidden="true"></span>`; if (stick) down(); } });
        break;
      case "text":
        if (live) { live.classList.remove("live"); live.innerHTML = md(ev.text); live = null; liveTxt = ""; const mr = mediaRow(ev.text); if (mr) T().append(mr); } else addText(ev.text); break;
      case "tool": {
        if (live) { live.classList.remove("live"); live.innerHTML = md(liveTxt); live = null; }
        const d = addTool(ev.name, ev.input, true, ev.id); wbSteps++;
        { const ip0 = parse(ev.input) || {}; if (ev.name === "SendUserFile" && Array.isArray(ip0.files)) addShared(ip0.files.filter((x) => typeof x === "string"), ip0.caption); }
        const ip = parse(ev.input) || {};
        if (EDITS.has(ev.name) && (ip.file_path || ip.notebook_path)) edited.set(ip.file_path || ip.notebook_path, d);
        const cxw = connectorTool(ev.name);
        workBar(PLAN_TOOLS.has(ev.name) ? "Met à jour la liste des tâches" : cxw ? `${cxw.label} · ${cxw.action}`.slice(0, 90) : `${DOING[ev.name] || VERB[ev.name] || ev.name.replace(/^mcp__\w+?__/, "")} ${toolSummary(ev.name, ev.input)}`.trim().slice(0, 90)); break;
      }
      case "injected": {   // 2.30 : message envoyé « maintenant » : Claude le reçoit sans s'arrêter, la suite se range sous lui
        if (rafMd) { cancelAnimationFrame(rafMd); rafMd = 0; }
        if (live) { live.classList.remove("live"); live.innerHTML = md(liveTxt); live = null; liveTxt = ""; }
        endGrp(); userMsg(ev.text || "", null, ev.files || []); turn = null; stick = true; haptic(8); down(true);
        if (!typingEl) typingEl = typing(); break; }
      case "tool_result": toolResult(ev.text, { id: ev.id, imgs: ev.imgs, dims: ev.dims }); if (wb) workBar("Réfléchit"); break;
      case "plan": todo.set(ev.plan); break;   // 2.33 : liste des tâches
      case "agent_img": deck.img(ev); break;
      case "agent_start": deck.start(ev); idleNow = false; break;
      case "agent_step": deck.step(ev); break;
      case "agent_progress": deck.progress(ev); break;
      case "agent_end": deck.end(ev); haptic(6); break;
      case "bg": bgTasks = ev.tasks || []; if (idleNow) workBar(idleText(bgTasks)); break;
      case "idle":   // Claude a répondu ; ses agents (ou une commande) travaillent encore : on peut lui écrire, il lit tout de suite
        if (live) { live.classList.remove("live"); live.innerHTML = md(liveTxt); live = null; liveTxt = ""; }
        endGrp(); idleNow = true; bgTasks = ev.tasks || bgTasks; setAvState("working"); workBar(idleText(bgTasks)); break;
      case "busy": idleNow = false; if (wb) workBar("Réfléchit"); break;
      case "agent_reply": addAgentReply(ev); if (wb) workBar("Réfléchit"); break;
      case "browser": {   // une carte par navigateur, mise à jour à chaque page : la vue en direct est à un toucher
        let card = $(`.brw-card[data-k="${CSS.escape(ev.key)}"]`, T());
        if (!card) { card = el(`<a class="brw-card" data-k="${esc(ev.key)}" href="#/navigateur?k=${encodeURIComponent(ev.key)}">${icon("globe")}<span><b>Voir le navigateur</b><small></small></span></a>`); endGrp(); T().append(card); }
        $("small", card).textContent = ev.title || ev.url; break;
      }
      case "suggest": endGrp(); T().append(suggestCard(ev.suggestion)); haptic(8); break;
      case "artifact": { const c = $$(".art-card", thread).pop(); if (c) { c.dataset.id = ev.id; $("b", c).textContent = ev.title; } haptic(8); break; }
      case "perm": permCard(ev); api.addInbox({ id: "perm-" + ev.id, kind: "perm", title: "Permission demandée", body: `${ev.tool} · ${toolSummary(ev.tool, ev.input)}`, href: "#/chat/" + encodeURIComponent(sid || "") }); break;
      case "perm_done": resolvePerm(ev.id, ev.decision, ev.late); break;
      case "perm_auto": {   // accepté sans déranger Monsieur (règle « Toujours » ou « Tout autoriser ») : discret, sur la ligne de l'outil
        const d = $$(".tool", thread).pop();
        const tag = el(`<span class="tool-auto" title="Autorisé automatiquement · ${esc(ev.why || "")}">${/^auto admin/.test(ev.why || "") ? "auto admin" : "auto"}</span>`);
        if (d && !$(".tool-auto", d)) $(".tool-txt", d)?.append(tag);
        break; }
      case "ask": case "secret": T().append(askCard({ ...ev, kind: ev.t, input: ev, agent: ev.from_agent || state.agentName || null })); haptic([14, 70, 14]);
        api.addInbox({ id: "ask-" + ev.id, kind: "perm", title: ev.t === "secret" ? "Secret demandé" : "Question", body: [ev.question || ev.label, ev.detail].filter(Boolean).join(" : ").slice(0, 200), href: "#/chat/" + encodeURIComponent(sid || "") }); break;
      case "ask_done": case "secret_done": resolveAsk(thread, ev.id, ev.answered, ev.late); break;
      case "limits": {   // valeurs exactes poussées par le CLI pendant le tour
        const at = ev.resets_at ? new Date((typeof ev.resets_at === "number" ? ev.resets_at * 1000 : ev.resets_at)).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : "";
        if (ev.status === "rejected") t.append(el(`<p class="turn-err" role="alert">${icon("alert")}<span>Limite du compte atteinte${at ? " · reprise à " + at : ""}</span></p>`));
        else if (ev.status === "allowed_warning") toast(`Limite bientôt atteinte${at ? " (réinitialisation à " + at + ")" : ""}`);
        break; }
      case "error": t.append(el(`<p class="turn-err" role="alert">${icon("alert")}<span>${esc(ev.text || "Erreur")}</span></p>`)); break;
      case "moving": endGrp(); t.append(el(`<p class="turn-err soft cb-switch" role="status">${icon("pc")}<span>Claude va continuer sur « ${esc(ev.pc)} »${ev.reason ? " : " + esc(ev.reason) : ""}.</span></p>`)); haptic(8); break;
      case "moved": moved = ev; break;   // le tour repart sur l'autre PC : on le suit quand celui-ci se termine
      case "account_switch": t.append(el(`<p class="turn-err soft cb-switch" role="status">${icon("route")}<span>« ${esc(ev.from?.label || "")} » a atteint sa limite : la suite continue sur « ${esc(ev.to?.label || "")} », avec tout le contexte.</span></p>`));
        haptic([10, 40, 10]); toast(`Bascule sur « ${ev.to?.label || ""} »`); break;
      case "done": {
        if (rafMd) { cancelAnimationFrame(rafMd); rafMd = 0; }
        if (live) { live.classList.remove("live"); live.innerHTML = md(liveTxt); live = null; }
        idleNow = false; bgTasks = []; deck.settle(ev.cancelled ? "stop" : "lost");
        stopWb(); filesDone(t);
        $$(".tool[data-state=run]", t).forEach((d) => (d.dataset.state = ev.is_error ? "err" : "ok")); $$(".grp", t).forEach((g) => grpPaint(g));
        setTimeout(ctxRefresh, 700);
        if (ev.cancelled) t.append(el(`<p class="turn-err soft">${icon("stop")}<span>Tour arrêté.</span></p>`));
        else if (ev.is_error && ev.error) t.append(el(`<p class="turn-err" role="alert">${icon("alert")}<span>${esc(ev.error)}</span></p>`));
        if (ev.limit && !ev.cancelled && !readOnly) {   // le PC remet d'ordinaire le message en attente ; sinon on propose la reprise
          const id = ev.session_id || sid;
          setTimeout(async () => {
            await refreshQueue();
            if (alive && !waiting.some((x) => x.when === "quota")) resumeOffer(t, id);
          }, 1800);
        }
        const secs = ev.secs || Math.round((performance.now() - t0) / 1000);
        const mm = MODEL_META[foot.model] || { name: foot.model || "" };
        t.append(el(`<p class="turn-foot"><span class="mdot ${mm.cls || ""}" aria-hidden="true"></span>${esc(mm.name)}${foot.effort ? " · " + esc(effortName(foot.effort) || foot.effort) : ""} · ${secs} s${ev.cost != null ? " · " + money(ev.cost) : ""}</p>`));
        const doneRun = run; if (doneRun && cwd && !ev.cancelled) turnCard(t, doneRun);
        composer.setRunning(false); run = null; closeStream = null; turn = null; haptic(8); todo.refresh();
        for (const ms of [700, 2200, 5000]) setTimeout(refreshQueue, ms);   // la file avance (ou se met en pause) à la fin du tour
        ownTurn = true; setTimeout(() => syncNew({ paint: false }), 800);   // ce tour est déjà affiché : on avance seulement le compteur
        set({ runs: state.runs.filter((r) => r.session_id !== sid) });
        if (document.visibilityState === "visible" && !document.querySelector(".call")) toast(ev.is_error ? "Tour terminé avec une erreur." : "Tour terminé.");
        api.addInbox({ id: "done-" + (doneRun || ev.session_id || sid) + "-" + ev.i, kind: ev.is_error ? "fail" : "done", title: ev.cancelled ? "Tour arrêté" : ev.is_error ? "Tour en erreur" : "Tour terminé",
          body: (session?.title || $$(".msg.user .bubble", thread).pop()?.textContent || "").slice(0, 80) + (ev.cost != null ? " · " + money(ev.cost) : ""), href: "#/chat/" + encodeURIComponent(ev.session_id || sid || "") });
        if (moved) { const mv = moved; moved = null; followMove(mv); }
        break;
      }
    }
    down();
  }
  const foot = { model: "", effort: "" };

  // ---------- changements de code d'un tour (diff, annuler, commenter une ligne)
  const sumFiles = (fs) => fs.reduce((a, f) => [a[0] + (f.add || 0), a[1] + (f.del || 0)], [0, 0]);
  async function turnCard(host, rid) {
    let d; try { d = await cb.codeTurn(cwd, rid); } catch { return; }
    if (!d.files || !d.files.length) return;
    const [a, x] = sumFiles(d.files), n = d.files.length;
    const card = el(`<button type="button" class="cd-turn">${icon("terminal")}<span><b>${n} fichier${n > 1 ? "s" : ""} modifié${n > 1 ? "s" : ""}</b><small>${esc(d.files.slice(0, 3).map((f) => f.file.split("/").pop()).join(", "))}${n > 3 ? "…" : ""}</small></span>${statHTML(a, x)}${icon("chev")}</button>`);
    card.onclick = () => openTurn(rid, card);
    const ft = host.querySelector(".turn-foot"); ft ? ft.before(card) : host.append(card);
  }
  async function openTurn(rid, card) {
    let d; try { d = await cb.codeTurn(cwd, rid); } catch (e) { toast(e.message, { kind: "err" }); return; }
    const isNew = new Set(d.new_files || []);
    const files = d.files.map((f) => ({ ...f, new: isNew.has(f.file) }));
    const revert = async (sel, sh) => {
      const what = sel ? `${sel[0]}` : `les ${files.length} fichiers de ce tour`;
      if (!(await confirmSheet({ title: "Annuler ces changements ?", text: `${what} reviennent à l'état d'avant ce tour. Les versions actuelles sont sauvegardées : vous pourrez les rétablir.`, ok: "Annuler les changements", danger: true }))) return;
      try {
        const r = await cb.codeTurnRevert(cwd, rid, sel); sh.close(); haptic([8, 40, 8]);
        toast(`${r.reverted.length} fichier${r.reverted.length > 1 ? "s" : ""} rétabli${r.reverted.length > 1 ? "s" : ""}.`, { action: "Défaire", ms: 8000, onAction: async () => { try { await cb.codeRestore(r.backup); toast("Changements remis."); } catch (e) { toast(e.message, { kind: "err" }); } } });
        if (!sel && card) card.classList.add("reverted");
      } catch (e) { toast(e.message, { kind: "err" }); }
    };
    diffSheet({
      title: "Changements du tour", sub: cwd.split(/[\\/]/).filter(Boolean).pop() || "", files,
      onComment: (msg) => { composer.setText(msg); composer.focus(); },
      fileActions: readOnly ? null : () => `<button type="button" class="btn small ghost danger-t" data-rv>${icon("refresh")}Annuler ce fichier</button>`,
      footer: readOnly ? "" : `<button type="button" class="btn ghost block danger-t" data-rvall>${icon("refresh")}Annuler tout le tour</button>
        <a class="btn ghost block" href="#/code?cwd=${encodeURIComponent(cwd)}">${icon("terminal")}Ouvrir l'espace Code</a>`,
      onReady: (b, sh) => {
        b.querySelectorAll("[data-rv]").forEach((x) => (x.onclick = () => revert([x.closest(".dv-file").dataset.file], sh)));
        const all = b.querySelector("[data-rvall]"); if (all) all.onclick = () => revert(null, sh);
      },
    });
  }
  async function turnsSheet() {
    let d; try { d = await cb.codeTurns(cwd, sid); } catch (e) { toast(e.message, { kind: "err" }); return; }
    if (!d.turns.length) { toast("Aucun fichier modifié par cette conversation."); return; }
    const b = el(`<ul class="cd-turns">${d.turns.map((t) => { const [a, x] = sumFiles(t.files); return `<li><button type="button" class="cd-turn" data-r="${esc(t.run)}">${icon("terminal")}<span><b>${t.files.length} fichier${t.files.length > 1 ? "s" : ""}${t.live ? " · en cours" : ""}</b><small>${esc(when(t.ts))}${t.agent ? " · " + esc(t.agent) : ""} · ${esc(t.files.slice(0, 3).map((f) => f.file.split("/").pop()).join(", "))}</small></span>${statHTML(a, x)}${icon("chev")}</button></li>`; }).join("")}</ul>`);
    const sh = (await import("../ui.js")).sheet({ title: "Fichiers modifiés", sub: "Par tour, du plus récent au plus ancien", body: b });
    b.querySelectorAll("[data-r]").forEach((x) => (x.onclick = () => { sh.close(); openTurn(x.dataset.r); }));
  }

  // messages écrits pendant un tour : ils partent à la suite, un par un
  // ---------- messages en attente (2.28) : la file est sur le PC, elle avance même application fermée
  const heldBox = el(`<div class="held" aria-live="polite"></div>`);
  const mine = new Set();   // ajoutés ou vus ici : on les suit jusqu'à leur départ
  let waiting = [], queueSig = "";
  const ours = (x) => mine.has(x.id) || (sid ? x.session === sid : isNew && !x.session);
  function paintQueue(items) {
    waiting = items.filter((x) => ours(x) && isOpen(x));
    waiting.forEach((x) => mine.add(x.id));
    const sig = JSON.stringify(waiting.map((x) => [x.id, x.status, x.when, x.at, x.message, (x.attachments || []).map((f) => f.id)]));
    if (sig !== queueSig) {
      queueSig = sig; heldBox.textContent = "";
      waiting.forEach((x) => heldBox.append(queueRow(x, { onChange: refreshQueue, running: () => !!run })));
    }
    if (waiting.length && !heldBox.isConnected) composer.el.prepend(heldBox);
    if (!waiting.length) heldBox.remove();
  }
  async function refreshQueue(items) {
    if (!alive) return;
    if (!Array.isArray(items)) items = (await api.queue().catch(() => null))?.items;
    if (!alive || !items) return;
    // un message de ce fil vient de partir : on l'affiche et on suit sa réponse
    const gone = items.find((x) => x.status === "started" && x.run && !shownRuns.has(x.run) && (mine.has(x.id) || (x.mission && sid && x.session === sid && Date.now() - Date.parse(x.sent) < 30000)) && (!sid || x.session === sid || !x.session));
    paintQueue(items);
    if (gone && !run && !sending && sid) {
      shownRuns.add(gone.run); mine.delete(gone.id);
      const last = $$(".msg.user .bubble", thread).pop()?.textContent.trim() || "";
      if (last && gone.message.trim() && last.startsWith(gone.message.trim().slice(0, 60))) return;   // déjà affiché par la synchronisation
      userMsg(gone.message, null, gone.attachments || []); stick = true; turn = null; newTurn(); typingEl = typing(); down(true);
      attach(gone.run);
    }
  }
  /** Garde le message sur le PC : après la réponse en cours, à une heure, ou à la réinitialisation. */
  async function queueIt(b, later) {
    const now = later.when === "now";   // 2.30 : « Maintenant » : dans le tour en cours, sans l'arrêter
    if (now) later = { ...later, when: "turn" };
    for (let i = 0; i < 60 && later.when === "turn" && sending && !run; i++) await new Promise((r) => setTimeout(r, 150));
    try {
      const r = await api.queueAdd({ message: b.message, session_id: sid || undefined, cwd: sid || groupInfo ? undefined : (b.cwd || cwd), group: groupInfo?.id, everyone: b.everyone, mentions: b.mentions, agent: groupInfo ? undefined : b.agent, model: b.model, effort: b.effort, boost: b.boost, ephemeral: b.ephemeral, style: convStyle || undefined, attachments: b.attachments && b.attachments.length ? b.attachments : undefined, when: later.when, at: later.at, after: run || undefined });
      mine.add(r.item.id); haptic([8, 30, 8]);
      if (now && run && r.item.status === "waiting") {
        try {
          const a = await api.queueAct(r.item.id, { action: "now" });
          toast(a.injected ? "Envoyé dans le tour en cours." : "Ce tour ne peut pas recevoir de message en cours : il partira juste après.");
        } catch (e) { toast(e.message, { kind: "err" }); }
      }
      await refreshQueue();   // la ligne au-dessus du champ dit quand il partira
    } catch (e) {
      toast(e.status === 0 ? "PC injoignable : le message n'a pas été mis en attente." : e.message, { kind: "err" });
      composer.giveBack() ;
    }
  }

  /** Carte de citation : retour au message cité. */
  function goTo(q) {
    const hit = findQuoted(thread, q);
    if (!hit) return toast("Ce passage n'est plus affiché (conversation résumée).");
    follow(false); hit.scrollIntoView({ block: "center", behavior: "smooth" });
    const msg = hit.closest(".msg"); msg.classList.remove("flash"); void msg.offsetWidth; msg.classList.add("flash");
  }

  /** 2.30 : Claude a continué cette conversation sur un autre PC : on passe sur ce PC et on suit son tour, dans le même fil. */
  function followMove(mv) {
    if (!mv.run || !alive) return;
    switchPc(mv.pc, { quiet: true });
    toast(`Claude continue sur ${mv.pc}`);
    if (mv.cwd) cwd = mv.cwd;
    stick = true; turn = null; newTurn(); typingEl = typing(); down(true);
    attach(mv.run);
  }
  function attach(runId, from = 0) {
    run = runId; shownRuns.add(runId); t0 = performance.now(); composer.setRunning(true);
    closeStream = api.stream(runId, onEvent, { from, onState: (s) => { cs.classList.toggle("reconnecting", s === "retry"); } });
  }

  // message parti de la file hors ligne pendant que ce fil est ouvert : on suit sa réponse
  const onOutbox = (ev) => {
    const w = thread.querySelector(`.ob-wait[data-cid="${CSS.escape(ev.detail.cid)}"]`);
    if (!w) return;
    w.remove();
    if (ev.detail.queued) { refreshQueue(); return; }
    typingEl = typing(); attach(ev.detail.run);
  };
  window.addEventListener("cb-outbox-sent", onOutbox);

  // ---------- composer
  // tour arrêté par la limite : le PC peut le relancer tout seul à la réinitialisation (2.19)
  function resumeOffer(box, id) {
    if (!id || $(".cb-resume", box)) return;
    const b = el(`<button type="button" class="btn small cb-resume">${icon("clock")}<span>Reprendre seul à la réinitialisation</span></button>`);
    box.append(b);
    const queue = async (at) => {
      const r = await api.resumeAdd({ session_id: id, agent: lastAgent || session?.agent?.slug || agentQ?.slug || undefined, at });
      b.replaceWith(el(`<p class="turn-err soft" role="status">${icon("clock")}<span>Reprise prévue le ${esc(new Date(r.item.at).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}. <a href="#/limites">Voir ou annuler</a></span></p>`));
      haptic([8, 30, 8]);
    };
    b.onclick = async () => {
      b.disabled = true;
      try { await queue(); }
      catch (e) {
        b.disabled = false;
        if (!/inconnue/.test(e.message)) return toast(e.message, { kind: "err" });
        const f = el(`<form class="form"><label class="lbl" for="rs-at">Heure de reprise</label><input id="rs-at" class="input" type="datetime-local" required><button type="submit" class="btn primary block">Prévoir la reprise</button></form>`);
        const sh = sheet({ title: "Quand reprendre ?", sub: "Claude n'a pas donné l'heure de réinitialisation", body: f });
        f.onsubmit = async (ev) => { ev.preventDefault(); try { await queue(new Date($("input", f).value).toISOString()); sh.close(); } catch (x) { toast(x.message, { kind: "err" }); } };
      }
    };
  }
  let lastAgent = null;
  const agentQ = query.get("agent") ? { slug: query.get("agent"), name: query.get("agentName") || query.get("agent") } : null;
  const draftId = (id) => `${pcName()}|${id || "new:" + (query.get("group") || query.get("agent") || query.get("cwd") || (query.get("eph") ? "eph" : ""))}`;
  // 2.29 : modèle (ou Auto), effort et mode renforcé sont propres à cette conversation : retenus à chaque changement et à chaque envoi
  let prefsTouched = false;
  const composer = createComposer({
    readOnly: false, needProject: isNew && !cwd && !query.get("group"), fixedAgent: agentQ, ephemeral: !!query.get("eph"), sessionId: () => sid,
    onPrefs: (p) => { prefsTouched = true; if (sid) rememberPrefs(sid, p); },
    onIdeas: async (p) => {   // mes idées (2.33) : la carte vit au-dessus du champ ; « Lancer le travail » remplit le champ, ou ouvre le projet de la note
      const { startIdeas } = await import("../idees.js"), { startWork, workText } = await import("../carnet.js"), here = p?.cwd || cwd || null;
      startIdeas({ session: sid, cwd: here, projectName: (here || "").split(/[\\/]/).filter(Boolean).pop() || "", mount: (card) => composer.el.prepend(card),
        onWork: (n) => { if (n.project?.cwd && here && n.project.cwd.toLowerCase() !== here.toLowerCase()) return startWork(n); composer.setText([composer.getText().trim(), workText(n)].filter(Boolean).join("\n\n")); composer.focus(); } });
    },
    onSend: async (b) => {
      if (sid) rememberPrefs(sid, b);
      if (!b.waitFiles && (b.later || (run && idleNow) || ((run || sending) && !b.voice))) { await queueIt(b, b.later || { when: run && idleNow ? "now" : "turn" }); return; }
      sendGen++; sending = true;
      const cid = newCid();
      let sentBody = null;
      lastAgent = b.agent || lastAgent;
      if (!sid && !session) bar((b.display || b.message).slice(0, 70), (b.cwd || cwd || "").split(/[\\/]/).filter(Boolean).pop() || query.get("project") || "");
      const um = userMsg(b.display || b.message, null, b.files); stick = true; turn = null;
      if (b.location) um.append(el(`<p class="msg-loc">${icon("locate")}<span>Position partagée${b.location.acc ? ` · ±${Math.round(b.location.acc)} m` : ""}</span></p>`));
      newTurn(); typingEl = typing(); down(true);
      try {
        sentBody = { cid, group: groupInfo?.id, everyone: b.everyone, mentions: b.mentions, message: b.message, session_id: sid || undefined, cwd: sid || groupInfo ? undefined : (b.cwd || cwd), agent: groupInfo ? undefined : b.agent, model: b.model, effort: b.effort, boost: b.boost, ephemeral: b.ephemeral, voice: b.voice || undefined, fork: (forkNext && sid) ? true : undefined, style: convStyle || undefined, attachments: b.attachments && b.attachments.length ? b.attachments : undefined, location: b.location || undefined };
        if (b.waitFiles) throw Object.assign(new Error("hors ligne"), { status: 0 });
        const r = await api.chat(sentBody);
        if (r.injected) {   // Claude avait répondu mais ses agents travaillent encore : le message est entré dans ce tour
          sending = false; typingEl && typingEl.remove(); typingEl = null; um.remove(); turn && turn.remove(); turn = null;
          if (!run) attach(r.run); return;
        }
        if (r.queued) {   // quota plein : le PC a gardé le message, il partira seul
          sending = false; typingEl && typingEl.remove(); typingEl = null; um.remove(); turn && turn.remove(); turn = null;
          mine.add(r.queued.id); haptic([8, 30, 8]);
          await refreshQueue(); return;
        }
        foot.model = r.model; foot.effort = r.effort; setModel(r.model);
        set({ runs: [...state.runs, { id: r.run, session_id: sid, cwd, title: session?.title || b.message.slice(0, 60) }] });
        shownRuns.add(r.run); attach(r.run); sending = false;
      } catch (e) {
        sending = false;
        typingEl && typingEl.remove(); typingEl = null;
        if (e.status === 0 && sentBody && !b.voice) {   // pas de réseau : gardé, envoyé tout seul au retour
          queueSend(sentBody, cfg.pc || undefined, (b.display || b.message || b.waitFiles?.[0]?.name || "").slice(0, 40), b.waitFiles);
          const w = el(`<p class="turn-err soft ob-wait" data-cid="${cid}" role="status">${icon("clock")}<span>En attente du réseau : ce message partira tout seul.</span><button type="button" class="btn small ghost">Annuler</button></p>`);
          $("button", w).onclick = () => { unqueue(cid); w.remove(); um.remove(); composer.setText(b.message); };
          T().append(w); turn = null; return;
        }
        T().append(el(`<p class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}</span></p>`)); turn = null;
        composer.giveBack();
        if (e.status === 401) toast("Session expirée : saisissez le PIN.");
      }
    },
    onCall: openCall,
    onStop: async () => {
      if (!run) return;
      const r = await api.cancel(run).catch(() => ({ ok: false }));
      toast(r.ok ? "Arrêt demandé." : "Ce tour était déjà terminé.");
    },
    onLocal: (k) => {
      if (k === "new") location.hash = "#/chat/new";
      if (k === "memory") location.hash = "#/memoire";
      if (k === "capture") shotToNote();
      if (k === "stop") composer.el.querySelector("#stop")?.click();
    },
  });
  if (sid) { const sp = savedPrefs(sid); if (sp) composer.setPrefs(sp); }   // les réglages retenus de cette conversation, tout de suite
  async function openCall() {
    const { startCall } = await import("../call.js");
    activeCall = startCall({
      title: () => $("#title")?.textContent || "Claude",
      who: () => (agentInfo ? { slug: agentInfo.slug, name: agentInfo.name, avatar: agentInfo.avatar || (state.agents || []).find((a) => a.slug === agentInfo.slug)?.avatar || null } : null),
      sid: () => sid, running: () => !!run,
      send: (text, images) => composer.sendVoice(text, images),
      notes,
      cancel: async () => { if (run) await api.cancel(run).catch(() => {}); },
      hook: (fn) => { callHook = fn; },
    });
    return activeCall;
  }
  // Mode Notes (2.26) : la carte vit au-dessus du champ, avec ou sans appel en cours.
  async function shotToNote() {
    if (activeCall?.on) return activeCall.capture();
    const { captureToNote } = await import("../capture.js");
    return captureToNote(notes);
  }
  notes = createNotes({
    composer: composer.el, key: () => draftId(sid),
    send: (text, files) => composer.sendWith(text, files),
    capture: () => shotToNote(),
  });
  notes.open();
  let speaker = null;
  const dropQuotes = setupQuotes({
    thread, scroller: cs,
    onQuote: (q) => composer.addQuote(q),
    onKeep: (text) => api.saveMemory({ scope: "Préférences", text: text.slice(0, 600) }).then(() => toast("Ajouté à la mémoire."), (e) => toast(e.message, { kind: "err" })),
    onRead: (text) => { speaker ||= createSpeaker(); speaker.stop(); speaker.say([text.slice(0, 3000)], { voice: "", rate: 1, pitch: 1 }); },
  });
  await Promise.race([ensureConnectors(), new Promise((r) => setTimeout(r, 1200))]);   // icônes des applications dans le fil
  root.append(composer.el);
  composer.el.prepend(todo.el);
  const msn = missionBar(() => sid, { onChange: (m) => todo.setMission(m) });   // 2.32 : bandeau de la mission autonome de cette conversation
  composer.el.prepend(msn.el);
  if (!query.get("text")) composer.draft(draftId(sid));
  if (isNew && query.get("group")) {
    try { groupInfo = ((await cb.groups()).groups || []).find((g) => g.id === query.get("group")) || null; } catch { groupInfo = null; }
    if (groupInfo) { composer.setGroup(groupInfo); bar(groupInfo.name, ""); }
    else toast("Ce groupe n'existe plus.", { kind: "err" });
  }
  if (query.get("project") && cwd) composer.setProject({ name: query.get("project"), cwd });
  if (query.get("text")) { composer.setText(query.get("text")); setTimeout(() => composer.focus(), 300); }
  if (isNew && query.get("mission")) setTimeout(() => cwd ? startSheet({ cwd, goal: composer.getText().trim(), onStarted: openStarted }) : toast("Choisissez d'abord le projet, puis ouvrez le menu › Mission autonome.", { ms: 6000 }), 400);
  if (agentQ) { agentInfo = { slug: agentQ.slug, name: agentQ.name, avatar: null }; bar(agentQ.name, ""); }
  if (agentQ && isNew && !cwd) {   // dossier de l'agent (créé au besoin) : la session reprend sa personnalité, ses skills et son dossier
    try { const st = await cb.homeStart(agentQ.slug); cwd = st.cwd; composer.setProject({ name: agentQ.name, cwd }); }
    catch (e) { toast(`Dossier de l'agent indisponible : ${e.message}`, { kind: "err" }); }
  }
  // une demande d'appel ne vaut qu'une fois : recharger ou revenir en arrière ne doit pas le relancer
  if (query.get("appel")) {
    const rest = new URLSearchParams(query); ["appel", "dehors", "t"].forEach((k) => rest.delete(k));
    history.replaceState(null, "", `#/chat/${sid ? encodeURIComponent(sid) : "new"}${rest.size ? "?" + rest : ""}`);
  }
  if (query.get("dehors")) setTimeout(async () => { const c = await openCall(); c?.out(query.get("dehors") === "note" ? "note" : ""); }, 450);   // tuile, raccourci, Ctrl+Alt+C (2.27)
  else if (query.get("appel")) setTimeout(() => composer.el.querySelector("#call")?.click(), 450);   // « Appeler » depuis une fiche d'agent

  // ---------- historique
  let seen = 0, syncing = false, sendGen = 0, sending = false, ownTurn = false; const shownRuns = new Set();
  let lastUser = null;
  function paintItem(it) { past = true; try { paintPast(it); } finally { past = false; } }
  function paintPast(it) {
    if (it.role === "user" && it.kind === "image") {   // image collée dans l'app Claude : vignette dans la bulle de Monsieur
      if (!lastUser || lastUser._ts !== it.ts) { lastUser = userMsg("", it.ts); lastUser._ts = it.ts; lastUser._imgs = []; lastUser._text = false; turn = null; }
      lastUser._imgs.push(item({ url: sessImgURL(sid, it.ref), name: `image-${lastUser._imgs.length + 1}.png`, dims: it.dims }));
      $(".att-block", lastUser)?.remove(); const ab = attachBlock(lastUser._imgs); if (ab) lastUser.insertBefore(ab, $(".bubble", lastUser));
      return;
    }
    if (it.role === "user" && it.kind === "text") {
      if (lastUser && lastUser._ts === it.ts && !lastUser._text && lastUser._imgs?.length) {   // texte du même message, après ses images
        const said = splitQuotes(shown(it.text));
        lastUser._text = true; $(".bubble", lastUser).innerHTML = md(said.rest);
        if (said.quotes.length) lastUser.insertBefore(quoteCards(said.quotes, goTo), $(".bubble", lastUser));
        turn = null; return;
      }
      lastUser = userMsg(it.text, it.ts); lastUser._ts = it.ts; lastUser._imgs = []; lastUser._text = true; turn = null;
    }
    else if (it.kind === "compact") { thread.append(el(`<p class="compact-mark"><span>Contexte résumé par Claude Code, la conversation continue</span></p>`)); turn = null; lastUser = null; }
    else if (it.kind === "thinking") addThinking(it.text);
    else if (it.kind === "text") { const d = addText(it.text); if (it.ts) d.dataset.ts = it.ts; }
    else if (it.kind === "agent_end") deck.end({ id: it.for, status: it.status, result: it.text, tools: it.tools, tokens: it.tokens, ms: it.ms });
    else if (it.kind === "tool") { addTool(it.tool, it.text, false, it.id, it.ts); if (it.files?.length) addShared(it.files, it.caption); }
    else if (it.kind === "tool_result") toolResult(it.text, { id: it.for, imgs: it.imgs, dims: it.dims, agent: it.agent, tools: it.tools, tokens: it.tokens, ms: it.ms });
    else if (it.kind === "agent_reply") addAgentReply(it);
  }
  // Rafraîchissement incrémental : la conversation continuée ailleurs (PC, autre appareil) arrive ici sans tout recharger.
  async function syncNew({ paint = true, wait = false } = {}) {
    if (syncing || run || sending || readOnly || !sid || sid === "new" || document.visibilityState !== "visible") return;
    syncing = true;
    try {
      const gen0 = sendGen;
      if (ownTurn) { paint = false; wait = false; }   // le tour qui vient de finir est déjà à l'écran : on avance seulement le compteur
      const h = await api.sessionAfter(sid, seen, wait);
      if (run || sending || !thread.isConnected || gen0 !== sendGen) return;   // un tour est parti pendant l'attente : ce tour s'affiche déjà lui-même
      if (h.offset === 0 && (h.total ?? 0) < seen) { seen = h.total ?? 0; return; }   // historique compacté : on garde l'affichage
      if (paint && h.items?.length) {
        turn = null; for (const it of h.items) paintItem(it); turn = null;
        if (!h.active) deck.settle();
        down();
      }
      if (h.total != null) { seen = h.total; ownTurn = false; }
      if (h.plan) todo.set(h.plan);
      extLive(!!h.active && !h.running);
      if (paint && h.running && !run && !shownRuns.has(h.running.id)) { userMsg(h.running.message, new Date(h.running.started * 1000).toISOString()); turn = null; newTurn(); attach(h.running.id, 0); }
    } catch { /* hors ligne : on réessaiera */ } finally { syncing = false; }
  }
  // Direct : le serveur garde la requête ouverte jusqu'au prochain message écrit par l'app Claude (ou 25 s), puis on relance.
  let alive = true, extEl = null;
  function extLive(on) {
    if (on && !extEl) { extEl = el(`<p class="ext-live" role="status"><span class="wb-orb" aria-hidden="true"><i></i><i></i><i></i></span><span>Claude travaille en direct sur le PC</span></p>`); }
    if (on) thread.append(extEl); else if (extEl) { extEl.remove(); extEl = null; }
  }
  (async () => {
    await new Promise((r) => setTimeout(r, 1500));
    while (alive) {
      if (run || sending || readOnly || !sid || sid === "new" || document.visibilityState !== "visible") { await new Promise((r) => setTimeout(r, 2500)); continue; }
      const t0w = Date.now(); await syncNew({ wait: true });
      await new Promise((r) => setTimeout(r, Date.now() - t0w < 1500 ? 2500 : 300));   // erreur ou réponse immédiate : on souffle
    }
  })();
  const syncTimer = 0;
  const onVis = () => { if (document.visibilityState === "visible") syncNew(); };
  document.addEventListener("visibilitychange", onVis);
  if (isNew) {
    thread.innerHTML = groupInfo ? `<div class="chat-empty">${stackAvatars(groupInfo.members, 56)}<h2 class="display">${esc(groupInfo.name)}</h2>
      <p>Écrivez au groupe : les agents concernés répondent. Tapez @ pour désigner l'un d'eux, ou @tous.</p>
      <div class="sugg">${["@tous Où en est chacun ?", "Proposez un plan, chacun sa partie"].map((s) => `<button type="button" class="chip sugg-b">${s}</button>`).join("")}</div></div>` : agentQ ? `<div class="chat-empty"><h2 class="display">Une demande pour <em>${esc(agentQ.name)}</em> ?</h2>
      <p>L'agent travaille dans son dossier sur votre PC, avec sa personnalité, ses skills et sa mémoire. Vous gardez la main sur chaque permission.</p>
      <div class="sugg">${["Fais le point sur où on en est", "Reprends la dernière tâche", "Qu'est-ce que tu peux faire pour moi ?"].map((s) => `<button type="button" class="chip sugg-b">${s}</button>`).join("")}</div></div>` : `<div class="chat-empty">${mascotSVG({ size: 88, cls: "idle" })}<h2 class="display">Qu'est-ce qu'on <em>construit</em> ?</h2>
      <p>Claude Code travaille sur votre PC. Vous gardez la main sur chaque permission.</p>
      <div class="sugg">${["Lance les tests et corrige ce qui casse", "Résume les changements depuis hier", "Ajoute un mode sombre à l'app", "Explique-moi ce dossier"].map((s) => `<button type="button" class="chip sugg-b">${s}</button>`).join("")}</div></div>`;
    $$(".sugg-b", thread).forEach((b) => b.onclick = () => { composer.setText(b.textContent); composer.focus(); });
    if (query.get("dictee")) setTimeout(() => composer.dictate(), 400);
    // demande écrite sur le Tableau : elle part tout de suite, une seule fois (un agent a son dossier ; sans agent, on choisit le projet).
    if (query.get("send") === "1" && query.get("text")) {
      const text = query.get("text"), q2 = new URLSearchParams(query); q2.delete("send"); q2.delete("text"); q2.delete("loc");
      const qs = q2.toString(); history.replaceState(null, "", `#/chat/new${qs ? "?" + qs : ""}`);
      if (query.get("loc") === "1") await composer.shareLocation();
      composer.setText(""); composer.sendText(text);
    }
  } else {
    try {
      // L'ancienne version gardée sur le téléphone s'affiche tout de suite ; celle du PC (réseau, jamais le cache) la remplace
      // dès qu'elle arrive si elle diffère. Avant 2.13, le cache seul était peint : les derniers messages manquaient au retour dans un fil.
      const sig = (x) => JSON.stringify([x.total, x.items.length, x.items.slice(-2), x.running ? x.running.id : null, x.session?.title]);
      const cached = await api.sessionPeek(sid).catch(() => null);
      if (cached && cached.session) { paintHist(cached); requestAnimationFrame(() => down(true)); }
      let h;
      try { h = await api.session(sid, { fresh: true }); }
      catch (e) { if (!cached || !cached.session) throw e; h = { ...cached, running: null }; toast("Hors ligne : dernière version connue de la conversation."); }
      if (!cached || !cached.session) paintHist(h);
      else if (sig(cached) !== sig(h)) {   // repeint pendant la lecture : la place est gardée
        const was = stick, keep = cs.scrollTop; paintHist(h);
        if (was) down(true); else { cs.scrollTop = keep; lastTop = keep; follow(false); }
      }
      function paintHist(h) {
      session = h.session; readOnly = !!session.read_only; cwd = session.cwd;
      if (session.group) { groupInfo = session.group; composer.setGroup(session.group); }
      if (session.agent) { agentInfo = session.agent; composer.lockAgent(session.agent); }
      bar(session.title, (session.cwd || "").split(/[\\/]/).filter(Boolean).pop());
      thread.innerHTML = "";
      if (readOnly) thread.append(el(`<p class="ro-banner">${icon("lock")}<span>Projet protégé : lecture seule. Aucun tour ne peut y être lancé.</span></p>`));
      if (session.ephemeral) {
        const left = Math.max(1, Math.round((session.ephemeral.expires * 1000 - Date.now()) / 60000));
        const bn = el(`<p class="ro-banner eph-banner">${icon("clock")}<span>Conversation éphémère : effacée après ${session.ephemeral.ttl_min} min sans activité (encore ~${left} min).</span><button type="button" class="btn small ghost">Garder</button></p>`);
        bn.querySelector("button").onclick = async () => { haptic(8); try { await api.ephKeep(sid); bn.remove(); toast("Conversation gardée."); } catch (e) { toast(e.message, { kind: "err" }); } };
        thread.append(bn);
      }
      turn = null;
      for (const it of h.items) paintItem(it);
      turn = null; seen = h.total ?? h.items.length; todo.set(h.plan);
      if (h.running || !h.active) deck.settle();   // agents d'un tour terminé : plus personne derrière
      setModel(h.model);
      }
      if (readOnly) { composer.el.remove(); }
      loadFlags().then(() => {
        const f = flagsOf(sid); convStyle = f.style || convStyle; if (f.unread) setFlags(sid, { unread: false }).catch(() => {});
        const sp = savedPrefs(sid); if (sp && !prefsTouched && alive) composer.setPrefs(sp);   // réglé depuis un autre appareil entre-temps
      });
      cb.suggestions(sid).then((d) => { if (thread.isConnected) for (const x of d.suggestions || []) if (x.status === "pending" && !thread.querySelector(`[data-sugg="${x.id}"]`)) thread.append(suggestCard(x)); }).catch(() => {});
      if (cwd) cb.codeTurns(cwd, sid).then((d) => {
        if (!d.turns.length || !thread.isConnected) return;
        const fs = new Set(d.turns.flatMap((t) => t.files.map((f) => f.file)));
        const c = el(`<button type="button" class="cd-turn cd-turn-all">${icon("terminal")}<span><b>${fs.size} fichier${fs.size > 1 ? "s" : ""} modifié${fs.size > 1 ? "s" : ""} dans cette conversation</b><small>${d.turns.length} tour${d.turns.length > 1 ? "s" : ""} · voir, annuler ou commenter</small></span>${icon("chev")}</button>`);
        c.onclick = turnsSheet; thread.append(c);
      }).catch(() => {});
      // Tour encore en cours : le serveur a retiré de l'historique ce que ce tour a déjà écrit (h.running) ;
      // on rejoue son flux depuis 0, une seule fois, sous le message de Monsieur → aucun doublon.
      if (h.running) {
        userMsg(h.running.message, new Date(h.running.started * 1000).toISOString()); turn = null; newTurn();
        foot.model = h.running.model || ""; foot.effort = h.running.effort || ""; setModel(foot.model);
        if (!state.runs.some((r) => r.id === h.running.id)) set({ runs: [...state.runs, { id: h.running.id, session_id: sid, cwd, title: session.title }] });
        attach(h.running.id, 0);
      }
    } catch (e) {
      thread.innerHTML = `<p class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}</span></p>`;
    }
    requestAnimationFrame(() => down());
  }
  // boutons d'une réponse (bloc cbui « actions ») : envoyés comme un message de Monsieur
  const onCbSend = (e) => { if (typeof e.detail === "string" && e.detail.trim()) composer.sendText(e.detail); };
  window.addEventListener("cb-send", onCbSend);
  // « Dessin » sur une image du fil : envoyée depuis l'application, elle est remplacée sur le PC ; sinon elle rejoint le message en préparation
  const uploadOf = (it) => it.up || it.q?.upload || (String(it.q?.path || "").match(/remote-uploads[\\/]([0-9a-f]{16})[\\/][^\\/]+$/) || [])[1];
  setDrawHandler(async (it) => {
    const up = /\.(png|jpe?g)$/i.test(it.name) ? uploadOf(it) : null;
    const out = await annotate(it.url, it.name, { sameType: !!up });
    if (!out || !alive) return;
    const attach2 = () => { composer.addFiles([out]); composer.focus(); };
    if (!up) { attach2(); toast("Image annotée ajoutée à votre message."); return; }
    const data = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => ko(r.error); r.readAsDataURL(out); });
    await api.uploadReplace(up, data);
    const old = new URL(it.url, location.href).href, fresh = URL.createObjectURL(out);
    try { for (const name of await caches.keys()) if (name.startsWith("cbr-media")) await (await caches.open(name)).delete(old); await fetch(old, { cache: "reload", credentials: "same-origin" }); } catch { /* blob: ou pas de cache */ }
    $$("img", thread).forEach((img) => { if (img.src === old) img.src = fresh; });
    it.url = fresh; haptic([8, 30, 8]);
    toast("Image remplacée par l'image annotée.", { action: "L'envoyer à Claude", onAction: attach2, ms: 7000 });
  });
  const queueTimer = setInterval(() => { if (alive && waiting.length && document.visibilityState === "visible") refreshQueue(); }, 4000);
  refreshQueue();
  return { leave: () => { alive = false; deck.stop(); dropQuotes(); setDrawHandler(null); speaker?.stop(); clearInterval(queueTimer); msn.stop(); composer.leave(); closeStream && closeStream(); clearInterval(syncTimer); document.removeEventListener("visibilitychange", onVis); window.removeEventListener("cb-send", onCbSend); window.removeEventListener("cb-outbox-sent", onOutbox); } };
}
