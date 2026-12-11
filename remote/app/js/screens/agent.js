// Fiche d'un agent : ses conversations (reprises dans une vraie session Claude Code avec sa personnalité, ses skills,
// son dossier et son historique) et une nouvelle conversation en un geste.
import { voiceSheet } from "../voice.js";
import { state } from "../state.js";
import { $, $$, el, esc, toast, haptic, skeleton, pullToRefresh, sheet } from "../ui.js";
import { md } from "../md.js";
import { icon } from "../icons.js";
import { cb } from "../claudy/api.js";
import { agentAvatar, shortTime } from "../avatar.js";
import { editSheet, moreSheet, trySheet, MODEL_NAMES, EFFORT_NAMES } from "../studio.js";

export async function render(root, { params, setBar }) {
  const slug = params[0];
  setBar({ title: "Agent", eyebrow: "", back: true, fab: false });
  root.innerHTML = `<div class="scroll" id="agd-scroll"><div id="agd">${skeleton(1, "card")}${skeleton(4)}</div></div>`;
  const box = $("#agd", root);

  const chatHref = (a, sid) => `#/chat/${sid ? encodeURIComponent(sid) : "new"}?${new URLSearchParams({ agent: a.slug, agentName: a.name, ...(sid ? {} : { agentStart: "1" }) })}`;

  function paint(a) {
    setBar({ title: a.name, eyebrow: a.section, back: true, fab: false });
    const convs = a.conversations || [];
    box.innerHTML = `<section class="agd-head">${agentAvatar(a.avatar, 84, { label: a.name })}
        <div><h1 class="display agd-name">${esc(a.name)}</h1><p class="agd-purpose">${esc((a.purpose || "").slice(0, 280))}${(a.purpose || "").length > 280 ? "…" : ""}</p></div></section>
      <div class="agd-chips">
        <button type="button" class="chip" data-x="edit">${icon("sliders")}Modifier</button>
        ${a.model ? `<button type="button" class="chip" data-x="edit">${icon("spark")}${esc(MODEL_NAMES[a.model] || a.model)}${a.effort ? " · effort " + esc((EFFORT_NAMES[a.effort] || a.effort).toLowerCase()) : ""}</button>` : ""}
        <button type="button" class="chip" data-x="mem">${icon("brain")}${a.memory_files} mémoire${a.memory_files > 1 ? "s" : ""}</button>
        <button type="button" class="chip" data-x="skills">${icon("bolt")}${(a.skills || []).length} skill${(a.skills || []).length > 1 ? "s" : ""}</button>
        <button type="button" class="chip" data-x="persona">${icon("pencil")}Instructions</button>
        <button type="button" class="chip" data-x="try">${icon("play")}Essayer</button>
        <button type="button" class="chip" data-x="voice">${icon("wave")}Voix</button>
        <button type="button" class="chip st-more" data-x="more" aria-label="Plus d'actions sur ${esc(a.name)}">${icon("dots")}</button>
      </div>
      ${a.source ? `<p class="agd-src">${icon("archive")}${esc(a.source === "grokbot" ? "importé de Grok Bot" : a.source.startsWith("agent:") ? "créé par l'agent " + a.source.slice(6) : a.source === "studio" ? "créé dans le studio" : a.source)}</p>` : ""}
      <div class="agd-actions"><a class="btn primary agd-new" href="${chatHref(a)}">${icon("plus")}Nouvelle conversation</a>
        <a class="btn agd-call" href="${chatHref(a)}&appel=1">${icon("wave")}Appeler</a></div>
      <section class="sec"><h2 class="sec-h">Conversations <span class="ag-count">${convs.length}</span></h2>
      ${convs.length ? `<ul class="agd-convs">${convs.map((c) => `<li><a class="agd-conv" href="${chatHref(a, c.id)}">
          <span class="agd-c1"><b>${esc(c.title || "Conversation")}</b><time>${esc(shortTime(c.updated))}</time></span>
          <span class="agd-c2">${c.last ? `${c.last.role === "user" ? `<span class="ag-sent">${icon("send")}</span>` : ""}${esc((c.last.text || "").slice(0, 140))}` : ""}</span>
          <span class="agd-c3">${c.messages || 0} message${(c.messages || 0) > 1 ? "s" : ""}</span></a></li>`).join("")}</ul>`
        : `<p class="ag-empty">Pas encore de conversation. Lancez la première : ${esc(a.name)} travaillera dans son dossier, avec sa personnalité et ses skills.</p>`}
      </section>
      <p class="agd-cwd mono" title="Dossier de travail de l'agent">${icon("folder")}${esc(a.cwd || "")}</p>`;
    const reload = () => load(true);
    $$("[data-x]", box).forEach((b) => (b.onclick = () => ({ mem: memSheet, skills: skillsSheet, persona: personaSheet,
      voice: () => voiceSheet(a.slug, a.name), edit: () => editSheet(a.slug, { onSaved: reload }), try: () => trySheet(a.slug, a.name), more: () => moreSheet(a, { onChange: reload }) })[b.dataset.x](a)));
  }
  function personaSheet(a) {
    const body = el(`<form class="form"><p class="note">Ce que ${esc(a.name)} est et comment il travaille. Chaque modification est versionnée : retour arrière en un geste. Les agents peuvent aussi modifier leurs propres instructions (vous êtes prévenu).</p>
      <textarea class="input mono persona-ta" name="p" rows="16" maxlength="60000" spellcheck="false"></textarea>
      <button class="btn primary block" type="submit">${icon("check")}Enregistrer</button>
      <button class="btn ghost block" type="button" data-v>${icon("clock")}Versions précédentes</button></form>`);
    $("textarea", body).value = a.persona || "";
    const sh = sheet({ title: "Instructions de " + a.name, sub: `${(a.persona || "").length} caractères`, body });
    $("[data-v]", body).onclick = async () => { sh.close(); (await import("../studio.js")).versionsSheet(a.slug, { onRestored: () => load(true) }); };
    body.onsubmit = async (e) => {
      e.preventDefault();
      try { await cb.agentUpdate(a.slug, { persona: $("textarea", body).value, why: "instructions modifiées depuis l'app" }); haptic(8); toast("Instructions enregistrées."); sh.close(); load(true); }
      catch (err) { toast(err.message, { kind: "err" }); }
    };
  }
  function memSheet(a) {
    const mem = a.memory || [];
    const body = el(`<div><p class="note">Notes importées et mémoire que Claude écrit lui-même dans les conversations de ${esc(a.name)}.</p>
      ${mem.length ? `<ul class="set-list">${mem.map((m) => `<li><button type="button" class="set-row" data-m="${m.id}"><span class="set-ic">${icon(m.kind === "claude" ? "spark" : "brain")}</span>
        <span class="set-main"><b>${esc(m.name)}</b><small>${m.kind === "claude" ? "écrite par Claude" : "importée"} · ${Math.max(1, Math.round(m.size / 1024))} Ko · ${esc(shortTime(m.updated))}</small></span>${icon("chev")}</button></li>`).join("")}</ul>`
        : `<p class="ag-empty">Aucune mémoire pour l'instant. Elle se remplit quand ${esc(a.name)} retient quelque chose dans ses conversations.</p>`}
      <div class="mem-view"></div></div>`);
    sheet({ title: "Mémoire de " + a.name, sub: `${mem.length} fichier${mem.length > 1 ? "s" : ""}`, body });
    $$("[data-m]", body).forEach((b) => (b.onclick = async () => {
      try { const r = await cb.agentMemory(a.slug, b.dataset.m); $(".mem-view", body).innerHTML = `<h3 class="mini-title" data-nt>${esc(r.name)}</h3><div class="md">${md(r.text)}</div>`; $(".mem-view", body).scrollIntoView({ behavior: "smooth" }); }
      catch (e) { toast(e.message, { kind: "err" }); }
    }));
  }
  function skillsSheet(a) {
    const body = el(`<div class="skills-ag"><p class="note">Chargés automatiquement dans chaque conversation avec ${esc(a.name)}.</p><ul class="set-list" id="sk-cur"></ul>
      <h3 class="mini-title">Ajouter un skill</h3><input class="input" id="sk-q" placeholder="Chercher parmi les skills installés…" autocomplete="off">
      <ul class="set-list" id="sk-res"></ul><a class="btn block" href="#/skills">${icon("bolt")}Gérer tous les skills (installer depuis GitHub…)</a></div>`);
    const sh = sheet({ title: "Skills de " + a.name, sub: `${(a.skills || []).length} skill${(a.skills || []).length > 1 ? "s" : ""}`, body });
    const paintCur = () => {
      $("#sk-cur", body).innerHTML = (a.skills || []).map((k) => `<li class="set-row static"><span class="set-ic">${icon("bolt")}</span><span class="set-main"><b>${k.installed ? `<button type="button" class="linkish" data-ed="${esc(k.name)}">${esc(k.name)}</button>` : esc(k.name)}</b>
        <small>${k.installed ? esc(k.description || "") : "pas installé sur ce PC"}${k.cited ? " · cité par ses instructions" : ""}</small></span>
        <button type="button" class="icon-btn" data-rm="${esc(k.name)}" aria-label="Retirer ${esc(k.name)}">${icon("x")}</button></li>`).join("") || `<li class="note">Aucun skill.</li>`;
      $$("[data-rm]", body).forEach((b) => (b.onclick = async () => { try { a = await cb.agentSkills(a.slug, [], [b.dataset.rm]); haptic(6); paintCur(); load(true); } catch (e) { toast(e.message, { kind: "err" }); } }));
      $$("[data-ed]", body).forEach((b) => (b.onclick = () => skillEdit(b.dataset.ed)));
    };
    paintCur();
    let t = 0;
    $("#sk-q", body).oninput = (e) => { clearTimeout(t); t = setTimeout(async () => {
      const q = e.target.value.trim(); if (q.length < 2) { $("#sk-res", body).innerHTML = ""; return; }
      const r = await cb.skills(q).catch(() => ({ skills: [] })); const have = new Set((a.skills || []).map((k) => k.name));
      $("#sk-res", body).innerHTML = r.skills.filter((k) => !have.has(k.name)).slice(0, 12).map((k) => `<li><button type="button" class="set-row" data-add="${esc(k.name)}"><span class="set-ic">${icon("plus")}</span>
        <span class="set-main"><b>${esc(k.name)}</b><small>${esc(k.description.slice(0, 140))}</small></span></button></li>`).join("") || `<li class="note">Rien trouvé.</li>`;
      $$("[data-add]", body).forEach((b) => (b.onclick = async () => { try { a = await cb.agentSkills(a.slug, [b.dataset.add], []); haptic(6); toast("Skill ajouté."); paintCur(); b.closest("li").hidden = true; load(true); } catch (err) { toast(err.message, { kind: "err" }); } }));
    }, 250); };
    return sh;
  }
  async function skillEdit(name) {
    let k; try { k = await cb.skillGet(name); } catch (e) { toast(e.message, { kind: "err" }); return; }
    const body = el(`<form class="form"><p class="note">${esc((k.meta && k.meta.description) || "")}</p>
      <textarea class="input mono persona-ta" rows="16" spellcheck="false"></textarea>
      <p class="note">Audit : ${esc((k.audit && k.audit.level) || "?")} · ${k.files.length} fichier${k.files.length > 1 ? "s" : ""}. L'ancienne version est sauvegardée.</p>
      <button class="btn primary block" type="submit">${icon("check")}Enregistrer le SKILL.md</button></form>`);
    $("textarea", body).value = k.skill_md || "";
    const sh = sheet({ title: name, sub: "Skill", body });
    body.onsubmit = async (e) => { e.preventDefault(); try { await cb.skillSave(name, $("textarea", body).value); haptic(8); toast("Skill enregistré."); sh.close(); } catch (err) { toast(err.message, { kind: "err" }); } };
  }
  async function load(fresh) {
    try { paint(await cb.homeAgent(slug, fresh)); }
    catch (e) { box.innerHTML = `<p class="ag-empty" role="alert">${esc(e.status === 404 ? "Agent introuvable sur ce PC." : e.message)}</p>`; }
  }
  pullToRefresh($("#agd-scroll", root), () => load(true));
  await load();
}
