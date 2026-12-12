// Menu d'une conversation (2.24), comme celui de l'application Claude, rangé pour tenir sur un téléphone :
// les cinq gestes courants en haut, puis ce qui concerne la conversation, ses réglages, et ce qui l'emmène ailleurs.
import { locale } from "./i18n.js";
import { api, cfg, exportURL } from "./api.js";
import { state } from "./state.js";
import { $, $$, el, esc, toast, haptic, sheet, confirmSheet, settings, setSetting } from "./ui.js";
import { icon } from "./icons.js";
import { loadFlags, setFlags, flagsOf } from "./convflags.js";
import { openArtefact } from "./artifacts.js";

const STYLES = [["", "Normal"], ["Explanatory", "Explicatif"], ["Learning", "Apprentissage"]];
const AWAKE = [[0, "Non"], [60, "1 h"], [240, "4 h"]];

const row = (k, ic, title, sub = "", href = "") => href
  ? `<li><a class="set-row" href="${href}"><span class="set-ic">${icon(ic)}</span><span class="set-main"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span></a></li>`
  : `<li><button type="button" class="set-row" data-k="${k}"><span class="set-ic">${icon(ic)}</span><span class="set-main"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span></button></li>`;
const seg = (name, label, opts, cur) => `<li class="cm-seg"><span id="cm-${name}">${label}</span><div class="seg" role="radiogroup" aria-labelledby="cm-${name}">${opts.map(([v, l]) =>
  `<button type="button" role="radio" data-seg="${name}" data-v="${v}" aria-checked="${String(v) === String(cur)}" class="${String(v) === String(cur) ? "on" : ""}">${l}</button>`).join("")}</div></li>`;

/** Partager (téléphone) ou enregistrer (PC) la conversation en Markdown. */
async function shareConversation(sid, pc) {
  const d = await api.hub.exportConv(sid, pc);
  try { if (window.CBNative && CBNative.shareFile) { CBNative.shareFile(exportURL(sid, pc), d.name); return; } } catch { /* repli navigateur */ }
  const file = new File([d.markdown], d.name, { type: "text/markdown" });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: d.name }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const u = URL.createObjectURL(file); const a = document.createElement("a"); a.href = u; a.download = d.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
  toast("Fichier enregistré : " + d.name);
}

function sectionSheet(sid, sections, current, done) {
  const body = el(`<div><ul class="pick-list">${["", ...sections].map((s) => `<li><button type="button" class="pick ${s === current ? "on" : ""}" data-s="${esc(s)}"><span class="pick-main"><b>${s ? esc(s) : "Aucune section"}</b></span></button></li>`).join("")}</ul>
    <form class="form"><label class="fld"><span>Nouvelle section</span><input maxlength="40" placeholder="Ex. Minecraft"></label><button class="btn primary block" type="submit">${icon("check")}Créer et ranger ici</button></form></div>`);
  const sh = sheet({ title: "Ranger dans une section", body });
  const go = async (s) => { try { await setFlags(sid, { section: s }); haptic(8); sh.close(); toast(s ? `Rangée dans « ${s} ».` : "Sortie de sa section."); done && done(); } catch (e) { toast(e.message, { kind: "err" }); } };
  $$("[data-s]", body).forEach((b) => (b.onclick = () => go(b.dataset.s)));
  $("form", body).onsubmit = (e) => { e.preventDefault(); const v = $("input", body).value.trim(); if (v) go(v); };
}

