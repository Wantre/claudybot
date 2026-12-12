// Réunion en cours d'écoute (2.33) : une seule à la fois, et elle continue quand on change d'écran, d'application ou qu'on éteint l'écran.
// L'écran Réunions l'affiche ; ailleurs, une pastille en haut la rappelle.
import { $, el, haptic, toast } from "./ui.js";
import { t } from "./i18n.js";
import { createEcoute, clock } from "./ecoute.js";
import { hostBar, onHost } from "./screen.js";

let cur = null;
/** L'écoute en cours, s'il y en a une. */
export const activeMeeting = () => cur;

export async function startMeeting({ title = "", cwd = null } = {}) {
  if (cur) return cur;
  const { activeCall } = await import("./call.js"), { activeIdeas } = await import("./idees.js");
  if (activeCall()) throw new Error("Un appel est en cours : raccrochez d'abord.");
  if (activeIdeas()) throw new Error("Une dictée est en cours : terminez-la d'abord.");
  const subs = new Set(), tell = (k, a, b) => subs.forEach((f) => f(k, a, b));
  let part = "", msg = "", timer = 0, net = true;
  const ear = createEcoute({ kind: "reunion", cwd, silence: 900,
    onPartial: (p) => { part = p; tell("part", p); },
    onSeg: (s, n) => { tell("seg", s, n); bar(); },
    onLevel: (v) => tell("level", v),
    onState: (s, m) => { msg = m; tell("state", s, m); bar(); if (s === "error") toast(m, { kind: "err" }); },
    onNet: (ok) => { net = ok; tell("net", ok); } });
  if (title) ear.data.title = title;
  const pill = el(`<a class="mt-pill" href="#/reunions/live" aria-label="Réunion en cours d'écoute : revenir à l'écoute"><span class="idea-dot" aria-hidden="true"></span><b class="mono">0:00</b><span>Réunion</span></a>`);
  const where = () => { pill.hidden = location.hash.startsWith("#/reunions/live"); };
  // écran éteint ou autre application : la notification du téléphone garde le micro et propose « Repère » et « Terminer »
  function bar() { if (window.CBNative && cur) hostBar({ on: true, kind: "reunion", l: { title: t("Réunion en cours"), mute: t(ear.paused ? "Reprendre" : "Pause"), mid: t("Repère"), end: t("Terminer") }, name: t("Réunion"), muted: ear.paused, notes: true, share: false, t0: Date.now() - ear.now(), state: "listen", text: t(ear.paused ? "En pause" : "J'écoute la réunion"), ask: "", card: ear.data.segs.length ? { n: ear.data.segs.length, k: "note", t: ear.data.segs.at(-1).text.slice(-300) } : null }); }
  const end = () => { if (!cur) return; cur = null; clearInterval(timer); offHost(); pill.remove(); removeEventListener("hashchange", where); if (window.CBNative) hostBar({ on: false }); tell("end"); subs.clear(); };
  const me = {
    ear, get part() { return part; }, get msg() { return msg; }, get net() { return net; },
    on(f) { subs.add(f); return () => subs.delete(f); },
    mark() { haptic([10, 40, 10]); const m = ear.mark(); tell("mark", m); return m; },
    pause() { haptic(8); return ear.pause(); },
    async finish() { const id = ear.data.id, pc = ear.data.pc; try { await ear.finish(); } finally { if (cur === me) end(); } return { id, pc }; },
    async cancel() { await ear.discard(); end(); },
  };
  const offHost = onHost((m) => {
    if (m.t !== "bar" || !cur) return;
    if (m.a === "mute") me.pause();
    if (m.a === "mark" || m.a === "notes" || m.a === "shot") { me.mark(); toast("Repère posé."); }
    if (m.a === "end") me.finish().then(({ id }) => { location.hash = `#/reunions/${id}`; }, (e) => toast(e.message, { kind: "err" }));
  });
  cur = me; document.body.append(pill); where(); addEventListener("hashchange", where);
  timer = setInterval(() => { $("b", pill).textContent = clock(ear.now()); tell("tick", ear.now()); }, 500);
  pill.onclick = () => haptic(6);
  ear.start(); bar();
  return me;
}
