// Équipe d'agents (2.16.0) : groupes de 2 à 6 agents, routines suggérées, point régulier de l'agent principal.
import { cb } from "./claudy/api.js";
import { state } from "./state.js";
import { $, $$, el, esc, sheet, toast, haptic, confirmSheet } from "./ui.js";
import { icon } from "./icons.js";
import { agentAvatar } from "./avatar.js";

export const stackAvatars = (members, size = 28) => `<span class="avstack" aria-hidden="true">${members.slice(0, 4).map((m) => agentAvatar(m.avatar || {}, size)).join("")}${members.length > 4 ? `<span class="avstack-more">+${members.length - 4}</span>` : ""}</span>`;
export const groupHref = (g) => g.session ? `#/chat/${encodeURIComponent(g.session)}` : `#/chat/new?group=${encodeURIComponent(g.id)}`;

/** Créer ou modifier un groupe. onDone(groupe | null si supprimé). */
export async function groupSheet({ group = null, agents = null, onDone } = {}) {
  let list = (agents && agents.length ? agents : state.agents || []).filter((a) => a && a.slug);
  if (!list.length) { try { const h = await cb.home(); list = [...(h.hero ? [h.hero] : []), ...h.sections.flatMap((s) => s.agents)]; } catch { /* liste vide : message ci-dessous */ } }
  const picked = new Set((group?.members || []).map((m) => m.slug));
  const body = el(`<form class="form grp-form">
    <label class="fld"><span>Nom du groupe</span><input class="input" name="gname" maxlength="60" placeholder="Équipe web" value="${esc(group?.name || "")}"></label>
    <fieldset class="fld"><legend>Membres (de 2 à 6)</legend><div class="grp-pick">${list.map((a) => `<label class="grp-opt">
      <input type="checkbox" value="${esc(a.slug)}" ${picked.has(a.slug) ? "checked" : ""}>${a.avatar ? agentAvatar(a.avatar, 30) : icon("agent")}<span>${esc(a.name)}</span></label>`).join("")}</div></fieldset>
    <p class="note grp-count" aria-live="polite"></p>
    <button type="submit" class="btn primary block">${icon("check")}${group ? "Enregistrer" : "Créer le groupe"}</button>
    ${group ? `<button type="button" class="btn ghost block" data-new>${icon("plus")}Repartir sur une conversation neuve</button>
      <button type="button" class="btn ghost block danger-t" data-del>${icon("x")}Supprimer le groupe</button>` : ""}</form>`);
  const sh = sheet({ title: group ? "Groupe" : "Nouveau groupe", sub: group ? group.name : "Plusieurs agents dans la même conversation", body });
  const boxes = $$(".grp-opt input", body), count = $(".grp-count", body), ok = $("button[type=submit]", body);
  const sync = () => {
    const n = boxes.filter((b) => b.checked).length;
    boxes.forEach((b) => (b.disabled = !b.checked && n >= 6));
    count.textContent = list.length < 2 ? "Il faut au moins deux agents : créez-en un depuis l'écran Agents." : `${n} choisi${n > 1 ? "s" : ""}`;
    ok.disabled = n < 2;
  };
  boxes.forEach((b) => (b.onchange = () => { haptic(5); sync(); })); sync();
  body.onsubmit = async (e) => {
    e.preventDefault(); ok.disabled = true;
    const data = { name: body.elements.gname.value.trim(), members: boxes.filter((b) => b.checked).map((b) => b.value) };
    try { const g = await cb.groupSave(group?.id, data); sh.close(); haptic(8); toast(group ? "Groupe enregistré." : "Groupe créé."); onDone ? onDone(g) : (location.hash = groupHref(g)); }
    catch (x) { toast(x.message, { kind: "err" }); ok.disabled = false; }
  };
  $("[data-new]", body)?.addEventListener("click", async () => {
    try { const g = await cb.groupSave(group.id, { new_conversation: true }); sh.close(); location.hash = `#/chat/new?group=${encodeURIComponent(g.id)}`; }
    catch (x) { toast(x.message, { kind: "err" }); }
  });
  $("[data-del]", body)?.addEventListener("click", async () => {
    if (!(await confirmSheet({ title: "Supprimer ce groupe ?", text: "Les conversations restent. Seul le groupe disparaît de la liste.", ok: "Supprimer", danger: true }))) return;
    try {
      await cb.groupDelete(group.id); sh.close(); onDone?.(null);
      toast("Groupe supprimé.", { action: "Annuler", ms: 8000, onAction: async () => { try { const g = await cb.groupRestore(group.id); onDone?.(g); } catch (x) { toast(x.message, { kind: "err" }); } } });
    } catch (x) { toast(x.message, { kind: "err" }); }
  });
}