/** ctx : { sid, session, agent, cwd, usage, rename, find, forfait, guest, shareAgent, fork, restyle, lastText } */
export async function convMenu(ctx) {
  const { sid, agent: a, cwd } = ctx;
  const proj = (cwd || "").split(/[\\/]/).filter(Boolean).pop() || "";
  const pc = cfg.pc || state.me?.pc || "";
  const live = api.mode === "live";
  const F = sid ? await loadFlags() : { sections: [] };
  const f = sid ? flagsOf(sid) : {};
  const quick = (k, ic, label, on = false) => `<button type="button" class="cm-q${on ? " on" : ""}" data-k="${k}" aria-pressed="${on}">${icon(ic)}<span>${label}</span></button>`;
  const body = el(`<div class="cm">
    ${sid ? `<div class="cm-quick" role="toolbar" aria-label="Actions rapides">${quick("pin", "pin", f.pinned ? "Épinglée" : "Épingler", !!f.pinned)}${quick("rename", "pencil", "Renommer")}${quick("fork", "copy", "Dupliquer")}${quick("export", "share", "Partager")}${quick("archive", "archive", f.archived ? "Désarchiver" : "Archiver", !!f.archived)}</div>` : ""}
    <ul class="set-list">
      ${a ? row("", "agent", "Voir le profil", "Réglages, instructions, skills de " + esc(a.name), `#/agent/${encodeURIComponent(a.slug)}`) : ""}
      ${a ? row("", "plus", "Nouvelle conversation", "avec " + esc(a.name), `#/chat/new?${new URLSearchParams({ agent: a.slug, agentName: a.name })}`) : ""}
      ${cwd && live ? row("mission", "bolt", "Mission autonome…", "Claude travaille seul pendant des heures, puis vérifie") : ""}
      ${sid ? row("find", "search", "Rechercher dans la conversation") : ""}
      ${sid && live ? row("arts", "layers", "Artefacts", "Les pages publiées ici") : ""}
      ${cwd ? row("", "folder", "Fichiers", esc(proj), `#/fichiers?cwd=${encodeURIComponent(cwd)}&name=${encodeURIComponent(proj)}`) : ""}
      ${cwd ? row("", "terminal", "Espace Code", "Changements, terminal, branches", `#/code?cwd=${encodeURIComponent(cwd)}&name=${encodeURIComponent(proj)}`) : ""}
      ${row("ctx", "gauge", "Forfait et contexte", "Utilisation " + esc(ctx.usage || "") + " · /compact")}
    </ul>
    <ul class="set-list">
      ${sid && live ? seg("style", "Style de réponse", STYLES, f.style || "") : ""}
      ${seg("view", "Affichage", [["min", "Compact"], ["full", "Détaillé"]], settings.minimal !== false ? "min" : "full")}
      ${live ? seg("awake", `Garder ${esc(pc)} éveillé`, AWAKE, -1) : ""}
      ${sid ? row("section", "layers", "Ranger dans une section", f.section ? "Dans « " + esc(f.section) + " »" : "") : ""}
      ${sid ? row("unread", "bell", "Marquer comme non lue") : ""}
    </ul>
    <ul class="set-list">
      ${cwd && live ? row("cloud", "globe", "Continuer dans le cloud", "Une nouvelle tâche chez Anthropic, sur le dépôt de ce projet") : ""}
      <li data-mirror hidden></li>
      ${sid ? row("guest", "eye", "Inviter en lecture seule", "Un lien à durée limitée") : ""}
      ${a ? row("shareAgent", "share", "Partager comme modèle…", "Exporter l'agent, sans secrets") : ""}
      ${sid && live ? row("trash", "trash", "Mettre à la corbeille", "Récupérable, rien n'est effacé") : ""}
    </ul></div>`);
  const sh = sheet({ title: a ? a.name : (ctx.session?.title || "Conversation"), sub: pc ? `Tourne sur ${pc}` : "", body });
  const on = (k, fn) => { const x = body.querySelector(`[data-k="${k}"]`); if (x) x.onclick = async () => { haptic(6); try { await fn(x); } catch (e) { if (e.name !== "AbortError") toast(e.message, { kind: "err" }); } }; };
  const close = (fn) => () => { sh.close(); return fn(); };
  on("find", close(ctx.find)); on("mission", close(ctx.mission)); on("ctx", close(ctx.forfait)); on("rename", close(ctx.rename)); on("guest", close(ctx.guest));
  on("fork", close(ctx.fork)); on("shareAgent", close(ctx.shareAgent));
  on("pin", close(async () => { await setFlags(sid, { pinned: !f.pinned }); toast(f.pinned ? "Désépinglée." : "Épinglée."); }));
  on("archive", close(async () => {
    await setFlags(sid, { archived: !f.archived });
    toast(f.archived ? "Désarchivée." : "Archivée.", { action: "Annuler", onAction: () => setFlags(sid, { archived: !!f.archived }) });
    if (!f.archived) location.hash = "#/conversations";
  }));
  on("export", close(() => shareConversation(sid, pc)));
  on("section", close(() => sectionSheet(sid, F.sections, f.section || "")));
  on("unread", close(async () => { await setFlags(sid, { unread: true }); location.hash = "#/conversations"; }));
  on("cloud", close(() => {
    const task = `Reprends ce travail : ${ctx.session?.title || ""}${ctx.lastText ? "\nDernière demande : " + ctx.lastText.slice(0, 600) : ""}`;
    location.hash = `#/cloud?${new URLSearchParams({ cwd, task })}`;
  }));
  on("arts", close(async () => {
    const d = await api.hub.artifacts(sid);
    if (!d.artifacts.length) return toast("Aucun artefact publié dans cette conversation.");
    if (d.artifacts.length === 1) return openArtefact(d.artifacts[0]);
    const list = el(`<ul class="set-list">${d.artifacts.map((x, i) => `<li><button type="button" class="set-row" data-i="${i}"><span class="set-ic">${icon("layers")}</span><span class="set-main"><b>${esc(x.title)}</b><small>${esc(x.description || "")}</small></span>${icon("chev")}</button></li>`).join("")}</ul>`);
    const s2 = sheet({ title: "Artefacts de cette conversation", body: list });
    $$("[data-i]", list).forEach((b) => (b.onclick = () => { s2.close(); openArtefact(d.artifacts[+b.dataset.i]); }));
  }));
  on("trash", close(async () => {
    if (!(await confirmSheet({ title: "Mettre à la corbeille ?", text: "La conversation quitte la liste et Claude Code. Vous pourrez la restaurer depuis Conversations › Corbeille.", ok: "Mettre à la corbeille", danger: true }))) return;
    await api.hub.trash(sid, pc);
    toast("Conversation à la corbeille.", { ms: 8000, action: "Annuler", onAction: () => api.hub.restore(sid, pc).then(() => (location.hash = "#/chat/" + encodeURIComponent(sid))) });
    location.hash = "#/conversations";
  }));

  const mark = (name, v) => $$(`[data-seg="${name}"]`, body).forEach((x) => { const sel = x.dataset.v === String(v); x.classList.toggle("on", sel); x.setAttribute("aria-checked", sel); });
  $$("[data-seg]", body).forEach((b) => (b.onclick = async () => {
    haptic(6);
    const { seg: name, v } = b.dataset;
    try {
      if (name === "style") { await setFlags(sid, { style: v }); mark(name, v); ctx.restyle(v); toast(v ? "Le prochain message sera dans ce style." : "Style normal."); }
      else if (name === "view") { setSetting("minimal", v === "min"); sh.close(); dispatchEvent(new HashChangeEvent("hashchange")); }
      else { const r = await api.hub.awakeSet(+v, pc); mark(name, v); toast(r.until ? `${pc} ne se mettra pas en veille avant ${new Date(r.until * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}.` : "Veille normale rétablie."); }
    } catch (e) { toast(e.message, { kind: "err" }); }
  }));
  if (live) api.hub.awake(pc).then((r) => {
    if (!r.available) return body.querySelector("#cm-awake")?.closest("li").remove();
    if (!r.until) mark("awake", 0);
    else $("#cm-awake", body).textContent = `${pc} éveillé jusqu'à ${new Date(r.until * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}`;
  }).catch(() => body.querySelector("#cm-awake")?.closest("li").remove());
  // si l'application Claude de ce PC montre cette conversation sur claude.ai, on propose de l'y ouvrir
  if (sid && live) api.hub.cloud().then((c) => {
    const m = c.mirrored.find((x) => x.session === sid);
    const li = body.querySelector("[data-mirror]");
    if (!m || !li) return;
    li.hidden = false;
    li.innerHTML = `<a class="set-row" href="${esc(m.url)}" target="_blank" rel="noopener"><span class="set-ic">${icon("globe")}</span><span class="set-main"><b>Ouvrir sur claude.ai</b><small>Reflétée par l'application Claude</small></span></a>`;
  }).catch(() => {});
}
