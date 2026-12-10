// Vue de diff commune (écran Code, tours du chat) : fichiers repliables, numéros de ligne, ajouts / suppressions,
// appui sur une ligne = commentaire pour Claude (pré-rempli, jamais envoyé sans Monsieur).
import { $, $$, el, esc, sheet, haptic } from "./ui.js";
import { icon } from "./icons.js";

const split = (p) => { const i = p.lastIndexOf("/"); return i < 0 ? ["", p] : [p.slice(0, i + 1), p.slice(i + 1)]; };
export const pathHTML = (p) => { const [d, n] = split(p); return `<span class="dv-path">${d ? `<span class="dv-dir">${esc(d)}</span>` : ""}<b>${esc(n)}</b></span>`; };
export const statHTML = (a, d) => `<span class="dv-stat">${a ? `<span class="dv-add">+${a}</span>` : ""}${d ? `<span class="dv-del">−${d}</span>` : ""}</span>`;

// en-tête de bloc : fonction englobante si git la donne, sinon « Lignes a–b »
function hh(h) {
  const fn = h.header.replace(/^@@[^@]*@@\s*/, ""), m = h.header.match(/\+(\d+)(?:,(\d+))?/);
  const a = m ? +m[1] : 0, n = m ? (m[2] == null ? 1 : +m[2]) : 0;
  return `<div class="dv-hh">${fn ? esc(fn) : n ? `Lignes ${a}–${a + n - 1}` : "Fichier vidé"}</div>`;
}
function hunkHTML(f, h) {
  return `<div class="dv-hunk">${hh(h)}${h.lines.map((l) => {
    const cls = l.t === "+" ? "add" : l.t === "-" ? "del" : "dv-ctx", ln = l.t === "-" ? l.o : l.n;
    return `<button type="button" class="dv-l ${cls}" data-f="${esc(f.file)}" data-ln="${ln || ""}" data-side="${l.t === "-" ? "old" : "new"}"><span class="dv-no">${l.o ?? ""}</span><span class="dv-no">${l.n ?? ""}</span><span class="dv-m" aria-hidden="true">${l.t === " " ? "" : l.t === "-" ? "−" : "+"}</span><code>${esc(l.s) || " "}</code></button>`;
  }).join("")}</div>`;
}
export function fileHTML(f, { open = false, actions = "" } = {}) {
  return `<details class="dv-file" ${open ? "open" : ""} data-file="${esc(f.file)}"><summary>${icon("chev")}${pathHTML(f.file)}${f.new ? `<span class="dv-tag">nouveau</span>` : ""}${statHTML(f.add, f.del)}</summary>
    ${actions ? `<div class="dv-acts">${actions}</div>` : ""}
    <div class="dv-body">${f.binary ? `<p class="note">Fichier binaire.</p>` : f.hunks && f.hunks.length ? f.hunks.slice(0, 200).map((h) => hunkHTML(f, h)).join("") : `<p class="note">Aucune ligne modifiée (droits ou fin de ligne).</p>`}</div></details>`;
}
// branche les commentaires de ligne d'un conteneur
export function wireComments(root, onComment) {
  if (!onComment) return;
  $$(".dv-l", root).forEach((b) => (b.onclick = () => {
    haptic(5); const code = b.querySelector("code").textContent;
    commentSheet({ file: b.dataset.f, line: +b.dataset.ln || null, side: b.dataset.side, code }, onComment);
  }));
}
export function commentSheet(ctx, onComment) {
  const body = el(`<form class="form"><pre class="dv-quote"><code></code></pre>
    <label class="fld"><span>Votre remarque pour Claude</span><textarea class="input" rows="4" required placeholder="Ex. : garde l'ancien nom, ou ajoute un test pour ce cas"></textarea></label>
    <button class="btn primary block" type="submit">${icon("chat")}Préparer le message</button><p class="note">Le message est placé dans la zone de saisie : vous le relisez avant d'envoyer.</p></form>`);
  $("code", body).textContent = ctx.code;
  const sh = sheet({ title: "Commenter la ligne", sub: `${ctx.file}${ctx.line ? " · ligne " + ctx.line : ""}`, body });
  body.onsubmit = (e) => {
    e.preventDefault(); const t = $("textarea", body).value.trim(); if (!t) return;
    const msg = `Dans \`${ctx.file}\`${ctx.line ? ` ligne ${ctx.line}${ctx.side === "old" ? " (ancienne version)" : ""}` : ""} :\n\`\`\`\n${ctx.code}\n\`\`\`\n${t}`;
    sh.close(); onComment(msg, ctx);
  };
}
// feuille de diff complète : liste de fichiers, actions par fichier, actions globales
export function diffSheet({ title, sub = "", files, fileActions, footer = "", onComment, onReady }) {
  const body = el(`<div class="dv">${files.length ? files.map((f, i) => fileHTML(f, { open: files.length <= 3 || i === 0, actions: fileActions ? fileActions(f) : "" })).join("") : `<p class="note">Aucun changement.</p>`}${footer ? `<div class="dv-foot">${footer}</div>` : ""}</div>`);
  const sh = sheet({ title, sub, body, cls: "sheet-wide" });
  wireComments(body, onComment && ((m, c) => { sh.close(); onComment(m, c); }));
  onReady && onReady(body, sh);
  return sh;
}
