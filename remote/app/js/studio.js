// Studio d'agents : créer, modifier tout l'agent, versions et retour arrière, essai à blanc, évaluations,
// export / import JSON, dupliquer, corbeille. Tout passe par /api/studio/* (versionné et réversible côté serveur).
import { $, $$, el, esc, toast, haptic, sheet, confirmSheet } from "./ui.js";
import { icon } from "./icons.js";
import { md } from "./md.js";
import { cb } from "./claudy/api.js";
import { agentAvatar } from "./avatar.js";

export const SHAPES = ["blob", "drop", "star", "round", "cloud", "leaf", "hex", "heart", "squircle"];
export const PALETTE = ["#D97757", "#E0A33A", "#7C9A3D", "#1FA58C", "#4FB3D9", "#3B82F6", "#8B5CF6", "#E05D7A", "#F2E9DD", "#6B6158"];
export const MODEL_NAMES = { inherit: "Comme la conversation", sonnet: "Sonnet", opus: "Opus", haiku: "Haiku", fable: "Fable" };
export const EFFORT_NAMES = { low: "Bas", medium: "Moyen", high: "Haut", xhigh: "Très haut", max: "Max" };
const MODE_NAMES = { default: "Demande", acceptEdits: "Modifie seul", plan: "Plan (lecture)" };
// droits de l'agent (2.20) : appliqués par le PC à chaque demande, la liste rouge reste toujours demandée
const POLICIES = { "": "Comme les réglages", ask: "Toujours demander", read: "Lecture seule", auto: "Autonome" };
const POLICY_HELP = { "": "Suit « Tout autoriser » et vos règles « Toujours ».", ask: "Vous demande chaque action qui modifie, même si « Tout autoriser » est actif.",
  read: "Lit et cherche. Ne peut ni écrire, ni lancer de commande, ni agir dans vos connecteurs.", auto: "Agit sans demander, sauf la liste rouge (redémarrage, push, droits admin…)." };
const TOOL_NAMES = { Read: "Lire", Grep: "Chercher", Glob: "Lister", Edit: "Modifier", Write: "Écrire", Bash: "Commandes", WebFetch: "Lire le web",
  WebSearch: "Chercher sur le web", Task: "Sous-agents", TodoWrite: "Liste de tâches", NotebookEdit: "Notebooks" };

let META = null;
async function meta() { if (!META) META = await cb.studioMeta().catch(() => ({ models: Object.keys(MODEL_NAMES), efforts: Object.keys(EFFORT_NAMES), modes: Object.keys(MODE_NAMES), tools: Object.keys(TOOL_NAMES), folders: [] })); return META; }
const when = (vid) => { const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(vid || ""); return m ? `${m[3]}/${m[2]} ${m[4]}:${m[5]}` : vid; };
const segHTML = (name, opts, cur, names) => `<div class="seg st-seg" role="radiogroup" data-seg="${name}">${opts.map((o) =>
  `<button type="button" role="radio" aria-checked="${o === cur}" class="${o === cur ? "on" : ""}" data-v="${esc(o)}">${esc(names[o] || o)}</button>`).join("")}</div>`;
