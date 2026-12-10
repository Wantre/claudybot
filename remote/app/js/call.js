// Mode Appel : une conversation à voix haute avec Claude, dans le fil ouvert, pendant qu'il travaille.
// Écoute continue (reconnaissance du téléphone dans l'APK, sinon celle du navigateur), réponses lues à voix haute
// (voix du téléphone, sinon synthèse du navigateur). Pendant un tour :
//   - une question (« où tu en es ? ») part vers une copie rapide de la conversation (Haiku, sans outils) qui répond tout de suite ;
//   - une consigne est notée et envoyée dès que l'étape en cours se termine ;
//   - « stop » arrête le tour, « raccroche » termine l'appel.
// Écoute et voix ne se chevauchent pas (pas d'écho) ; toucher le cercle coupe la voix et rend la parole.
// 2.18 : ce qui est dit est envoyé après une pause (réglable), « appuyer pour parler », fil des échanges, réglages par-dessus l'appel.
// 2.19 : écoute et voix passent par speech.js (téléphone ou modèle installé sur le PC), dans la langue choisie.
import { $, $$, el, esc, haptic, toast, closeAllSheets } from "./ui.js";
import { icon } from "./icons.js";
import { api } from "./api.js";
import { mascotSVG } from "./mascot.js";
import { agentAvatar } from "./avatar.js";
import { voiceOf, voiceSheet, callPrefs, SILENCE } from "./voice.js";
import { createListener, createSpeaker, phrase } from "./speech.js";

