// Fragments partagés entre écrans.
import { esc, when, glyph } from "../ui.js";
import { icon } from "../icons.js";
const FAMILY_META = {
  auto: { name: "Auto", note: "Le routeur choisit", cls: "m-auto" },
  haiku: { name: "Haiku", note: "Rapide, léger", cls: "m-haiku" },
  sonnet: { name: "Sonnet", note: "Équilibré, code", cls: "m-sonnet" },
  opus: { name: "Opus", note: "Difficile, profond", cls: "m-opus" },
  fable: { name: "Fable", note: "Raisonnement long", cls: "m-fable" },
};
/** Famille d'un alias ou d'un identifiant exact (claude-opus-5-5 → opus). */
export const familyOf = (id) => { const m = String(id || "auto").toLowerCase(); return ["fable", "opus", "sonnet", "haiku"].find((f) => m.includes(f)) || (m === "auto" ? "auto" : "sonnet"); };
/** « claude-opus-5-5 » → « Opus 5.5 » ; un alias garde son nom de famille. */
export function modelLabel(id) {
  const m = String(id || "auto").toLowerCase().replace(/-\d{8}$/, "");
  const x = m.match(/^claude-([a-z]+)-(\d+(?:-\d+)?)$/);
  if (!x) return FAMILY_META[m]?.name || id;
  return x[1][0].toUpperCase() + x[1].slice(1) + " " + x[2].replace("-", ".");
}
/** MODEL_META[id] marche pour un alias comme pour un identifiant exact (couleur de la famille, nom de la version). */
export const MODEL_META = new Proxy(FAMILY_META, {
  get: (t, k) => (typeof k !== "string" ? undefined : t[k] || (/^claude-/.test(k) ? { ...t[familyOf(k)], name: modelLabel(k), exact: k } : undefined)),
});
export const EFFORTS = [["low", "Bas"], ["medium", "Moyen"], ["high", "Haut"], ["xhigh", "Extra"], ["max", "Max"]];
export const effortName = (e) => (EFFORTS.find((x) => x[0] === e) || [0, ""])[1];
export const previewTag = (on) => (on ? `<span class="tag preview" title="Pas encore d'endpoint serveur : données d'aperçu">Aperçu</span>` : "");
export const sectionHead = (title, extra = "") => `<div class="sec-head"><h2 class="sec-title">${title}</h2>${extra}</div>`;
export function convoRow(s, { swipe = false, pinned = false, unread = false, section = "" } = {}) {
  const proj = (s.cwd || "").split(/[\\/]/).filter(Boolean).pop() || s.project;
  const pcs = s.pcs || [];
  const pcTag = pcs.length ? `<span class="tag pc-tag">${icon("pc")}${esc(pcs.join(" + "))}</span>` : "";
  const inner = `<a class="convo${unread ? " unread" : ""}" href="#/chat/${encodeURIComponent(s.id)}" ${s.pcs && s.pc ? `data-pc="${esc(s.pc)}"` : ""}>
      ${glyph(s.project, 40)}
      <span class="convo-main"><span class="convo-top"><span class="convo-title">${unread ? `<i class="u-dot" role="img" aria-label="Non lue"></i>` : ""}${esc(s.title)}</span><time datetime="${esc(s.updated)}">${when(s.updated)}</time></span>
      <span class="convo-last">${esc(s.last?.text || "")}</span>
      <span class="convo-meta"><span class="mono">${esc(proj)}</span><span aria-hidden="true">·</span><span>${s.messages} messages</span>${pcTag}${s.ephemeral ? `<span class="tag eph-tag">${icon("clock")}Éphémère · ${Math.max(1, Math.round((s.ephemeral.expires * 1000 - Date.now()) / 60000))} min</span>` : ""}${s.read_only ? `<span class="tag lock">${icon("lock")}Lecture seule</span>` : ""}${pinned ? `<span class="tag">${icon("pin")}Épinglée</span>` : ""}${section ? `<span class="tag">${icon("layers")}${esc(section)}</span>` : ""}</span></span></a>`;
  if (!swipe) return `<li class="convo-li">${inner}</li>`;
  return `<li class="convo-li swipe" data-id="${esc(s.id)}"><div class="swipe-acts">
      <button type="button" class="sa pin" data-act="pin" aria-label="${pinned ? "Désépingler" : "Épingler"}">${icon("pin")}<span>${pinned ? "Retirer" : "Épingler"}</span></button>
      <button type="button" class="sa arch" data-act="archive" aria-label="Archiver">${icon("archive")}<span>Archiver</span></button></div>
    <div class="swipe-track">${inner}</div></li>`;
}