function bindSeg(root, state) {
  $$("[data-seg]", root).forEach((g) => $$("button", g).forEach((b) => (b.onclick = () => {
    state[g.dataset.seg] = b.dataset.v; haptic(4);
    $$("button", g).forEach((x) => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-checked", on); });
  })));
}

// ---------------------------------------------------------------- avatar (forme + couleur + emoji)
function avatarPicker(st, onChange) {
  const box = el(`<div class="st-av"><div class="st-av-prev"></div><div class="st-av-col">
      <div class="st-av-row" role="radiogroup" aria-label="Forme">${SHAPES.map((s) => `<button type="button" class="st-av-o" data-shape="${s}" aria-label="Forme ${s}"></button>`).join("")}</div>
      <div class="st-av-row" role="radiogroup" aria-label="Couleur">${PALETTE.map((c) => `<button type="button" class="st-av-o" data-col="${c}" aria-label="Couleur ${c}"></button>`).join("")}</div>
      <label class="st-emo"><span>Emoji (facultatif)</span><input class="input" maxlength="4" placeholder="ex. 📈" value="${esc(st.avatar || "")}"></label></div></div>`);
  const paint = () => {
    $(".st-av-prev", box).innerHTML = agentAvatar({ shape: st.avatar_shape, color: st.avatar_color, emoji: st.avatar || undefined }, 72, { label: "Aperçu" });
    $$("[data-shape]", box).forEach((b) => { b.innerHTML = agentAvatar({ shape: b.dataset.shape, color: st.avatar_color }, 34); b.classList.toggle("on", b.dataset.shape === st.avatar_shape); b.setAttribute("aria-checked", b.dataset.shape === st.avatar_shape); });
    $$("[data-col]", box).forEach((b) => { b.innerHTML = agentAvatar({ shape: "round", color: b.dataset.col }, 28); b.classList.toggle("on", b.dataset.col === st.avatar_color); b.setAttribute("aria-checked", b.dataset.col === st.avatar_color); });
    onChange && onChange();
  };
  $$("[data-shape]", box).forEach((b) => (b.onclick = () => { st.avatar_shape = b.dataset.shape; haptic(4); paint(); }));
  $$("[data-col]", box).forEach((b) => (b.onclick = () => { st.avatar_color = b.dataset.col; haptic(4); paint(); }));
  $("input", box).oninput = (e) => { st.avatar = e.target.value.trim(); paint(); };
  paint();
  return box;
}

// ---------------------------------------------------------------- modifier tout l'agent
export async function editSheet(slug, { onSaved } = {}) {
  let a, m;
  try { [a, m] = await Promise.all([cb.studioGet(slug), meta()]); } catch (e) { toast(e.message, { kind: "err" }); return; }
  const st = { model: a.model || "sonnet", effort: a.effort || "medium", permission_mode: a.permission_mode || "default",
    avatar_shape: a.avatar_shape || SHAPES[0], avatar_color: a.avatar_color || PALETTE[0], avatar: a.avatar && a.avatar.length <= 4 ? a.avatar : "",
    tools: new Set(a.tools || []), enabled: a.enabled !== false, policy: a.policy || "" };
  const av0 = st.avatar;
  const body = el(`<form class="form st-form" novalidate>
      <div class="fld"><span>Avatar</span></div>
      <label class="fld"><span>Nom</span><input name="name" required maxlength="60" value="${esc(a.name || "")}"></label>
      <label class="fld"><span>Rôle (ce qu'il fait, visible dans la liste)</span><textarea name="purpose" rows="3" maxlength="600">${esc(a.purpose || "")}</textarea></label>
      <label class="fld"><span>Section</span><input name="folder" maxlength="40" list="st-folders" value="${esc(a.folder || "")}"><datalist id="st-folders">${(m.folders || []).map((f) => `<option value="${esc(f.path)}">`).join("")}</datalist></label>
      <div class="fld"><span>Modèle</span>${segHTML("model", m.models || [], st.model, MODEL_NAMES)}</div>
      <div class="fld"><span>Effort de réflexion</span>${segHTML("effort", m.efforts || [], st.effort, EFFORT_NAMES)}</div>
      <div class="fld"><span>Permissions</span>${segHTML("permission_mode", m.modes || [], st.permission_mode, MODE_NAMES)}</div>
      <label class="fld"><span>Droits de cet agent</span><select class="input" name="policy">${Object.entries(POLICIES).map(([v, n]) => `<option value="${v}"${v === st.policy ? " selected" : ""}>${n}</option>`).join("")}</select>
        <small class="st-hint" data-policy-help>${POLICY_HELP[st.policy]}</small></label>
      <div class="fld"><span>Outils autorisés <small class="st-hint">(aucun coché = tous les outils)</small></span>
        <div class="st-tools">${(m.tools || []).map((t) => `<button type="button" class="chip ${st.tools.has(t) ? "on" : ""}" aria-pressed="${st.tools.has(t)}" data-tool="${t}">${esc(TOOL_NAMES[t] || t)}</button>`).join("")}</div></div>
      <button type="button" class="set-row card st-en" role="switch" aria-checked="${st.enabled}"><span class="set-main"><b>Agent actif</b><small>Désactivé : il n'est plus proposé ni appelé par les autres agents</small></span><span class="switch ${st.enabled ? "on" : ""}"><i></i></span></button>
      <div class="sheet-acts"><button type="submit" class="btn primary">${icon("check")}Enregistrer</button></div>
      <p class="sheet-note">Chaque enregistrement crée une version : retour arrière possible depuis « Versions ».</p></form>`);
  body.querySelector(".fld").after(avatarPicker(st));
  bindSeg(body, st);
  $("[name=policy]", body).onchange = (e) => { st.policy = e.target.value; $("[data-policy-help]", body).textContent = POLICY_HELP[st.policy]; };
  $$("[data-tool]", body).forEach((b) => (b.onclick = () => { const t = b.dataset.tool; st.tools.has(t) ? st.tools.delete(t) : st.tools.add(t); b.classList.toggle("on"); b.setAttribute("aria-pressed", st.tools.has(t)); haptic(4); }));
  $(".st-en", body).onclick = (e) => { st.enabled = !st.enabled; e.currentTarget.setAttribute("aria-checked", st.enabled); $(".switch", e.currentTarget).classList.toggle("on", st.enabled); };
  const sh = sheet({ title: "Modifier " + a.name, sub: "Studio d'agents", body });
  body.onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(body);
    if (!String(f.get("name") || "").trim()) { toast("Le nom est obligatoire.", { kind: "err" }); return; }
    const patch = { name: f.get("name").trim(), purpose: (f.get("purpose") || "").trim(), folder: (f.get("folder") || "").trim(), model: st.model, effort: st.effort,
      permission_mode: st.permission_mode, avatar_shape: st.avatar_shape, avatar_color: st.avatar_color, ...(st.avatar !== av0 ? { avatar: st.avatar || "" } : {}),
      tools: [...st.tools], enabled: st.enabled, policy: st.policy, why: "réglages modifiés depuis l'app" };
    try { const r = await cb.agentUpdate(slug, patch); haptic(10); toast("Agent enregistré."); sh.close(); onSaved && onSaved(r); }
    catch (err) { toast(err.message, { kind: "err" }); }
  };
}

