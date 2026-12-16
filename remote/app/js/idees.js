// Mes idées (2.33) : dicter sans s'arrêter, dans la conversation ou depuis l'écran Notes. Le texte s'écrit en direct ; à la fin,
// Claude sépare les idées, les améliore, les complète et les range par projet. En option, il propose des idées pendant la dictée,
// à l'écran et à voix haute : ce qui manque, ce à quoi Monsieur n'a pas pensé. Une proposition gardée rejoint la dictée.
import { $, el, haptic, toast, confirmSheet } from "./ui.js";
import { icon } from "./icons.js";
import { cb } from "./claudy/api.js";
import { t } from "./i18n.js";
import { createEcoute, clock } from "./ecoute.js";
import { createSpeaker } from "./speech.js";
import { voiceOf } from "./voice.js";
import { hostBar, onHost } from "./screen.js";
import { noteSheet, projName } from "./carnet.js";
import { md } from "./md.js";

const PREF = "cbr.idees";
const prefs = () => { try { return { propose: false, aloud: true, ...JSON.parse(localStorage.getItem(PREF) || "{}") }; } catch { return { propose: false, aloud: true }; } };
const keepPref = (p) => { try { localStorage.setItem(PREF, JSON.stringify({ ...prefs(), ...p })); } catch { /* quota */ } };
const KIND = { idee: ["spark", "Idée"], manque: ["alert", "À ne pas oublier"], question: ["chat", "Question"] };
const words = (s) => s.split(/\s+/).filter(Boolean).length;

let live = null;
/** La dictée d'idées en cours, s'il y en a une. */
export const activeIdeas = () => live;

