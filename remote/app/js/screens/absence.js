// « Pendant ton absence » : ce qui s'est passé depuis la dernière visite (routines, échanges entre agents,
// conversations, commandes), en carte sur le Tableau et en écran complet.
import { cb } from "../claudy/api.js";
import { $, el, esc, toast, haptic, skeleton, when } from "../ui.js";
import { icon } from "../icons.js";

const KIND = { routine: "clock", agent: "agent", turn: "chat", job: "terminal" };
const row = (x) => {
  const inner = `<span class="ab-ic${x.ok ? "" : " bad"}">${icon(x.ok ? KIND[x.kind] || "bolt" : "alert")}</span><span class="ab-main"><b>${esc(x.title)}</b>
    ${x.text ? `<small>${esc(x.text)}</small>` : ""}</span><time>${esc(when(x.ts) || "")}</time>`;
  return `<li>${x.session ? `<a class="ab-row" href="#/chat/${encodeURIComponent(x.session)}">${inner}</a>` : `<div class="ab-row">${inner}</div>`}</li>`;
};
const hours = (iso) => (Date.now() - new Date(iso).getTime()) / 3600000;

function digestButton(box, since) {
  const b = $("[data-tell]", box); if (!b) return;
  b.onclick = async () => {
    b.disabled = true; haptic(8); const out = $(".ab-tell", box); out.hidden = false; out.textContent = "Claude rédige le résumé…";
    try { const r = await cb.awayTell(since); out.textContent = r.error || r.text; if (r.error) b.disabled = false; }
    catch (e) { out.textContent = e.message; b.disabled = false; }
  };
}

/** Carte du Tableau : seulement après au moins 30 minutes d'absence et s'il y a quelque chose. */
export function awayCard(d, onSeen) {
  if (!d || d.empty || hours(d.since) < 0.5 || !(d.story || []).length) return null;
  const c = el(`<section class="tb-sec ab-card"><div class="tb-h"><h2>Pendant ton absence</h2><a class="link" href="#/absence">Tout voir</a></div>
    <p class="ab-head">${esc(d.headline.join(", "))}.</p><p class="ab-tell" hidden></p><ul class="ab-list">${d.story.slice(0, 4).map(row).join("")}</ul>
    <div class="ab-acts"><button type="button" class="btn small ghost" data-tell>${icon("spark")}Résumer</button><button type="button" class="btn small" data-seen>${icon("check")}C'est vu</button></div></section>`);
  digestButton(c, d.since);
  $("[data-seen]", c).onclick = async () => { haptic(8); try { await cb.awaySeen(); c.remove(); onSeen?.(); } catch (e) { toast(e.message, { kind: "err" }); } };
  return c;
}

export async function render(root, { setBar }) {
  setBar({ title: "Absence", back: true, fab: false, tabbar: false });
  root.innerHTML = `<div class="scroll"><header class="page-head"><h1 class="display">Pendant ton absence</h1></header><div class="ab-page">${skeleton(4)}</div></div>`;
  const box = $(".ab-page", root);
  let d; try { d = await cb.away(); } catch (e) { box.innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; return; }
  box.innerHTML = d.empty ? `<p class="note">Rien depuis ${esc(when(d.since) || "votre dernière visite")}. Les routines, les échanges entre agents et les tours finis apparaîtront ici.</p>`
    : `<p class="ab-head">Depuis ${esc(when(d.since) || "")} : ${esc(d.headline.join(", "))}.</p>
      ${d.pending ? `<a class="btn primary block" href="#/notifications">${icon("shield")}Répondre aux demandes en attente</a>` : ""}
      <div class="ab-acts"><button type="button" class="btn small ghost" data-tell>${icon("spark")}Résumé écrit par Claude</button></div>
      <p class="ab-tell" hidden></p><ul class="ab-list">${(d.story || []).map(row).join("")}</ul>`;
  digestButton(box, d.since);
  return { leave: () => { if (!d.empty) cb.awaySeen().catch(() => {}); } };
}