// ---------------------------------------------------------------- versions
export async function versionsSheet(slug, { onRestored } = {}) {
  let a; try { a = await cb.studioGet(slug); } catch (e) { toast(e.message, { kind: "err" }); return; }
  const vs = a.versions || [];
  const body = el(`<div><p class="note">Chaque modification garde la version d'avant. Revenir à une version garde aussi la version actuelle : rien n'est perdu.</p>
    ${vs.length ? `<ul class="set-list">${vs.map((v) => `<li class="set-row static"><span class="set-ic">${icon("clock")}</span><span class="set-main"><b>${esc(when(v.id))}</b><small>${esc(v.why || "modification")}</small></span>
      <button type="button" class="btn small" data-v="${esc(v.id)}">Revenir</button></li>`).join("")}</ul>` : `<p class="ag-empty">Aucune version : l'agent n'a pas encore été modifié.</p>`}</div>`);
  const sh = sheet({ title: "Versions de " + a.name, sub: `${vs.length} version${vs.length > 1 ? "s" : ""}`, body });
  $$("[data-v]", body).forEach((b) => (b.onclick = async () => {
    if (!(await confirmSheet({ title: "Revenir à cette version ?", text: `${a.name} reprend ses réglages et instructions du ${when(b.dataset.v)}. La version actuelle est gardée.`, ok: "Revenir" }))) return;
    try { const r = await cb.studioRestore(slug, b.dataset.v); haptic(10); toast("Version restaurée."); sh.close(); onRestored && onRestored(r); }
    catch (e) { toast(e.message, { kind: "err" }); }
  }));
}

// ---------------------------------------------------------------- essai à blanc
export function trySheet(slug, name) {
  const body = el(`<form class="form"><p class="note">${esc(name)} répond avec ses instructions et ses skills actuels, en lecture seule : aucun fichier modifié, aucune commande, aucune conversation gardée.</p>
    <textarea class="input" name="p" rows="3" maxlength="4000" placeholder="Ex. Présente-toi en deux phrases."></textarea>
    <div class="sheet-acts"><button type="submit" class="btn primary">${icon("play")}Essayer</button></div><div class="st-try-out" aria-live="polite"></div></form>`);
  sheet({ title: "Essayer " + name, sub: "Essai à blanc", body });
  body.onsubmit = async (e) => {
    e.preventDefault(); const p = $("textarea", body).value.trim(); if (!p) return;
    const out = $(".st-try-out", body), btn = $("button[type=submit]", body);
    btn.disabled = true; out.innerHTML = `<p class="note">${icon("spark")} ${esc(name)} réfléchit…</p>`;
    try {
      const r = await cb.studioTry(slug, p);
      out.innerHTML = r.ok ? `<div class="card st-ans"><div class="md">${md(r.answer)}</div><small class="note">${r.secs} s${r.cost_usd != null ? ` · Équiv. API ${(+r.cost_usd).toFixed(3)} $` : ""}${r.model ? " · " + esc(r.model) : ""}</small></div>`
        : `<p class="note" role="alert">Échec : ${esc(r.error || "?")}</p>`;
    } catch (err) { out.innerHTML = `<p class="note" role="alert">${esc(err.message)}</p>`; }
    btn.disabled = false;
  };
}