/** Ouvre la carte de dictée. mount(carte) la pose à l'écran ; onWork(note) : « Lancer le travail » ; onClose : la carte s'en va. */
export async function startIdeas({ mount, session = null, cwd = null, projectName = "", onWork, onClose }) {
  if (live) { live.el.isConnected ? live.el.scrollIntoView({ block: "nearest" }) : live.move({ mount, onWork, onClose }); return live; }
  const { activeCall } = await import("./call.js"), { activeMeeting } = await import("./reunion.js");
  if (activeCall()) { toast("Un appel est en cours : utilisez son mode Notes, ou raccrochez d'abord."); return null; }
  if (activeMeeting()) { toast("Une réunion est en cours d'écoute : terminez-la d'abord."); return null; }
  const P = prefs();
  const v = el(`<section class="idea" aria-label="Mes idées" data-st="listen">
    <header><span class="idea-dot" aria-hidden="true"></span><b>Mes idées</b><small class="mono idea-time">0:00</small><small class="idea-proj" data-nt></small>
      <button type="button" class="icon-btn" data-a="close" aria-label="Fermer la dictée">${icon("x")}</button></header>
    <p class="idea-state" role="status"></p>
    <div class="idea-text" tabindex="0" aria-label="Ce que vous dites"><p class="idea-hint">Parlez ou écrivez librement : plusieurs idées à la suite, dans le désordre. Claude les séparera et les rangera.</p></div>
    <ul class="idea-props" aria-label="Propositions de Claude" aria-live="polite" hidden></ul>
    <form class="idea-write" autocomplete="off"><textarea rows="2" enterkeyhint="send" placeholder="Ou écrivez une idée ici…" aria-label="Écrire une idée"></textarea><button type="submit" class="btn small" disabled>${icon("plus")}<span>Ajouter</span></button></form>
    <div class="idea-opts"><button type="button" role="switch" class="idea-sw" data-a="propose"><i></i><span>Claude propose des idées</span></button>
      <button type="button" role="switch" class="idea-sw" data-a="aloud"><i></i><span>À voix haute</span></button></div>
    <footer><button type="button" class="idea-mic" data-a="mic" aria-label="Mettre en pause">${icon("mic")}</button>
      <button type="button" class="btn primary" data-a="done">${icon("wand")}<span>Ranger mes idées</span></button></footer></section>`);
  $(".idea-proj", v).textContent = projectName;
  const box = $(".idea-text", v), props = $(".idea-props", v), stateEl = $(".idea-state", v);
  let draft = "", typedAt = 0, partEl = null, gone = false, asked = [], askedWords = 0, askedAt = 0, asking = false, timer = 0, voiced = [], hushed = 0;
  const follow = () => { box.scrollTop = box.scrollHeight; };
  const say = (s) => { stateEl.textContent = t(s); };
  const speaker = createSpeaker({ onIdle: () => { clearTimeout(hushed); if (!gone) ear.hush(false); }, onError: () => {} });

  const ear = createEcoute({ kind: "dictee", session, cwd,
    onPartial: (p) => {
      $(".idea-hint", box)?.remove();
      if (!p) { partEl?.remove(); partEl = null; return; }
      if (!partEl) { partEl = el(`<p class="part" data-nt></p>`); box.append(partEl); }
      partEl.textContent = p; follow();
    },
    onSeg: (s) => {
      $(".idea-hint", box)?.remove();
      const p = el(`<p data-nt></p>`); p.textContent = s.text; p.contentEditable = "plaintext-only"; p.setAttribute("aria-label", "Passage dicté, modifiable");
      p.onblur = () => { const n = ear.data.segs.indexOf(s), x = p.textContent.trim(); if (n < 0) return; if (x) ear.edit(n, x); else { ear.drop(n); p.remove(); } };
      partEl ? partEl.before(p) : box.append(p); follow(); bar();
    },
    onLevel: (l) => v.style.setProperty("--lv", Math.max(0, Math.min(1, l)).toFixed(2)),
    onState: (s, msg) => {
      v.dataset.st = s; const m = $("[data-a=mic]", v); m.setAttribute("aria-label", t(s === "pause" || s === "error" ? "Reprendre" : "Mettre en pause")); m.innerHTML = icon(s === "pause" || s === "error" ? "play" : "mic");
      say(msg || { listen: "Je vous écoute.", pause: "En pause.", quiet: "Claude parle…", busy: "Je transcris…" }[s] || ""); bar();
    },
    onNet: (ok) => toast(ok ? "Connexion revenue : votre dictée est sur le PC." : "Réseau coupé : votre dictée est gardée ici, continuez.") });

  // la dictée continue écran éteint ou dans une autre application : la barre du téléphone la représente
  function bar() { if (window.CBNative && !gone) hostBar({ on: ear.on, kind: "dictee", l: { title: t("Dictée en cours"), mute: t(ear.paused ? "Reprendre" : "Pause"), end: t("Ranger") }, name: t("Mes idées"), muted: ear.paused, notes: true, share: false, t0: Date.now() - ear.now(), state: "listen", text: stateEl.textContent, ask: "", card: ear.data.segs.length ? { n: ear.data.segs.length, k: "note", t: ear.data.segs.at(-1).text.slice(-300) } : null }); }
  const offHost = onHost((m) => { if (m.t !== "bar" || gone) return; if (m.a === "mute") ear.pause(); if (m.a === "end" || m.a === "notes") finish(); });

  // ------------------------------------------------------------ Claude propose pendant que Monsieur parle
  const paintOpts = () => {
    $("[data-a=propose]", v).setAttribute("aria-checked", String(P.propose));
    const a = $("[data-a=aloud]", v); a.hidden = !P.propose; a.setAttribute("aria-checked", String(P.aloud));
  };
  const propose = async () => {
    // 2.33.1 : il propose aussi quand Monsieur écrit (micro en pause ou non) ; le silence compte pour la voix ET pour le clavier
    const typing = Date.now() - typedAt < 60000;
    if (!P.propose || asking || gone || !ear.on || (ear.paused && !typing)) return;
    const said = draft.trim() ? ear.text + "\n" + draft.trim() : ear.text, n = words(said), fresh = n - askedWords, idle = Math.min(ear.paused ? Infinity : ear.idle, typedAt ? Date.now() - typedAt : Infinity);
    if (n < 8 || Date.now() - askedAt < 9000 || idle < 1500 || !(fresh >= 18 || (fresh >= 7 && idle > 4500))) return;
    asking = true; askedAt = Date.now(); const last = said.split(/\s+/).slice(-Math.max(12, fresh)).join(" "); askedWords = n; v.classList.add("thinking");
    try {
      const r = await cb.carnetSuggest({ said, last, before: asked, session: ear.data.session || undefined, cwd: ear.data.cwd || undefined });
      if (gone || !P.propose) return;
      if (r.error) { P.propose = false; paintOpts(); toast(r.error, { kind: "err" }); return; }
      for (const x of r.ideas || []) { asked.push(x.text); show(x); }
      if (P.aloud && r.ideas?.length) { voiced = r.ideas.map((x) => x.text); aloud(); }
    } catch { /* prochaine fois */ } finally { asking = false; v.classList.remove("thinking"); }
  };
  const aloud = () => {   // jamais par-dessus la voix de Monsieur : s'il parle encore, la proposition reste à l'écran
    if (!voiced.length || gone || ear.paused) return;
    if (ear.idle < 1100) { const since = Date.now(); const w = setInterval(() => { if (gone || Date.now() - since > 6000) { clearInterval(w); voiced = []; } else if (ear.idle >= 1100) { clearInterval(w); aloud(); } }, 300); return; }
    const x = voiced; voiced = []; ear.hush(true); clearTimeout(hushed);
    hushed = setTimeout(() => ear.hush(false), 5000 + x.join(" ").length * 120);   // une voix qui ne rend jamais la main ne laisse pas le micro fermé
    try { speaker.say(x, voiceOf("")); } catch { ear.hush(false); }
  };
  function show(x) {
    const [ic, name] = KIND[x.type] || KIND.idee;
    const li = el(`<li data-k="${x.type}"><span class="idea-k">${icon(ic)}<span>${name}</span></span><p data-nt></p><div><button type="button" class="btn small" data-keep>${icon("plus")}Garder</button><button type="button" class="icon-btn" data-no aria-label="Ignorer cette proposition">${icon("x")}</button></div></li>`);
    $("p", li).textContent = x.text;
    const out = () => { li.remove(); props.hidden = !props.children.length; };
    $("[data-keep]", li).onclick = () => { haptic(8); ear.say(t(x.type === "question" ? "Question à trancher : " : "Je garde cette idée : ") + x.text); askedWords = words(ear.text); out(); };
    $("[data-no]", li).onclick = () => { haptic(5); out(); };
    props.prepend(li); props.hidden = false; while (props.children.length > 4) props.lastElementChild.remove();
  }

  // ------------------------------------------------------------ fin : Claude range
  const close = () => { if (gone) return; gone = true; live = null; clearInterval(timer); clearTimeout(hushed); speaker.close(); offHost(); if (window.CBNative) hostBar({ on: false }); removeEventListener("hashchange", away); v.classList.add("out"); setTimeout(() => v.remove(), 180); onClose?.(); };
  const away = () => setTimeout(() => {   // une nouvelle conversation qui reçoit son numéro garde la carte ; un autre écran l'arrête, sans rien perdre
    if (gone || v.isConnected) return;
    const had = ear.data.segs.length && ear.on; if (ear.on) ear.stop(); close(); if (had) toast("Dictée arrêtée et gardée : retrouvez-la dans Notes.");
  }, 400);
  async function finish() {
    if (v.classList.contains("work") || gone) return;
    addDraft();
    if (v.contains(document.activeElement)) document.activeElement.blur();   // une correction en cours est prise en compte
    v.classList.add("work"); v.dataset.st = "work"; speaker.stop(); clearInterval(timer); say("Claude sépare, améliore et range vos idées…");
    const btn = $("[data-a=done]", v); btn.disabled = true;
    try {
      await ear.finish(); if (window.CBNative) hostBar({ on: false });
      results(await waitDone(ear.data.id, ear.data.pc));
    } catch (e) {
      v.classList.remove("work"); btn.disabled = false; v.dataset.st = "error"; say(e.message); $("[data-a=mic]", v).hidden = !ear.data.segs.length;
      if (ear.data.segs.length) { $("span", btn).textContent = t("Réessayer"); btn.onclick = () => retry(); }
    }
  }
  async function retry() {
    const btn = $("[data-a=done]", v); btn.disabled = true; v.classList.add("work"); v.dataset.st = "work"; say("Claude sépare, améliore et range vos idées…");
    try { if (ear.on) { await ear.finish(); } else await cb.carnetFinish(ear.data.id, ear.data.pc); results(await waitDone(ear.data.id, ear.data.pc)); }
    catch (e) { v.classList.remove("work"); btn.disabled = false; v.dataset.st = "error"; say(e.message); }
  }
  function results(d) {
    v.classList.remove("work"); v.classList.add("sorted"); v.dataset.st = "done"; haptic([8, 40, 8]);
    const n = d.notes.length; say(n > 1 ? `${n} idées rangées.` : "Votre idée est rangée.");
    const ul = el(`<ul class="idea-notes"></ul>`);
    d.notes.forEach((x) => {
      const li = el(`<li><div class="idea-nh"><b data-nt></b><span class="idea-where">${icon("folder")}<span data-nt></span></span></div><div class="idea-nb md" data-nt></div><div class="idea-na" hidden><span>${icon("spark")}Proposé par Claude</span><ul data-nt></ul></div>
        <div class="idea-nf"><button type="button" class="btn small" data-w>${icon("send")}<span>Lancer le travail</span></button><button type="button" class="btn small ghost" data-e>${icon("pencil")}Ouvrir</button></div></li>`);
      const paint = () => {
        $("b", li).textContent = x.title; $(".idea-where span", li).textContent = projName(x) || t("Sans projet"); $(".idea-nb", li).innerHTML = md(x.text || "");
        $(".idea-na", li).hidden = !x.added?.length; $(".idea-na ul", li).replaceChildren(...(x.added || []).map((a) => { const i = el(`<li></li>`); i.textContent = a; return i; }));
      };
      paint(); x.pc = ear.data.pc;
      $("[data-w]", li).onclick = () => { haptic(8); close(); onWork?.(x); };
      $("[data-e]", li).onclick = () => { haptic(6); noteSheet(x, { onWork: onWork && ((y) => { close(); onWork(y); }), onChange: (y) => { if (!y) { li.remove(); if (!ul.children.length) close(); } else { Object.assign(x, y); paint(); } } }); };
      ul.append(li);
    });
    box.replaceWith(ul); props.remove(); $(".idea-opts", v).remove(); $(".idea-write", v).remove();
    $("footer", v).replaceChildren(el(`<a class="btn ghost" href="#/notes">${icon("bulb")}<span>Voir mes notes</span></a>`), el(`<button type="button" class="btn primary" data-a="ok">${icon("check")}<span>Terminé</span></button>`));
    v.scrollIntoView?.({ block: "nearest" });
  }

  v.onclick = async (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a; if (!a) return;
    haptic(8);
    if (a === "mic") { if (ear.state === "error") { ear.start(); timer ||= setInterval(tick, 500); } else ear.pause(); }
    if (a === "propose") { P.propose = !P.propose; keepPref({ propose: P.propose }); paintOpts(); if (P.propose) { askedAt = 0; askedWords = Math.max(0, words(ear.text) - 18); } else { speaker.stop(); ear.hush(false); } }
    if (a === "aloud") { P.aloud = !P.aloud; keepPref({ aloud: P.aloud }); paintOpts(); if (!P.aloud) { speaker.stop(); ear.hush(false); } }
    if (a === "done" && !$("[data-a=done]", v).onclick) finish();
    if (a === "ok") close();
    if (a === "close") {
      if (v.classList.contains("sorted") || !ear.data.segs.length) { if (!v.classList.contains("sorted")) ear.discard(); close(); return; }
      if (v.classList.contains("work")) { close(); toast("Claude finit de ranger : retrouvez vos idées dans Notes."); return; }
      const was = ear.paused; ear.pause(true);
      if (await confirmSheet({ title: "Abandonner cette dictée ?", text: "Rien ne sera rangé. Pour garder vos idées, choisissez « Ranger mes idées ».", ok: "Abandonner", danger: true })) { ear.discard(); close(); } else if (!was) ear.pause(false);
    }
  };
  // ------------------------------------------------------------ écrire à la main (2.33.1) : même carte, même rangement
  const form = $(".idea-write", v), field = $("textarea", form), addBtn = $("button", form);
  const fit = () => { field.style.height = "auto"; field.style.height = Math.min(field.scrollHeight, 140) + "px"; addBtn.disabled = !field.value.trim(); };
  function addDraft() { const x = field.value.trim(); if (!x) return; ear.say(x); field.value = ""; draft = ""; typedAt = Date.now(); fit(); }
  field.oninput = () => { draft = field.value; typedAt = Date.now(); fit(); };
  field.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
  form.onsubmit = (e) => { e.preventDefault(); haptic(8); addDraft(); field.focus(); };
  const tick = () => { $(".idea-time", v).textContent = clock(ear.now()); propose(); };
  paintOpts(); mount(v); timer = setInterval(tick, 500); addEventListener("hashchange", away);
  live = { el: v, finish, close, /** L'écran a changé : la carte y continue. */ move(o) { onWork = o.onWork; onClose = o.onClose; o.mount(v); follow(); }, get ear() { return ear; } };
  ear.start();
  return live;
}

/** Attend que Claude ait fini (dictée rangée, réunion résumée). */
export async function waitDone(id, pc, tries = 240) {
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, i < 5 ? 700 : 1500));
    let e = null; try { e = await cb.carnetGet(id, pc); } catch (x) { if (x.status) throw x; continue; }
    if (e.state === "done") return e;
    if (e.state === "fail" || e.state === "cut") throw new Error(e.error || "Claude n'a pas pu finir ce travail. Le texte est gardé : réessayez.");
  }
  throw new Error("Claude met plus de temps que prévu : le résultat arrivera dans Notes.");
}
