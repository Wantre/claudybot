// Écoute longue (2.33) : la même pour les idées dictées et les réunions. La reconnaissance du téléphone s'arrête à chaque silence :
// on la relance sans fin, on date chaque passage, et tout part au PC au fil de l'eau (carnet.py). Rien ne se perd : ni une coupure
// de réseau, ni la fermeture de l'application (une copie reste sur l'appareil jusqu'à ce que le PC ait tout reçu).
import { createListener, prepareStt } from "./speech.js";
import { cb } from "./claudy/api.js";
import { cfg } from "./api.js";
import { locale } from "./i18n.js";

const N = () => window.CBNative || null;
const hex = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const newId = (kind) => (kind === "reunion" ? "r" : "d") + hex();
export const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600); return (h ? `${h}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}` : `${Math.floor(s / 60)}`) + ":" + String(s % 60).padStart(2, "0"); };

// ------------------------------------------------------------------ envoi au PC, avec copie sur l'appareil
const KEY = "cbr.carnet.";
const keep = (d) => { try { localStorage.setItem(KEY + d.id, JSON.stringify(d)); } catch { /* quota : le PC a déjà l'essentiel */ } };
const drop = (id) => { try { localStorage.removeItem(KEY + id); } catch { /* ignore */ } };
const push = (d, from) => cb.carnetSegs(d.id, { from, segs: d.segs.slice(from), marks: d.marks, dur: d.dur, lang: d.lang, session: d.session || undefined, cwd: d.cwd || undefined, title: d.title || undefined, stop: d.stop || undefined }, d.pc);

/** Ce qui n'a pas pu partir (réseau coupé, application fermée) est renvoyé. skip : l'écoute en cours. */
export async function flushKept(skip) {
  for (const k of Object.keys(localStorage).filter((x) => x.startsWith(KEY))) {
    let d = null; try { d = JSON.parse(localStorage.getItem(k)); } catch { /* illisible */ }
    if (!d?.id || d.id === skip) { if (!d?.id) localStorage.removeItem(k); continue; }
    if (!d.segs.length) { drop(d.id); continue; }
    try { await push({ ...d, stop: true }, 0); if (d.end) await cb.carnetFinish(d.id, d.pc).catch(() => {}); drop(d.id); } catch (e) { if (e.status === 400 || e.status === 404) drop(d.id); }
  }
}