/** Carte d'une routine proposée par un agent : Ajouter / Ignorer. */
export function suggestCard(s, { onDone } = {}) {
  const c = el(`<div class="perm ask sugg-card" data-sugg="${esc(s.id)}">
    <div class="perm-head"><span class="perm-ic">${icon("clock")}</span><div><p class="eyebrow">Routine proposée · ${esc(s.when || s.schedule)}</p><h2>${esc(s.name)}</h2></div></div>
    ${s.why ? `<p class="ask-txt">${esc(s.why)}</p>` : ""}
    <details class="perm-det"><summary>Ce qu'elle fera</summary><p class="sugg-prompt">${esc(s.prompt)}</p></details>
    <div class="perm-acts"><button type="button" class="btn ghost" data-a="ignore">Ignorer</button><button type="button" class="btn primary" data-a="add">${icon("plus")}Ajouter</button></div>
    <p class="perm-done" hidden role="status"></p></div>`);
  const finish = (st) => {
    c.classList.add("decided"); $(".perm-acts", c).hidden = true; const p = $(".perm-done", c); p.hidden = false;
    p.innerHTML = st === "added" ? `${icon("check")}Ajoutée aux routines · <a href="#/taches?routines">voir</a>` : `${icon("x")}Ignorée`;
  };
  $$("[data-a]", c).forEach((b) => (b.onclick = async () => {
    $$("[data-a]", c).forEach((x) => (x.disabled = true)); haptic(10);
    try { const r = await cb.suggestDecide(s.id, b.dataset.a); finish(r.status); onDone?.(r); }
    catch (x) { toast(x.message, { kind: "err" }); $$("[data-a]", c).forEach((y) => (y.disabled = false)); }
  }));
  if (s.status && s.status !== "pending") finish(s.status);
  return c;
}

/** Point régulier de l'agent principal. */
export async function checkinSheet() {
  let d; try { d = await cb.checkin(); } catch (e) { toast(e.message, { kind: "err" }); return; }
  const who = d.agent ? d.agent.name : "Claude";
  const body = el(`<div class="checkin">
    <p class="sheet-note">${esc(who)} regarde ce qui s'est passé (tours en échec, routines, tâches du jour, demandes en attente) et ne vous écrit que s'il y a quelque chose. Sans rien à signaler, Claude n'est pas appelé : cela ne coûte rien.</p>
    <div class="ask-opts" role="group" aria-label="Fréquence">${Object.entries(d.choices).map(([k, v]) => `<button type="button" class="chip-opt" data-f="${k}" aria-pressed="${k === d.freq}">${esc(v)}</button>`).join("")}</div>
    <button type="button" class="btn ghost block" data-now>${icon("refresh")}Faire le point maintenant</button>
    <p class="note" aria-live="polite">${d.last ? "Dernier point : " + esc(d.last_result || "") : "Aucun point pour l'instant."}</p></div>`);
  sheet({ title: "Point régulier", sub: who, body });
  $$("[data-f]", body).forEach((b) => (b.onclick = async () => {
    try { await cb.checkinSet(b.dataset.f); haptic(8); $$("[data-f]", body).forEach((x) => x.setAttribute("aria-pressed", String(x === b))); toast("Réglage enregistré."); window.dispatchEvent(new CustomEvent("cb-checkin", { detail: b.dataset.f })); }
    catch (e) { toast(e.message, { kind: "err" }); }
  }));
  $("[data-now]", body).onclick = async (e) => {
    const btn = e.currentTarget, note = $(".note", body); btn.disabled = true; note.textContent = "Je regarde…";
    try {
      const r = await cb.checkinRun();
      note.textContent = r.silent ? "Rien à signaler (Claude n'a pas été appelé)." : r.ok ? `${who} fait le point : vous serez prévenu s'il y a quelque chose.` : r.error || "Impossible pour le moment.";
    } catch (x) { note.textContent = x.message; }
    btn.disabled = false;
  };
}