const N = () => window.CBNative || null;
// les ordres courts, dans les langues les plus courantes
const QUESTION = /\?\s*$|^(est-ce|qu'est|c'est quoi|quoi|o[uù] (en|tu)|comment|pourquoi|combien|quand|qui|quel|quelle|tu (as|peux|es|en|fais|vas)|t'en es|ça (avance|donne|en est)|dis-moi|explique|what|where|how|why|when|who|are you|did you|is it)/i;
const STOP = /^(stop|arr[eê]te(-toi)?|annule|pause|cancel|para|det[eé]n|stopp|anhalten|ferma|pare)[ .!]*$/i;
const HANG = /^(raccroche|au revoir|fin de l'appel|termine l'appel|bonne nuit|hang up|goodbye|bye bye|cuelga|adi[oó]s|auflegen|tsch[uü]ss|riattacca|arrivederci|desligar|tchau)[ .!]*$/i;
const HUSH = /^(silence|tais-toi|chut|tais toi|quiet|shut up|silencio|ruhe|silenzio|sil[eê]ncio)[ .!]*$/i;
const TOOL_SAY = { Read: "lit un fichier", Write: "écrit un fichier", Edit: "modifie un fichier", MultiEdit: "modifie un fichier", Bash: "lance une commande",
  Grep: "cherche dans le code", Glob: "parcourt les fichiers", WebSearch: "cherche sur le web", WebFetch: "lit une page web", Task: "délègue à un agent",
  Agent: "délègue à un agent", TodoWrite: "organise les étapes" };

const clean = (t) => String(t || "")
  .replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/(?:[A-Za-z]:)?[\\/][^\s]+/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/[*_~#>|]/g, "")
  .replace(/\s+/g, " ").trim();
/** Partie à dire : le premier bloc parlé (ou toute la réponse), sans markdown, sans code ni chemins. */
export function spoken(md, all = false) {
  if (all) return clean(String(md || "").replace(/```[\s\S]*?```/g, " ").replace(/^\s*([-*+]|\d+\.) /gm, "")).slice(0, 3000);
  const out = [];
  for (const p of String(md || "").split(/\n\s*\n/)) {
    if (/^\s*(```|[-*+] |\d+\. |\||#|>)/.test(p)) break;
    out.push(p);
    if (out.join(" ").length > 500) break;
  }
  return clean(out.join(" ")).slice(0, 700);
}
const chunks = (t) => (t.match(/[^.!?…]+[.!?…]*/g) || [t]).reduce((a, s) => { s = s.trim(); if (!s) return a; if (a.length && (a[a.length - 1] + " " + s).length < 220) a[a.length - 1] += " " + s; else a.push(s); return a; }, []);

let current = null;
const BARS = 48;

export function startCall(ctx) {
  if (current) return current;
  const who = ctx.who?.() || {}, name = who.name || "Claude";   // l'agent au bout du fil, sinon Claude
  const v = el(`<div class="call" role="dialog" aria-modal="true" aria-label="Appel avec ${esc(name)}">
    <header class="call-top"><span class="call-live" aria-hidden="true"></span><span class="call-time mono">0:00</span><b><span class="call-title"></span></b>
      <button type="button" class="call-voicecfg" data-a="cfg" aria-label="Voix et réglages de l'appel">${icon("sliders")}</button></header>
    <div class="call-mid">
      <button type="button" class="call-orb" data-s="listen" aria-label="Couper la voix et parler">
        <span class="call-ring" aria-hidden="true">${"<i></i>".repeat(BARS)}</span>
        ${who.avatar ? `<span class="call-av">${agentAvatar(who.avatar, 104, { label: name })}</span>` : `<span class="call-av">${mascotSVG({ size: 104 })}</span>`}</button>
      <h2 class="call-name"></h2>
      <p class="call-state" aria-live="polite">Je vous écoute</p>
      <ol class="call-log" aria-label="Ce qui s'est dit"></ol>
      <p class="call-queue" hidden></p>
    </div>
    <footer class="call-acts">
      <div class="call-row">
        <button type="button" class="call-btn" data-a="mute" aria-pressed="false">${icon("mic")}<small>Micro</small></button>
        <button type="button" class="call-btn" data-a="hush">${icon("stop")}<small>Interrompre</small></button>
        <button type="button" class="call-btn" data-a="voice" aria-pressed="true">${icon("wave")}<small>Voix</small></button>
      </div>
      <button type="button" class="call-btn end" data-a="end">${icon("hangup")}<small>Raccrocher</small></button>
    </footer></div>`);
  document.body.append(v);
  const subject = who.name ? "" : ctx.title();
  $(".call-title", v).textContent = subject && subject !== name ? subject : "En appel";
  $(".call-name", v).textContent = name;
  let pref = callPrefs();
  const S = { on: true, muted: false, voice: true, listening: false, held: false, cfg: false, busy: false, hanging: false, queue: [], working: ctx.running(), t0: Date.now(), level: 0, levelAt: 0 };
  const orb = $(".call-orb", v), bars = $$(".call-ring i", v), log = $(".call-log", v);
  bars.forEach((b, i) => b.style.setProperty("--a", `${(i * 360) / BARS}deg`));   // posé par script : la page interdit les styles en ligne
  const setState = (s, txt) => { orb.dataset.s = s; $(".call-state", v).textContent = txt; };
  const idleText = () => (pref.ptt ? "Maintenez le cercle pour parler" : S.muted ? "Micro coupé" : "Je vous écoute");
  const rest = () => setState(S.working ? "work" : pref.ptt || S.muted ? "idle" : "listen", S.working ? `${name} travaille` : idleText());
  // fil des échanges : la ligne en cours de dictée se complète, puis devient définitive
  let live = null;
  const line = (role, text) => {
    const li = el(`<li class="${role}"></li>`); li.textContent = text; log.append(li);
    while (log.children.length > 12) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight; return li;
  };
  const dictating = (text) => { if (!live) live = line("me live", text); else { live.textContent = text; log.scrollTop = log.scrollHeight; } };
  const paintQueue = () => { const q = $(".call-queue", v); q.hidden = !S.queue.length; q.textContent = S.queue.length ? `${S.queue.length} consigne${S.queue.length > 1 ? "s" : ""} en attente : envoyée${S.queue.length > 1 ? "s" : ""} à la fin de l'étape` : ""; };
  const applyPrefs = () => { pref = callPrefs(); log.hidden = !pref.captions; v.classList.toggle("ptt", pref.ptt); };
  applyPrefs();
  const timer = setInterval(() => { const s = Math.round((Date.now() - S.t0) / 1000); $(".call-time", v).textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }, 1000);
  let wake = null; try { navigator.wakeLock?.request("screen").then((w) => (wake = w)).catch(() => {}); } catch { /* facultatif */ }
  try { N()?.callAudio?.(true); } catch { /* facultatif */ }

  // ------------------------------------------------------------ l'anneau : il suit la voix (micro réel dans l'app Android)
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let raf = 0;
  const draw = (now) => {
    const t = now / 1000, s = orb.dataset.s, mic = now - S.levelAt < 400 ? S.level : null;
    bars.forEach((b, i) => {
      let a = 0.12;
      if (s === "speak") a = 0.25 + 0.75 * Math.abs(Math.sin(t * 7 + i * 0.9) * Math.sin(t * 2.3 + i * 0.31));
      else if (s === "listen") a = mic != null ? 0.14 + mic * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7 + t * 5))) : 0.16 + 0.1 * Math.sin(t * 2 + i * 0.52);
      else if (s === "think" || s === "work") { const d = ((i / BARS - t * 0.55) % 1 + 1) % 1; a = 0.12 + 0.8 * Math.max(0, 1 - d * 3.2); }
      b.style.setProperty("--l", a.toFixed(3));
    });
    if (S.on && !calm) raf = requestAnimationFrame(draw);
  };
  raf = requestAnimationFrame(draw);

  // ------------------------------------------------------------ écoute
  let lst = null, buf = "", bufT = 0;
  // La reconnaissance coupe à chaque respiration : on rassemble, et on n'envoie qu'après une vraie pause.
  const flush = () => {
    clearTimeout(bufT); const t = buf.trim(); buf = ""; if (!t) return;
    if (live) { live.textContent = t; live.classList.remove("live"); live = null; } else line("me", t);
    heard(t);
  };
  const arm = (ms) => { clearTimeout(bufT); bufT = setTimeout(flush, ms ?? SILENCE[pref.silence]); };
  const partial = (t) => { clearTimeout(bufT); dictating((buf ? buf + " " : "") + (t === "…" && buf ? "" : t)); };
  const final = (t, settled) => {
    if (!t) { if (!buf && live) { live.remove(); live = null; } return; }
    if (!buf && (STOP.test(t) || HANG.test(t) || HUSH.test(t))) { buf = t; return flush(); }   // les ordres courts partent tout de suite
    buf += (buf ? " " : "") + t; dictating(buf);
    if (!S.held) arm(settled ? 350 : undefined);   // un modèle du PC a déjà attendu la pause
  };
  const listen = () => {
    if (!S.on || S.cfg || S.hanging || speaker.speaking || S.listening || (pref.ptt ? !S.held : S.muted)) return;
    const l = createListener({
      silence: SILENCE[pref.silence], auto: !pref.ptt,
      onLevel: (v) => { S.level = v; S.levelAt = performance.now(); },
      onPartial: partial,
      onFinal: (t, o) => { if (S.on) final(t, o.settled); },
      onBusy: (b) => { S.busy = b; if (!S.on || speaker.speaking) return; if (b) setState("think", "Je transcris"); else if (orb.dataset.s === "think" && !S.working) rest(); },
      onError: (msg, fatal) => { if (!S.on) return; if (fatal) { S.muted = true; setState("idle", msg); } else if (l.kind === "pc") toast(msg, { kind: "err" }); },
      onEnd: () => { if (lst !== l) return; lst = null; S.listening = false; if (buf && !S.held) arm(); setTimeout(listen, 300); },
    });
    lst = l; S.listening = true;
    if (!S.working && !S.busy) setState("listen", pref.ptt ? "Je vous écoute, relâchez pour envoyer" : "Je vous écoute");
    if (!l.start()) { lst = null; S.listening = false; }
  };
  const deaf = () => { const l = lst; lst = null; S.listening = false; l?.cancel(); };

  // ------------------------------------------------------------ voix
  const speaker = createSpeaker({
    onIdle: () => { if (!S.on) return; if (S.hanging) return end(); rest(); listen(); },
    onError: (m) => toast(m, { kind: "err" }),
  });
  const say = (text) => {
    text = String(text || "").trim(); if (!text) return;
    line("them", text);
    if (!S.voice || !S.on || S.cfg) return;
    deaf(); setState("speak", `${name} parle`);
    speaker.say(chunks(text), voiceOf(who.slug));
  };
  const hush = () => speaker.stop();

  // ------------------------------------------------------------ ce que dit Monsieur
  function heard(text) {
    haptic(8);
    if (HANG.test(text)) { S.hanging = true; deaf(); say(phrase("bye")); setTimeout(end, S.voice ? 7000 : 600); return; }   // on raccroche dès que c'est dit
    if (HUSH.test(text)) { hush(); rest(); listen(); return; }
    if (STOP.test(text)) { if (S.working) { ctx.cancel(); say(phrase("stop")); } else listen(); return; }
    if (S.working) {
      if (QUESTION.test(text) && ctx.sid()) { ask(text); return; }
      S.queue.push(text); paintQueue(); say(phrase("noted")); return;
    }
    go(text);
  }
  function go(text) {
    const ok = ctx.send(text);
    if (ok === false) { say(phrase("project")); return; }
    S.working = true; setState("think", `${name} réfléchit`);
  }
  async function ask(q) {
    setState("think", "Je regarde où en est le travail");
    try {
      const r = await api.callAsk(ctx.sid(), q);
      let txt = "";
      const close = api.stream(r.run, (ev) => {
        if (ev.t === "text") txt += (txt ? " " : "") + ev.text;
        if (ev.t === "done") { close && close(); say(spoken(txt || ev.result || "") || phrase("none")); }
        if (ev.t === "error") { close && close(); say(phrase("failed")); }
      });
    } catch (e) { say(phrase("failed")); toast(e.message || "erreur", { kind: "err" }); }
  }

  // ------------------------------------------------------------ ce que fait Claude (événements du fil ouvert)
  ctx.hook((ev) => {
    if (!S.on) return;
    switch (ev.t) {
      case "start": case "init": S.working = true; if (!speaker.speaking) setState("think", `${name} réfléchit`); break;
      case "thinking": case "thinking_delta": if (!speaker.speaking) setState("think", `${name} réfléchit`); break;
      case "tool": if (!speaker.speaking) setState("work", `${name} ${TOOL_SAY[ev.name] || "travaille"}`); break;
      case "text": { const t = spoken(ev.text, pref.read === "tout"); if (t) say(t); break; }
      case "ask": case "secret": case "perm": say(phrase("approve", name)); break;
      case "limits": if (ev.status === "rejected") say(phrase("limit")); break;
      case "error": say(phrase("error")); break;
      case "done":
        S.working = false;
        if (ev.is_error && ev.error) say(phrase("turnError"));
        if (S.queue.length) { const q = S.queue.splice(0).join("\n"); paintQueue(); setTimeout(() => go(q), 200); }
        else if (!speaker.speaking) { rest(); listen(); }
        break;
    }
  });

  // ------------------------------------------------------------ commandes
  orb.onclick = () => { if (pref.ptt) return; haptic(10); hush(); rest(); listen(); };
  orb.addEventListener("pointerdown", (e) => { if (!pref.ptt) return; e.preventDefault(); haptic(12); hush(); clearTimeout(bufT); S.held = true; orb.setPointerCapture?.(e.pointerId); listen(); });
  const release = () => {   // la dernière transcription arrive juste après
    if (!S.held) return; S.held = false; haptic(6);
    const l = lst; lst = null; S.listening = false; rest(); l?.stop(); arm(700);
  };
  orb.addEventListener("pointerup", release); orb.addEventListener("pointercancel", release);
  orb.addEventListener("contextmenu", (e) => e.preventDefault());
  v.querySelector("[data-a=mute]").onclick = (e) => {
    S.muted = !S.muted; e.currentTarget.setAttribute("aria-pressed", S.muted); e.currentTarget.classList.toggle("on", S.muted);
    if (S.muted) { deaf(); setState("idle", "Micro coupé"); } else { rest(); listen(); }
  };
  v.querySelector("[data-a=hush]").onclick = () => { haptic(10); hush(); rest(); listen(); };
  v.querySelector("[data-a=voice]").onclick = (e) => { S.voice = !S.voice; e.currentTarget.setAttribute("aria-pressed", S.voice); e.currentTarget.classList.toggle("off", !S.voice); if (!S.voice) { hush(); rest(); listen(); } };
  v.querySelector("[data-a=end]").onclick = () => end();
  v.querySelector("[data-a=cfg]").onclick = async () => {
    if (S.cfg) return;
    S.cfg = true; hush(); deaf(); setState("idle", "Réglages ouverts");
    try { await voiceSheet(who.slug, name, { inCall: true }); }
    finally { S.cfg = false; if (S.on) { applyPrefs(); rest(); setTimeout(listen, 400); } }
  };
  const onHash = () => end();
  window.addEventListener("hashchange", onHash);

  function end() {
    if (!S.on) return; S.on = false;
    speaker.close(); deaf(); clearInterval(timer); clearTimeout(bufT); cancelAnimationFrame(raf); ctx.hook(null);
    if (S.cfg) closeAllSheets();
    window.removeEventListener("hashchange", onHash);
    try { N()?.callAudio?.(false); } catch { /* rien */ } try { wake && wake.release(); } catch { /* rien */ }
    v.classList.add("closing"); setTimeout(() => v.remove(), 220); current = null; haptic([8, 30, 8]);
    if (S.queue.length) toast(`${S.queue.length} consigne(s) non envoyée(s) : appel terminé.`);
  }
  setTimeout(() => { if (S.working) setState("work", `${name} travaille`); say(phrase(S.working ? "busy" : "ready")); }, 250);
  current = { end };
  return current;
}