function createSync(d, onNet) {
  let sent = 0, busy = null, again = false, timer = 0, ok = true;
  const go = async () => {
    if (busy) { again = true; return busy; }
    busy = (async () => {
      do {
        again = false;
        const from = sent, n = d.segs.length;
        try { await push(d, from); sent = n; if (!ok) onNet?.(ok = true); }
        catch (e) { if (ok) onNet?.(ok = false); if (e.status) throw e; return false; }
      } while (again);
      return true;
    })().finally(() => { busy = null; });
    return busy;
  };
  return {
    /** Quelque chose a changé : copie locale tout de suite, envoi groupé ensuite. */
    touch(soon = 4000) { keep(d); clearTimeout(timer); timer = setTimeout(() => go().catch(() => {}), soon); },
    /** Écoute quittée sans ranger : le PC le sait tout de suite (entrée « à ranger »), et les écrans ouverts se mettent à jour. */
    async left() { clearTimeout(timer); d.stop = true; keep(d); try { if (await go()) drop(d.id); } catch { /* la copie reste ici */ } dispatchEvent(new CustomEvent("cbr-carnet")); },
    edited(n) { sent = Math.min(sent, n); this.touch(); },
    async finish() {
      clearTimeout(timer); d.end = true; keep(d);
      for (let i = 0; ; i++) { if (await go()) break; if (i >= 3) throw new Error("Le PC ne répond pas. Tout est gardé ici et partira dès son retour."); await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
      const r = await cb.carnetFinish(d.id, d.pc); drop(d.id); return r;
    },
    cancel() { clearTimeout(timer); drop(d.id); },
  };
}

// ------------------------------------------------------------------ écoute
/** kind : "dictee" ou "reunion". Rappels : onPartial(texte), onSeg(passage, n), onLevel(0..1), onState(état, message), onNet(bool).
 *  États : listen, pause, quiet (Claude parle), busy (un modèle du PC transcrit), error. */
export function createEcoute({ kind, session = null, cwd = null, silence = 1100, onPartial, onSeg, onLevel, onState, onNet }) {
  const d = { id: newId(kind), pc: cfg.pc || undefined, lang: locale(), session, cwd, segs: [], marks: [], dur: 0, title: "" };
  const sync = createSync(d, onNet);
  let on = false, paused = false, quiet = false, lst = null, part = "", partAt = 0, pend = 0, heardAt = 0, t0 = 0, acc = 0, retry = 250, wake = null, state = "", beat = 0;
  const now = () => acc + (t0 ? Date.now() - t0 : 0);
  const run = (go) => { if (go && !t0) t0 = Date.now(); if (!go && t0) { acc += Date.now() - t0; t0 = 0; } };
  const set = (s, msg) => { if (s === state && !msg) return; state = s; onState?.(s, msg || ""); };
  const seg = (text, at) => {
    text = text.trim(); if (!text) return;
    at = Math.max(at, d.segs.at(-1)?.t || 0);   // jamais avant le passage précédent
    d.segs.push({ t: Math.round(at), text }); d.dur = Math.round(now()); heardAt = Date.now();
    onSeg?.(d.segs[d.segs.length - 1], d.segs.length - 1); sync.touch();
  };
  const cut = () => { const p = part; part = ""; onPartial?.(""); if (p && p !== "…") seg(p, partAt); };   // coupé en pleine phrase : ce qui était entendu reste
  const open = () => {
    if (!on || paused || quiet || lst) return;
    const l = createListener({
      silence, auto: true, long: true, onLevel,
      onPartial: (t) => { if (!part) partAt = now(); part = t; heardAt = Date.now(); retry = 250; onPartial?.(t); },
      onFinal: (t) => { const at = part ? partAt : Math.max(0, now() - 1500); part = ""; onPartial?.(""); retry = 250; if (t) seg(t, at); },
      onBusy: (b) => { pend += b ? 1 : -1; if (on && !paused && !quiet) set(b ? "busy" : "listen"); },
      onError: (msg, fatal) => { if (fatal && on) { on = false; run(false); lst = null; set("error", msg); release(); } else if (!/Rien entendu/.test(msg)) retry = Math.min(5000, retry * 2); },
      onEnd: () => { if (lst !== l) return; lst = null; if (l.kind === "phone") cut(); setTimeout(open, retry); },
    });
    lst = l;
    if (!l.start()) { lst = null; return; }
    set("listen");
  };
  const shut = (soft) => { const l = lst; lst = null; if (soft) l?.stop?.(); else l?.cancel(); cut(); };
  const lock = () => { try { if (document.visibilityState === "visible") navigator.wakeLock?.request("screen").then((w) => { if (on) wake = w; else w.release(); }).catch(() => {}); } catch { /* facultatif */ } };
  const back = () => { if (on && document.visibilityState === "visible") { lock(); open(); } };
  const release = () => { clearInterval(beat); document.removeEventListener("visibilitychange", back); try { wake?.release(); } catch { /* déjà */ } wake = null; try { N()?.callAudio?.(false); } catch { /* rien */ } };
  return {
    data: d, now,
    get on() { return on; }, get paused() { return paused; }, get state() { return state; },
    /** Silence depuis combien de temps (ms). */
    get idle() { return heardAt ? Date.now() - heardAt : now(); },
    get text() { return d.segs.map((s) => s.text).join("\n"); },
    async start() {
      on = true; run(true); document.addEventListener("visibilitychange", back); lock();
      beat = setInterval(() => { d.dur = Math.round(now()); if (!paused) sync.touch(0); }, 45000);   // le PC sait que l'écoute continue, même pendant un long silence
      await Promise.race([prepareStt(), new Promise((r) => setTimeout(r, 3000))]);
      open();
    },
    pause(v = !paused) { if (!on || v === paused) return paused; paused = v; run(!v); if (v) { shut(true); set("pause"); } else { set("listen"); open(); } return paused; },
    /** Claude parle : le micro se ferme pour ne pas s'entendre lui-même. */
    hush(v) { if (quiet === v) return; quiet = v; if (v) { shut(false); set("quiet"); } else if (on && !paused) { set("listen"); setTimeout(open, 200); } },
    /** Ajoute un passage écrit (proposition gardée, mot tapé). */
    say(text) { seg(text, now()); },
    mark(text = "") { const m = { t: Math.round(now()), text }; d.marks.push(m); sync.touch(500); return m; },
    unmark(m) { d.marks.splice(d.marks.indexOf(m), 1); sync.touch(500); },
    edit(n, text) { if (!d.segs[n]) return; d.segs[n].text = text; sync.edited(n); },
    drop(n) { if (!d.segs[n]) return; d.segs.splice(n, 1); sync.edited(n); },
    setTitle(t) { d.title = t; sync.touch(); },
    save() { sync.touch(0); },
    /** Arrêt : la dernière phrase est transcrite, puis Claude range ou résume. */
    async finish() {
      const pc = lst?.kind === "pc";
      if (on) { shut(true); on = false; run(false); release(); if (pc) await new Promise((r) => setTimeout(r, 800)); }
      for (let i = 0; i < 100 && pend > 0; i++) await new Promise((r) => setTimeout(r, 250));   // la dernière phrase revient du PC
      d.dur = Math.round(now());
      if (!d.segs.length) { sync.cancel(); throw new Error("Rien n'a été entendu."); }
      return sync.finish();
    },
    stop() { on = false; run(false); shut(false); release(); d.dur = Math.round(now()); return d.segs.length ? sync.left() : sync.cancel(); },
    async discard() { on = false; run(false); shut(false); release(); sync.cancel(); if (d.segs.length) await cb.carnetAct(d.id, "delete", {}, d.pc).catch(() => {}); },
  };
}