// ---------------------------------------------------------------- évaluations
export async function evalsSheet(slug) {
  let a; try { a = await cb.studioGet(slug); } catch (e) { toast(e.message, { kind: "err" }); return; }
  let cases = (a.evals || []).map((c) => ({ prompt: c.prompt || "", expect: (c.expect || []).join(" ; ") }));
  const last = a.evals_last;
  const body = el(`<div class="form"><p class="note">Des questions types et ce que la réponse doit contenir. On les relance après chaque changement pour vérifier que ${esc(a.name)} ne régresse pas.</p>
    ${last ? `<p class="st-score">Dernier score : <b>${last.score}%</b> <small>(${esc((last.ts || "").slice(0, 16).replace("T", " "))})</small></p>` : ""}
    <button type="button" class="set-row card st-guard" role="switch" aria-checked="${!!a.eval_guard}"><span class="set-main"><b>Annuler un changement qui fait baisser le score</b><small>Après chaque modification des instructions, les cas sont rejoués (cela consomme du forfait)</small></span><span class="switch ${a.eval_guard ? "on" : ""}" aria-hidden="true"><i></i></span></button>
    <ol class="st-cases"></ol><button type="button" class="btn ghost block" id="st-add">${icon("plus")}Ajouter un cas</button>
    <div class="sheet-acts st-ev-acts"><button type="button" class="btn" id="st-save">${icon("check")}Enregistrer</button><button type="button" class="btn primary" id="st-run">${icon("play")}Lancer</button></div>
    <div class="st-ev-out" aria-live="polite"></div></div>`);
  sheet({ title: "Évaluations de " + a.name, sub: `${cases.length} cas`, body });
  const paint = () => {
    $(".st-cases", body).innerHTML = cases.map((c, i) => `<li class="card st-case"><label class="fld"><span>Question</span><textarea class="input" rows="2" data-i="${i}" data-k="prompt">${esc(c.prompt)}</textarea></label>
      <label class="fld"><span>La réponse doit contenir (motifs séparés par « ; »)</span><input class="input" data-i="${i}" data-k="expect" value="${esc(c.expect)}"></label>
      <button type="button" class="btn ghost small" data-rm="${i}">${icon("trash")}Retirer</button></li>`).join("") || `<li class="note">Aucun cas pour l'instant.</li>`;
    $$("[data-k]", body).forEach((x) => (x.oninput = () => { cases[+x.dataset.i][x.dataset.k] = x.value; }));
    $$("[data-rm]", body).forEach((b) => (b.onclick = () => { cases.splice(+b.dataset.rm, 1); paint(); }));
  };
  paint();
  $(".st-guard", body).onclick = async (e) => {
    const b = e.currentTarget, on = b.getAttribute("aria-checked") !== "true";
    try { await cb.agentUpdate(slug, { eval_guard: on, why: "garde-fou des évaluations" }); b.setAttribute("aria-checked", on); $(".switch", b).classList.toggle("on", on); haptic(6); toast(on ? "Garde-fou activé." : "Garde-fou coupé."); }
    catch (err) { toast(err.message, { kind: "err" }); }
  };
  $("#st-add", body).onclick = () => { cases.push({ prompt: "", expect: "" }); paint(); $$("textarea", body).pop().focus(); };
  const save = async () => {
    const ev = cases.filter((c) => c.prompt.trim()).map((c) => ({ prompt: c.prompt.trim(), expect: c.expect.split(";").map((x) => x.trim()).filter(Boolean) }));
    await cb.studioEvalsSave(slug, ev); return ev;
  };
  $("#st-save", body).onclick = async () => { try { await save(); haptic(8); toast("Évaluations enregistrées."); } catch (e) { toast(e.message, { kind: "err" }); } };
  $("#st-run", body).onclick = async (e) => {
    const out = $(".st-ev-out", body); e.currentTarget.disabled = true;
    try {
      const ev = await save(); if (!ev.length) { toast("Ajoutez au moins un cas."); return; }
      out.innerHTML = `<p class="note">${icon("spark")} ${ev.length} cas en cours (environ ${ev.length * 20} s)…</p>`;
      const r = await cb.studioEvalRun(slug);
      out.innerHTML = `<p class="st-score">Score : <b>${r.score}%</b>${r.regression ? ` <span class="st-bad">en baisse</span>` : ""}</p><ul class="set-list">${(r.cases || []).map((c) => `<li class="set-row static"><span class="set-ic">${icon(c.ok ? "check" : "x")}</span>
        <span class="set-main"><b>${esc(c.prompt)}</b><small>${esc(c.error || c.answer || "")}</small></span><small>${c.secs} s</small></li>`).join("")}</ul>`;
    } catch (err) { out.innerHTML = `<p class="note" role="alert">${esc(err.message)}</p>`; }
    finally { e.currentTarget.disabled = false; }
  };
}

