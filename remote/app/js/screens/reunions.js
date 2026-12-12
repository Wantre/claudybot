// Réunions (2.33) : le téléphone posé sur la table écoute et transcrit ; Claude en tire un compte rendu (résumé, décisions, actions,
// questions, sujets, sources), chaque ligne reliée au passage où elle a été dite. Tout se relit, se corrige, se questionne et s'exporte.
import { $, $$, el, esc, haptic, skeleton, toast, confirmSheet } from "../ui.js";
import { icon } from "../icons.js";
import { cb } from "../claudy/api.js";
import { t } from "../i18n.js";
import { md } from "../md.js";
import { clock, flushKept } from "../ecoute.js";
import { startMeeting, activeMeeting } from "../reunion.js";
import { exportDoc, removeEntry, growing, day, hour } from "../carnet.js";

export function render(root, ctx) {
  const id = ctx.params?.[0] || "";
  return id === "live" ? liveScreen(root, ctx) : id ? detail(root, ctx, id) : list(root, ctx);
}
const dur = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : m ? `${m} min` : `${Math.round(ms / 1000)} s`; };

// ------------------------------------------------------------------ la liste
async function list(root, { setBar }) {
  setBar({ title: "Réunions", eyebrow: "Écoute et comptes rendus" });
  root.innerHTML = `<div class="scroll mt-screen"><header class="page-head"><h1 class="display">Réunions</h1>
    <p class="lede">Posez le téléphone sur la table : il écoute, écrit, puis Claude résume. Le son n'est pas enregistré, seulement le texte.</p></header>
    <button type="button" class="mt-start" id="mt-go"><span class="mt-mic">${icon("mic")}</span><span><b>Écouter une réunion</b><small>Prévenez les personnes présentes.</small></span></button>
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Chercher dans les réunions</span><input id="mt-q" type="search" placeholder="Chercher, même un mot prononcé" autocomplete="off"></label></div>
    <div id="mt-list">${skeleton(3, "card")}</div></div>`;
  let all = [], timer = 0, seq = 0;
  const go = $("#mt-go", root);
  if (activeMeeting()) { $("b", go).textContent = t("Réunion en cours d'écoute"); $("small", go).textContent = t("Revenir à l'écoute"); go.classList.add("on"); }
  go.onclick = async () => { haptic(12); try { await startMeeting(); location.hash = "#/reunions/live"; } catch (e) { toast(e.message, { kind: "err" }); } };
  const paint = () => {
    const box = $("#mt-list", root), q = $("#mt-q", root).value.trim(), live = activeMeeting()?.ear.data.id; box.innerHTML = "";
    const rows = all.filter((e) => e.kind === "reunion" && e.id !== live);
    if (!rows.length) { box.append(el(`<p class="note nt-none">${q ? "Aucune réunion ne correspond." : "Aucune réunion pour l'instant."}</p>`)); return; }
    let month = "", ul = null;
    for (const e of rows) {
      const d = new Date(e.created), m = d.toLocaleDateString(document.documentElement.lang || "fr", { month: "long", year: "numeric" }).replace(/^./, (x) => x.toUpperCase());
      if (m !== month) { month = m; const h = el(`<h2 class="group nt-g"></h2>`); h.textContent = m; ul = el(`<ul class="mt-rows"></ul>`); box.append(h, ul); }
      const li = el(`<li><a class="mt-row" href="#/reunions/${encodeURIComponent(e.id)}"><b data-nt></b><small></small><span class="mt-sum" data-nt></span><span class="mt-tags"></span></a></li>`);
      $("b", li).textContent = e.title || t("Réunion sans titre"); $("small", li).textContent = `${day(e.created)} · ${hour(e.created)} · ${dur(e.dur)}`;
      $(".mt-sum", li).textContent = e.hit || (e.summary || "").replace(/^[#>\s-]+/gm, " ").replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
      const st = { work: "Claude résume…", cut: "Interrompue : à résumer", fail: "Résumé à refaire", rec: "Écoute en cours sur un autre appareil" }[e.state];
      $(".mt-tags", li).innerHTML = [st ? `<span class="tag">${st}</span>` : "", e.open ? `<span class="tag">${icon("tasks")}${e.open} ${t(e.open > 1 ? "actions à faire" : "action à faire")}</span>` : ""].join("");
      ul.append(li);
    }
  };
  const load = async () => {
    const q = $("#mt-q", root).value.trim(), me = ++seq; clearTimeout(timer);
    try { const d = await cb.carnet(q.length > 1 ? q : ""); if (me !== seq || !root.isConnected) return; all = d.entries; paint(); } catch (e) { if (!all.length) $("#mt-list", root).innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; }
    if (all.some((e) => e.kind === "reunion" && e.state === "work")) timer = setTimeout(() => root.isConnected && load(), 3500);
  };
  $("#mt-q", root).oninput = () => { clearTimeout(timer); timer = setTimeout(load, 220); };
  flushKept(activeMeeting()?.ear.data.id).then(load, load);
  await load();
  return { leave() { clearTimeout(timer); } };
}

// ------------------------------------------------------------------ l'écoute
async function liveScreen(root, { setBar }) {
  const M = activeMeeting();
  if (!M) { location.replace("#/reunions"); return null; }
  setBar({ title: "Réunion", eyebrow: "Écoute en cours", back: true, tabbar: false });
  root.innerHTML = `<div class="mt-live"><div class="mt-head"><span class="idea-dot" aria-hidden="true"></span><b class="mt-clock mono">0:00</b><input class="mt-title" maxlength="140" placeholder="Titre (facultatif)" aria-label="Titre de la réunion" autocomplete="off">
      <button type="button" class="icon-btn" data-a="dim" aria-label="Assombrir l'écran">${icon("moon")}</button></div>
    <p class="idea-state" role="status"></p>
    <div class="mt-flow" tabindex="0" aria-label="Transcription en direct"></div>
    <div class="mt-dock"><button type="button" class="btn" data-a="pause">${icon("pause")}<span>Pause</span></button>
      <button type="button" class="mt-mark" data-a="mark">${icon("pin")}<span>Repère</span><small></small></button>
      <button type="button" class="btn primary" data-a="end">${icon("check")}<span>Terminer</span></button></div></div>`;
  const flow = $(".mt-flow", root), st = $(".idea-state", root), live = $(".mt-live", root); let partEl = null, stick = true, busy = false;
  flow.addEventListener("scroll", () => { stick = flow.scrollHeight - flow.scrollTop - flow.clientHeight < 80; }, { passive: true });
  const down = () => { if (stick) flow.scrollTop = flow.scrollHeight; };
  const row = (s) => { const p = el(`<p><time class="mono"></time><span data-nt></span></p>`); $("time", p).textContent = clock(s.t); $("span", p).textContent = s.text; return p; };
  const star = (m) => el(`<p class="mt-star">${icon("pin")}<span>Repère</span><time class="mono">${clock(m.t)}</time></p>`);
  const put = (n) => { partEl ? partEl.before(n) : flow.append(n); down(); };
  const part = (p) => { if (!p) { partEl?.remove(); partEl = null; return; } if (!partEl) { partEl = el(`<p class="part"><time class="mono">…</time><span data-nt></span></p>`); flow.append(partEl); } $("span", partEl).textContent = p; down(); };
  const state = (s, m) => {
    live.dataset.st = s; const paused = s === "pause" || s === "error"; $("[data-a=pause] span", root).textContent = t(paused ? "Reprendre" : "Pause"); $("[data-a=pause] .ic", root).outerHTML = icon(paused ? "play" : "pause");
    st.textContent = m ? t(m) : t({ listen: M.net ? "J'écoute. Posez le téléphone au milieu de la table." : "Réseau coupé : tout est gardé ici.", pause: "En pause.", busy: "Je transcris…" }[s] || "");
  };
  const marks = () => { $(".mt-mark small", root).textContent = M.ear.data.marks.length || ""; };
  const all = [...M.ear.data.segs.map((s) => [s.t, row(s)]), ...M.ear.data.marks.map((m) => [m.t, star(m)])].sort((a, b) => a[0] - b[0]);
  flow.append(...all.map((x) => x[1])); marks(); part(M.part); state(M.ear.state || "listen", M.msg); $(".mt-title", root).value = M.ear.data.title; requestAnimationFrame(() => { flow.scrollTop = flow.scrollHeight; });
  const off = M.on((k, a, b) => {
    if (k === "seg") put(row(a)); if (k === "part") part(a); if (k === "state") state(a, b); if (k === "net") state(M.ear.state, "");
    if (k === "mark") { put(star(a)); marks(); } if (k === "level") live.style.setProperty("--lv", Math.max(0, Math.min(1, a)).toFixed(2)); if (k === "tick") $$(".mt-clock").forEach((x) => (x.textContent = clock(a)));
  });
  $(".mt-title", root).oninput = (e) => M.ear.setTitle(e.target.value.trim());
  // écran sombre : la batterie tient, le gros bouton « Repère » reste
  const dim = () => {
    const d = el(`<div class="mt-dim" role="dialog" aria-label="Écran sombre"><b class="mt-clock mono">${clock(M.ear.now())}</b><button type="button" class="mt-mark" data-m>${icon("pin")}<span>Repère</span></button><button type="button" class="btn ghost" data-x>Rallumer l'écran</button></div>`);
    $("[data-m]", d).onclick = () => { M.mark(); d.classList.add("hit"); setTimeout(() => d.classList.remove("hit"), 500); }; $("[data-x]", d).onclick = () => { haptic(6); d.remove(); }; document.body.append(d); $("[data-m]", d).focus();
  };
  root.onclick = async (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a; if (!a || busy) return;
    if (a === "mark") M.mark(); if (a === "dim") { haptic(6); dim(); }
    if (a === "pause") { if (M.ear.state === "error") M.ear.start(); else M.pause(); }
    if (a === "end") {
      haptic(10);
      if (!M.ear.data.segs.length && !M.part) { if (await confirmSheet({ title: "Arrêter l'écoute ?", text: "Rien n'a encore été entendu : rien ne sera gardé.", ok: "Arrêter" })) { await M.cancel(); location.replace("#/reunions"); } return; }
      busy = true; $("[data-a=end]", root).disabled = true; st.textContent = t("Claude résume la réunion…");
      try { const { id } = await M.finish(); location.replace(`#/reunions/${id}`); } catch (x) { toast(x.message, { kind: "err", ms: 6000 }); location.replace("#/reunions"); }
    }
  };
  return { leave() { off(); $(".mt-dim")?.remove(); } };
}

// ------------------------------------------------------------------ une réunion
async function detail(root, { setBar, query }, id) {
  setBar({ title: "Réunion", eyebrow: "Compte rendu", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll mt-doc">${skeleton(4, "card")}</div>`;
  const box = $(".mt-doc", root); let e = null, pc = query.get("pc") || undefined, tab = "cr", timer = 0, gone = false;
  const find = async () => { try { return await cb.carnetGet(id, pc); } catch (x) { if (x.status !== 404 || pc) throw x; const r = (await cb.carnet()).entries.find((y) => y.id === id); if (!r) throw x; pc = r.pc; return cb.carnetGet(id, pc); } };
  const save = async (b) => { try { e = await cb.carnetAct(id, "edit", b, pc); } catch (x) { toast(x.message, { kind: "err" }); } };
  const jump = (n) => { haptic(6); tab = "tr"; paint(); const p = $(`[data-seg="${n}"]`, box); if (p) { p.scrollIntoView({ block: "center" }); p.classList.add("flash"); setTimeout(() => p.classList.remove("flash"), 2200); } };
  const at = (n) => (Number.isInteger(n) && e.segs[n] ? `<button type="button" class="mt-at mono" data-jump="${n}" aria-label="Aller au passage, ${clock(e.segs[n].t)}">${clock(e.segs[n].t)}</button>` : "");
  /** Un texte qui se corrige là où il est. */
  const live = (node, done, multi) => { node.contentEditable = "plaintext-only"; const was = node.textContent; node.onblur = () => { const v = node.textContent.trim(); if (v !== was.trim()) done(v); }; if (!multi) node.onkeydown = (k) => { if (k.key === "Enter") { k.preventDefault(); node.blur(); } }; };

  function rowsOf(key, title, add) {
    const rows = e[key] || [], s = el(`<section class="mt-sec" data-k="${key}"><h2>${title}<span class="count">${rows.length || ""}</span></h2><ul></ul><button type="button" class="btn small ghost" data-new>${icon("plus")}${add}</button></section>`), ul = $("ul", s);
    if (!rows.length) ul.append(el(`<li class="mt-empty">Rien de relevé.</li>`));
    rows.forEach((r, i) => {
      const act = key === "actions";
      const li = el(`<li class="${r.done ? "done" : ""}">${act ? `<label class="mt-ck"><input type="checkbox" ${r.done ? "checked" : ""}><span class="sr-only">Action faite</span></label>` : ""}<div><p data-nt></p>${act ? `<span class="mt-who" data-nt></span>` : ""}</div>${at(r.seg)}
        ${act ? `<button type="button" class="icon-btn" data-task aria-label="${r.task ? "Voir la tâche" : "En faire une tâche"}">${icon("tasks")}</button>` : ""}<button type="button" class="icon-btn" data-del aria-label="Retirer cette ligne">${icon("x")}</button></li>`);
      const p = $("p", li); p.textContent = r.text; live(p, (v) => { if (v) rows[i].text = v; else rows.splice(i, 1); save({ [key]: rows }).then(paint); });
      if (act) {
        $(".mt-who", li).textContent = [r.who, r.due, r.task].filter(Boolean).join(" · ");
        $("input", li).onchange = (x) => { haptic(8); rows[i].done = x.target.checked; li.classList.toggle("done", x.target.checked); save({ actions: rows }); };
        const tk = $("[data-task]", li); tk.classList.toggle("on", !!r.task);
        tk.onclick = async () => { haptic(8); if (r.task) { location.hash = "#/taches"; return; } try { const d = await cb.carnetAct(id, "task", { n: i }, pc); e = await cb.carnetGet(id, pc); paint(); toast(`Tâche ${d.task} créée.`, { action: "Voir", onAction: () => { location.hash = "#/taches"; } }); } catch (x) { toast(x.message, { kind: "err" }); } };
      }
      $("[data-del]", li).onclick = () => { haptic(6); rows.splice(i, 1); save({ [key]: rows }).then(paint); };
      ul.append(li);
    });
    $("[data-new]", s).onclick = () => {
      haptic(6); $(".mt-empty", ul)?.remove(); const li = el(`<li class="mt-new"><div><p contenteditable="plaintext-only" data-nt aria-label="Nouvelle ligne"></p></div></li>`), p = $("p", li); ul.append(li); p.focus();
      p.onkeydown = (k) => { if (k.key === "Enter") { k.preventDefault(); p.blur(); } }; p.onblur = () => { const v = p.textContent.trim(); if (!v) { li.remove(); return; } save({ [key]: [...(e[key] || []), { text: v }] }).then(paint); };
    };
    return s;
  }

  function report(host) {
    const s = el(`<section class="mt-sec mt-resume"><h2>Résumé<button type="button" class="icon-btn" data-ed aria-label="Modifier le résumé">${icon("pencil")}</button></h2><div class="md" data-nt></div></section>`); $(".md", s).innerHTML = md(e.summary || "");
    $("[data-ed]", s).onclick = () => {
      haptic(6); const ta = el(`<textarea class="nt-text" rows="4" aria-label="Résumé" data-nt></textarea>`); ta.value = e.summary || ""; $(".md", s).replaceWith(ta); growing(ta); ta.focus(); $("[data-ed]", s).hidden = true;
      ta.onblur = async () => { if (ta.value.trim() !== (e.summary || "").trim()) await save({ summary: ta.value }); paint(); };
    };
    host.append(s, rowsOf("actions", "Actions", "Ajouter une action"), rowsOf("decisions", "Décisions", "Ajouter une décision"), rowsOf("questions", "Questions ouvertes", "Ajouter une question"));
    if (e.highlights?.length) { const h = el(`<section class="mt-sec"><h2>Vos repères</h2><ul></ul></section>`); e.highlights.forEach((r) => { const li = el(`<li>${icon("pin")}<div><p data-nt></p></div>${at(r.seg)}</li>`); $("p", li).textContent = r.text; $("ul", h).append(li); }); host.append(h); }
    if (e.topics?.length) {
      const h = el(`<section class="mt-sec mt-topics"><h2>Sujets</h2></section>`);
      e.topics.forEach((tp, i) => { const d = el(`<details open><summary><b data-nt></b>${at(tp.seg)}</summary><ul data-nt></ul></details>`); $("b", d).textContent = tp.title; tp.points.forEach((x, j) => { const li = el(`<li></li>`); li.textContent = x; live(li, (v) => { if (v) e.topics[i].points[j] = v; else e.topics[i].points.splice(j, 1); save({ topics: e.topics }).then(paint); }); $("ul", d).append(li); }); h.append(d); });
      host.append(h);
    }
    const src = el(`<section class="mt-sec mt-src"><h2>Sources</h2><ul></ul></section>`);
    if (e.searching) $("ul", src).append(el(`<li class="mt-empty">Claude cherche des sources sur le web…</li>`));
    (e.sources || []).forEach((x) => { const li = el(`<li><div><a target="_blank" rel="noopener noreferrer" data-nt></a><p data-nt></p><small class="mono"></small></div><button type="button" class="icon-btn" data-del aria-label="Retirer cette source">${icon("x")}</button></li>`); $("a", li).textContent = x.title; $("a", li).href = x.url; $("p", li).textContent = x.why || ""; try { $("small", li).textContent = new URL(x.url).hostname.replace(/^www\./, ""); } catch { /* adresse étrange */ }
      $("[data-del]", li).onclick = () => { haptic(6); save({ sources: e.sources.filter((y) => y.url !== x.url) }).then(paint); }; $("ul", src).append(li); });
    if (e.searching || e.sources?.length) host.append(src);
  }

  function transcript(host) {
    const marks = [...(e.marks || [])].sort((a, b) => a.t - b.t);
    host.append(el(`<label class="search mt-find">${icon("search")}<span class="sr-only">Chercher dans la transcription</span><input type="search" placeholder="Chercher dans la transcription" autocomplete="off"></label>`));
    const ol = el(`<div class="mt-flow still"></div>`); let k = 0;
    e.segs.forEach((s, n) => {
      const next = e.segs[n + 1]?.t ?? Infinity, p = el(`<p data-seg="${n}"><time class="mono">${clock(s.t)}</time><span data-nt></span></p>`), tx = $("span", p); tx.textContent = s.text; tx.setAttribute("aria-label", t("Passage, modifiable")); live(tx, (v) => { if (v) save({ seg: { n, text: v } }); else tx.textContent = s.text; });
      ol.append(p); while (k < marks.length && marks[k].t < next) ol.append(el(`<p class="mt-star">${icon("pin")}<span>Repère</span><time class="mono">${clock(marks[k++].t)}</time></p>`));
    });
    host.append(ol);
    $(".mt-find input", host).oninput = (x) => { const q = x.target.value.trim().toLowerCase(); let first = null; $$("[data-seg]", ol).forEach((p) => { const hit = q.length > 1 && p.textContent.toLowerCase().includes(q); p.classList.toggle("hit", hit); p.hidden = q.length > 1 && !hit; if (hit && !first) first = p; }); $$(".mt-star", ol).forEach((p) => (p.hidden = q.length > 1)); };
  }

  function questions(host) {
    const f = el(`<form class="mt-ask"><label class="sr-only" for="mt-qq">Votre question sur cette réunion</label><textarea id="mt-qq" rows="2" maxlength="1000" placeholder="Qu'est-ce qui a été dit sur… ?"></textarea><button type="submit" class="btn primary">${icon("send")}Demander</button></form>`), log = el(`<div class="mt-qa"></div>`);
    const one = (a) => { const d = el(`<article><h3 data-nt></h3><div class="md" data-nt></div><p class="mt-ats"></p></article>`); $("h3", d).textContent = a.q; $(".md", d).innerHTML = md(a.a); $(".mt-ats", d).innerHTML = a.segs?.length ? `<span>Passages</span>` + a.segs.map(at).join("") : ""; return d; };
    [...(e.asked || [])].reverse().forEach((a) => log.append(one(a)));
    f.onsubmit = async (x) => {
      x.preventDefault(); const ta = $("textarea", f), q = ta.value.trim(), b = $("button", f); if (!q) return; haptic(10); b.disabled = true; const w = el(`<article class="wait"><h3 data-nt></h3><p>Claude relit la réunion…</p></article>`); $("h3", w).textContent = q; log.prepend(w);
      try { const a = await cb.carnetAct(id, "ask", { q }, pc); if (a.error) throw new Error(a.error); e.asked = [...(e.asked || []), a]; w.replaceWith(one(a)); ta.value = ""; } catch (err) { w.remove(); toast(err.message, { kind: "err" }); } finally { b.disabled = false; }
    };
    host.append(f, log);
  }

  function paint() {
    if (gone) return;
    const y = box.scrollTop, st = e.state, words = e.segs.reduce((a, s) => a + s.text.split(/\s+/).length, 0);
    box.innerHTML = `<header class="mt-dh"><h1 class="display small" data-nt></h1><p class="sub">${esc(day(e.created))} · ${esc(hour(e.created))} · ${dur(e.dur || 0)} · ${words} ${t("mots")}</p></header>`;
    const h = $("h1", box); h.textContent = e.title || t("Réunion sans titre"); live(h, (v) => v ? save({ title: v }) : paint());
    if (st !== "done") {
      const w = el(`<div class="nt-pend" data-st="${st}"><span class="nt-pi">${icon(st === "work" ? "wand" : "alert")}</span><div><b>${st === "work" ? "Claude résume la réunion…" : st === "rec" ? "Écoute en cours" : "Réunion à résumer"}</b><small>${esc(e.error ? t(e.error) : t(st === "work" ? "Vous pouvez quitter cet écran : une notification vous préviendra." : "La transcription est gardée."))}</small></div>${st === "work" || st === "rec" ? "" : `<button type="button" class="btn small primary" data-go>Résumer</button>`}</div>`);
      const go = $("[data-go]", w); if (go) go.onclick = async () => { haptic(8); go.disabled = true; try { await cb.carnetFinish(id, pc); await load(); } catch (x) { toast(x.message, { kind: "err" }); go.disabled = false; } };
      box.append(w);
      if (!e.summary) tab = "tr";
    }
    const tabs = [["cr", "Compte rendu"], ["tr", "Transcription"], ["q", "Questions"]].filter(([k]) => k !== "cr" || e.summary);
    box.append(el(`<div class="mt-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${tab === k}" data-tab="${k}">${l}</button>`).join("")}</div>`));
    const host = el(`<div class="mt-pane" role="tabpanel"></div>`); box.append(host); ({ cr: report, tr: transcript, q: questions })[tab](host);
    box.append(el(`<div class="nt-more"><button type="button" class="btn small ghost" data-a="copy">${icon("copy")}Copier</button><button type="button" class="btn small ghost" data-a="share">${icon("share")}Partager</button><button type="button" class="btn small ghost" data-a="file">${icon("download")}Exporter</button>
      <button type="button" class="btn small ghost" data-a="chat">${icon("chat")}En parler avec Claude</button>${st === "done" ? `<button type="button" class="btn small ghost" data-a="again">${icon("refresh")}Refaire le résumé</button>` : ""}<button type="button" class="btn small ghost danger" data-a="del">${icon("trash")}Supprimer</button></div>`));
    box.scrollTop = y;
  }
  box.onclick = async (ev) => {
    const j = ev.target.closest("[data-jump]"); if (j) { ev.preventDefault(); return jump(+j.dataset.jump); }
    const tb = ev.target.closest("[data-tab]"); if (tb) { haptic(5); tab = tb.dataset.tab; paint(); return; }
    const a = ev.target.closest(".nt-more [data-a]")?.dataset.a; if (!a) return; haptic(8);
    try {
      if (["copy", "share", "file"].includes(a)) return await exportDoc(id, pc, a);
      if (a === "del") return await removeEntry({ id, pc, kind: "reunion" }, () => { if (!gone) location.replace("#/reunions"); });
      if (a === "again") { if (!(await confirmSheet({ title: "Refaire le résumé ?", text: "Le compte rendu actuel, vos corrections comprises, sera remplacé. La transcription ne change pas.", ok: "Refaire" }))) return; await cb.carnetFinish(id, pc); return await load(); }
      if (a === "chat") { const d = await cb.carnetExport(id, "fr", pc, 0); location.hash = "#/chat/new?" + new URLSearchParams({ text: `${t("Voici le compte rendu d'une réunion. Aide-moi à en faire la suite.")}\n\n${d.markdown}`.slice(0, 12000) }); }
    } catch (x) { toast(x.message, { kind: "err" }); }
  };
  async function load() {
    clearTimeout(timer);
    try { e = await find(); if (gone || !root.isConnected) return; if (!document.activeElement?.isContentEditable && document.activeElement?.tagName !== "TEXTAREA") { const was = tab; if (e.summary && box.dataset.seen !== "1") { tab = "cr"; box.dataset.seen = "1"; } else tab = was; paint(); } }
    catch (x) { box.innerHTML = `<p class="note" role="alert">${esc(x.message)}</p><a class="btn" href="#/reunions">Toutes les réunions</a>`; return; }
    if (e.state === "work" || e.searching) timer = setTimeout(load, 2500);
  }
  await load();
  return { leave() { gone = true; clearTimeout(timer); } };
}
