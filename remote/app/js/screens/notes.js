// Notes (2.33) : les idées dictées, séparées et rangées par projet par Claude. Chercher, ouvrir, corriger, en faire une tâche, lancer le travail.
import { $, el, esc, haptic, skeleton, toast, when } from "../ui.js";
import { icon } from "../icons.js";
import { cb } from "../claudy/api.js";
import { t } from "../i18n.js";
import { flushKept } from "../ecoute.js";
import { startIdeas, activeIdeas } from "../idees.js";
import { noteCard, noteSheet, projName, removeEntry, startWork } from "../carnet.js";

const KEY = "cbr.notes.filtre";

export async function render(root, { setBar, query }) {
  const show = (card) => { $("#nt-live", root).append(card); $("#nt-hello", root).hidden = true; $("#fab").hidden = true; $(".scroll", root).scrollTop = 0; };
  const dictate = () => { haptic(10); startIdeas(card); };
  const card = { mount: show, onWork: startWork, onClose: () => { const h = document.querySelector("#nt-hello"); if (h) { h.hidden = false; $("#fab").hidden = false; } if (root.isConnected) load(); } };
  setBar({ title: "Notes", eyebrow: "Vos idées", fab: { label: "Dicter mes idées", onClick: dictate } });
  root.innerHTML = `<div class="scroll nt-screen"><header class="page-head"><h1 class="display">Notes</h1><p class="lede" id="nt-hello">Dictez vos idées en vrac. Claude les sépare, les améliore et les range par projet.</p></header>
    <div id="nt-live"></div>
    <div class="nt-top"><button type="button" class="btn" id="nt-new">${icon("pencil")}<span>Écrire une note</span></button></div>
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Chercher dans les notes</span><input id="nt-q" type="search" placeholder="Chercher dans les notes" autocomplete="off"></label></div>
    <div class="chips" id="nt-chips" role="toolbar" aria-label="Filtrer par projet"></div>
    <div id="nt-wait"></div><div id="nt-list">${skeleton(3, "card")}</div></div>`;
  let all = [], found = null, only = localStorage.getItem(KEY) || "", timer = 0, seq = 0;
  const open = (n) => noteSheet(n, { onChange: load });

  const paint = () => {
    const notes = all.filter((e) => e.kind === "note"), todo = notes.filter((n) => !n.done), count = {};
    for (const n of todo) count[projName(n)] = (count[projName(n)] || 0) + 1;
    const names = Object.keys(count).sort((a, b) => (a === "") - (b === "") || count[b] - count[a] || a.localeCompare(b));
    if (only && only !== "*faites" && !names.includes(only === "*sans" ? "" : only)) only = "";
    const chips = [["", "Toutes", todo.length], ...names.map((n) => [n || "*sans", n || "Sans projet", count[n]]), ["*faites", "Faites", notes.length - todo.length]].filter(([k, , n]) => !k || n);
    $("#nt-chips", root).innerHTML = notes.length ? chips.map(([k, l, n]) => `<button type="button" class="chip${only === k ? " on" : ""}" data-f="${esc(k)}" aria-pressed="${only === k}"><span${k && !k.startsWith("*") ? " data-nt" : ""}>${esc(l)}</span> <span class="count">${n}</span></button>`).join("") : "";
    // dictées que Claude n'a pas fini de ranger
    const wait = all.filter((e) => e.kind === "dictee" && !(activeIdeas()?.ear.data.id === e.id)), box = $("#nt-wait", root); box.innerHTML = "";
    for (const d of wait) {
      const busy = d.state === "work" || d.state === "rec";
      const c = el(`<div class="nt-pend" data-st="${d.state}"><span class="nt-pi">${icon(busy ? "wand" : "alert")}</span><div><b>${busy ? (d.state === "rec" ? "Dictée en cours sur un autre appareil" : "Claude range vos idées…") : "Dictée à ranger"}</b><small></small></div>${busy ? "" : `<button type="button" class="btn small primary" data-go>Ranger</button><button type="button" class="icon-btn" data-del aria-label="Supprimer cette dictée">${icon("trash")}</button>`}</div>`);
      $("small", c).textContent = d.error ? t(d.error) : `${when(d.created)} · ${d.words} ${t("mots")}`;
      const go = $("[data-go]", c); if (go) go.onclick = async () => { haptic(8); go.disabled = true; try { await cb.carnetFinish(d.id, d.pc); } catch (e) { toast(e.message, { kind: "err" }); } load(); };
      const del = $("[data-del]", c); if (del) del.onclick = () => removeEntry(d, load);
      box.append(c);
    }
    const list = $("#nt-list", root), q = $("#nt-q", root).value.trim();
    const shown = (found || notes).filter((n) => n.kind === "note" && (q ? true : only === "*faites" ? n.done : !n.done) && (!only || only === "*faites" || projName(n) === (only === "*sans" ? "" : only)));
    list.innerHTML = "";
    if (!shown.length) { list.append(el(`<p class="note nt-none">${notes.length ? (q ? "Aucune note ne correspond." : "Rien ici pour l'instant.") : "Aucune note pour l'instant. Appuyez sur « Dicter mes idées » et parlez."}</p>`)); return; }
    const by = new Map(); for (const n of shown) { const k = projName(n); by.has(k) ? by.get(k).push(n) : by.set(k, [n]); }
    const single = by.size === 1 && only && only !== "*faites";
    for (const [name, ns] of [...by].sort((a, b) => (a[0] === "") - (b[0] === "") || (a[1][0].created < b[1][0].created ? 1 : -1))) {
      if (!single) { const h = el(`<h2 class="group nt-g"><span></span><span class="count">${ns.length}</span></h2>`), s = $("span", h); s.textContent = name || t("Sans projet"); if (name) s.dataset.nt = ""; list.append(h); }
      const ul = el(`<ul class="nt-list"></ul>`); ns.forEach((n) => ul.append(noteCard(n, { onOpen: open }))); list.append(ul);
    }
  };
  const load = async () => {
    const me = ++seq;
    try { const d = await cb.carnet(); if (me !== seq || !root.isConnected) return; all = d.entries; if (found) return search(); paint(); } catch (e) { if (!all.length) $("#nt-list", root).innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; }
    clearTimeout(timer); if (all.some((e) => e.kind === "dictee" && e.state === "work")) timer = setTimeout(() => root.isConnected && load(), 3000);
  };
  const search = async () => {
    const q = $("#nt-q", root).value.trim(); if (q.length < 2) { found = null; paint(); return; }
    const me = ++seq; try { const d = await cb.carnet(q); if (me !== seq) return; found = d.entries; paint(); } catch (e) { toast(e.message, { kind: "err" }); }
  };
  $("#nt-q", root).oninput = () => { clearTimeout(timer); timer = setTimeout(search, 220); };
  $("#nt-chips", root).onclick = (e) => { const b = e.target.closest("[data-f]"); if (!b) return; haptic(5); only = b.dataset.f; localStorage.setItem(KEY, only); paint(); };
  $("#nt-new", root).onclick = async () => { haptic(6); try { const n = await cb.carnetAdd({ title: t("Nouvelle note"), cwd: "" }); const sh = open(n); setTimeout(() => $("#nt-title", sh.body)?.select(), 350); } catch (e) { toast(e.message, { kind: "err" }); } };
  addEventListener("cbr-carnet", load);
  if (activeIdeas() && !activeIdeas().el.isConnected) activeIdeas().move(card);   // dictée commencée dans une conversation, ou écran redessiné : elle continue ici
  flushKept(activeIdeas()?.ear.data.id).then(load, load);
  await load();
  if (query.get("dicter")) dictate();
  if (query.get("id")) { const n = all.find((x) => x.id === query.get("id")); if (n) open(n); }
  return { leave() { clearTimeout(timer); removeEventListener("cbr-carnet", load); } };
}