// ---------------------------------------------------------------- export / import
export async function exportAgent(slug, name) {
  const url = new URL(`/api/studio/agent/${encodeURIComponent(slug)}/export?dl=1`, location.href).href;
  const file = `${slug}.claudybot-agent.json`;
  try {
    if (window.CBNative && CBNative.download) { CBNative.download(url, file); toast(`${name} exporté dans Téléchargements.`); return; }
    const d = await cb.studioExport(slug);
    const blob = new Blob([JSON.stringify(d, null, 2)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: file });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    toast(`${name} exporté.`);
  } catch (e) { toast(e.message, { kind: "err" }); }
}

export function importSheet({ onDone } = {}) {
  const body = el(`<form class="form"><p class="note">Un fichier <code>.claudybot-agent.json</code> exporté depuis ClaudyBot (réglages, instructions, skills, évaluations). La mémoire et les conversations ne sont jamais dans le fichier.</p>
    <label class="btn block st-file">${icon("file")}<span>Choisir le fichier…</span><input type="file" accept=".json,application/json" hidden></label>
    <label class="fld"><span>ou collez le contenu</span><textarea class="input mono" rows="6" spellcheck="false" placeholder='{"format": "claudybot-agent-v1", …}'></textarea></label>
    <label class="fld"><span>Section (facultatif)</span><input class="input" name="folder" maxlength="40"></label>
    <div class="sheet-acts"><button type="submit" class="btn primary">${icon("download")}Importer l'agent</button></div></form>`);
  const sh = sheet({ title: "Importer un agent", body });
  $("input[type=file]", body).onchange = async (e) => { const f = e.target.files[0]; if (!f) return; $("textarea", body).value = await f.text(); $(".st-file span", body).textContent = f.name; };
  body.onsubmit = async (e) => {
    e.preventDefault(); let d;
    try { d = JSON.parse($("textarea", body).value); } catch { toast("Ce n'est pas un JSON valide.", { kind: "err" }); return; }
    const folder = new FormData(body).get("folder").trim();
    try { const a = await cb.studioImport(d, folder || undefined); haptic(12); toast(`${a.name} importé.`); sh.close(); onDone && onDone(a); }
    catch (err) { toast(err.message, { kind: "err" }); }
  };
}

// ---------------------------------------------------------------- créer (vierge, depuis un modèle, import)
export async function createSheet({ sections = [], onDone } = {}) {
  const m = await meta();
  const st = { model: "sonnet", effort: "medium", permission_mode: "default", avatar_shape: SHAPES[Math.floor(Math.random() * SHAPES.length)], avatar_color: PALETTE[Math.floor(Math.random() * 8)], avatar: "" };
  const body = el(`<div><div class="seg st-tabs" role="tablist"><button type="button" class="on" data-tab="new" role="tab" aria-selected="true">Nouveau</button><button type="button" data-tab="gal" role="tab" aria-selected="false">Depuis un modèle</button><button type="button" data-tab="imp" role="tab" aria-selected="false">Importer</button></div>
    <form class="form st-pane" data-pane="new" novalidate>
      <label class="fld"><span>Nom</span><input name="name" required maxlength="60" placeholder="Ex. Veille Bourse"></label>
      <label class="fld"><span>Rôle (ce qu'il fait)</span><textarea name="purpose" rows="2" maxlength="600" placeholder="Surveille les marchés et me résume l'essentiel chaque matin."></textarea></label>
      <label class="fld"><span>Instructions (personnalité, façon de travailler)</span><textarea name="persona" rows="5" maxlength="60000" placeholder="Tu es… Tu réponds en français, court et concret…"></textarea></label>
      <label class="fld"><span>Section</span><input name="folder" list="st-sec" maxlength="40" placeholder="Trading, Web…"><datalist id="st-sec">${sections.map((n) => `<option value="${esc(n)}">`).join("")}</datalist></label>
      <div class="fld"><span>Avatar</span></div>
      <div class="fld"><span>Modèle</span>${segHTML("model", (m.models || []).filter((x) => x !== "inherit"), st.model, MODEL_NAMES)}</div>
      <div class="fld"><span>Effort</span>${segHTML("effort", m.efforts || [], st.effort, EFFORT_NAMES)}</div>
      <div class="sheet-acts"><button type="submit" class="btn primary">${icon("plus")}Créer l'agent</button></div>
      <p class="sheet-note">Outils, permissions, skills et évaluations : depuis sa fiche, bouton « Modifier ».</p></form>
    <div class="st-pane" data-pane="gal" hidden><ul class="set-list st-gal"><li class="note">Chargement…</li></ul></div>
    <div class="st-pane" data-pane="imp" hidden><p class="note">Un agent exporté depuis ClaudyBot (fichier JSON).</p><button type="button" class="btn block" id="st-imp">${icon("download")}Importer un fichier…</button></div>
    <button type="button" class="btn ghost block st-trash" id="st-trash">${icon("trash")}Corbeille des agents</button></div>`);
  const form = $("[data-pane=new]", body);
  $$(".fld", form)[4].after(avatarPicker(st));
  bindSeg(form, st);
  const sh = sheet({ title: "Nouvel agent", sub: "Studio d'agents", body });
  const done = (a) => { sh.close(); haptic(12); toast(`${a.name} est prêt.`); onDone ? onDone(a) : (location.hash = `#/agent/${encodeURIComponent(a.slug)}`); };
  $$("[data-tab]", body).forEach((b) => (b.onclick = async () => {
    $$("[data-tab]", body).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", x === b); });
    $$(".st-pane", body).forEach((p) => (p.hidden = p.dataset.pane !== b.dataset.tab));
    if (b.dataset.tab === "gal" && !body.dataset.gal) {
      body.dataset.gal = "1";
      try {
        const g = (await cb.studioGallery()).gallery || [];
        $(".st-gal", body).innerHTML = g.map((x) => `<li><button type="button" class="set-row" data-g="${esc(x.id)}"><span class="set-ic st-emo-ic">${esc(x.avatar || "✦")}</span>
          <span class="set-main"><b>${esc(x.name)}</b><small>${esc(x.purpose)} · ${esc(MODEL_NAMES[x.model] || x.model)}</small></span>${icon("plus")}</button></li>`).join("");
        $$("[data-g]", body).forEach((x) => (x.onclick = async () => { try { done(await cb.studioFromGallery(x.dataset.g)); } catch (e) { toast(e.message, { kind: "err" }); } }));
      } catch (e) { $(".st-gal", body).innerHTML = `<li class="note" role="alert">${esc(e.message)}</li>`; }
    }
  }));
  $("#st-imp", body).onclick = () => { sh.close(); importSheet({ onDone: done }); };
  $("#st-trash", body).onclick = () => { sh.close(); trashSheet({ onDone: (a) => (location.hash = `#/agent/${encodeURIComponent(a.slug)}`) }); };
  form.onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(form);
    if (!String(f.get("name") || "").trim()) { toast("Le nom est obligatoire.", { kind: "err" }); return; }
    const persona = String(f.get("persona") || "").trim();
    try {
      done(await cb.studioCreate({ name: f.get("name").trim(), purpose: (f.get("purpose") || "").trim(), folder: (f.get("folder") || "").trim(),
        ...(persona ? { persona: `# ${f.get("name").trim()}\n\n${persona}\n` } : {}), model: st.model, effort: st.effort,
        avatar_shape: st.avatar_shape, avatar_color: st.avatar_color, avatar: st.avatar || "" }));
    } catch (err) { toast(err.message, { kind: "err" }); }
  };
}

// ---------------------------------------------------------------- menu « … » de la fiche
export function moreSheet(a, { onChange, onGone } = {}) {
  const body = el(`<ul class="set-list">
    <li><button type="button" class="set-row" data-m="edit"><span class="set-ic">${icon("sliders")}</span><span class="set-main"><b>Modifier</b><small>Nom, avatar, modèle, effort, outils, permissions</small></span>${icon("chev")}</button></li>
    <li><button type="button" class="set-row" data-m="try"><span class="set-ic">${icon("play")}</span><span class="set-main"><b>Essayer</b><small>Essai à blanc, sans rien modifier</small></span>${icon("chev")}</button></li>
    <li><button type="button" class="set-row" data-m="evals"><span class="set-ic">${icon("gauge")}</span><span class="set-main"><b>Évaluations</b><small>Questions types et score</small></span>${icon("chev")}</button></li>
    <li><button type="button" class="set-row" data-m="versions"><span class="set-ic">${icon("clock")}</span><span class="set-main"><b>Versions</b><small>Historique et retour arrière</small></span>${icon("chev")}</button></li>
    <li><button type="button" class="set-row" data-m="dup"><span class="set-ic">${icon("copy")}</span><span class="set-main"><b>Dupliquer</b><small>Une copie modifiable de ${esc(a.name)}</small></span>${icon("chev")}</button></li>
    <li><button type="button" class="set-row" data-m="export"><span class="set-ic">${icon("share")}</span><span class="set-main"><b>Exporter</b><small>Fichier JSON partageable (sans mémoire ni conversations)</small></span>${icon("chev")}</button></li>
    <li><button type="button" class="set-row danger" data-m="trash"><span class="set-ic">${icon("trash")}</span><span class="set-main"><b>Mettre à la corbeille</b><small>Restaurable depuis la liste des agents</small></span>${icon("chev")}</button></li></ul>`);
  const sh = sheet({ title: a.name, sub: "Studio d'agents", body });
  $$("[data-m]", body).forEach((b) => (b.onclick = async () => {
    const k = b.dataset.m; sh.close();
    if (k === "edit") return editSheet(a.slug, { onSaved: onChange });
    if (k === "try") return trySheet(a.slug, a.name);
    if (k === "evals") return evalsSheet(a.slug);
    if (k === "versions") return versionsSheet(a.slug, { onRestored: onChange });
    if (k === "export") return exportAgent(a.slug, a.name);
    if (k === "dup") { try { const c = await cb.studioDuplicate(a.slug); toast(`${c.name} créé.`); location.hash = `#/agent/${encodeURIComponent(c.slug)}`; } catch (e) { toast(e.message, { kind: "err" }); } return; }
    if (k === "trash") {
      if (!(await confirmSheet({ title: `Mettre ${a.name} à la corbeille ?`, text: "Son dossier, ses instructions et sa mémoire sont déplacés dans la corbeille du studio. Restaurable à tout moment.", ok: "Corbeille", danger: true }))) return;
      try { await cb.studioTrash(a.slug); toast(`${a.name} est dans la corbeille.`); onGone ? onGone() : (location.hash = "#/agents"); } catch (e) { toast(e.message, { kind: "err" }); }
    }
  }));
}

export async function trashSheet({ onDone } = {}) {
  let t; try { t = (await cb.studioTrashList()).trash || []; } catch (e) { toast(e.message, { kind: "err" }); return; }
  const body = el(`<div>${t.length ? `<ul class="set-list">${t.map((x) => `<li class="set-row static"><span class="set-ic">${icon("trash")}</span><span class="set-main"><b>${esc(x.name)}</b><small>${esc(when(x.id.split("--")[1]))}</small></span>
    <button type="button" class="btn small" data-r="${esc(x.id)}">Restaurer</button></li>`).join("")}</ul>` : `<p class="ag-empty">La corbeille est vide.</p>`}</div>`);
  const sh = sheet({ title: "Corbeille des agents", sub: `${t.length} agent${t.length > 1 ? "s" : ""}`, body });
  $$("[data-r]", body).forEach((b) => (b.onclick = async () => { try { const a = await cb.studioTrashRestore(b.dataset.r); toast(`${a.name} est de retour.`); sh.close(); onDone && onDone(a); } catch (e) { toast(e.message, { kind: "err" }); } }));
}
