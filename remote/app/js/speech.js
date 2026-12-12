// Écoute et parole (2.19) : un seul point d'entrée pour l'appel, la dictée et les réglages, que le moteur soit celui du
// téléphone ou un modèle installé sur le PC (ElevenLabs, serveur vocal). Le choix et la langue restent sur ce téléphone.
import { pcHost } from "./screen.js";
import { locale, current } from "./i18n.js";
import { api } from "./api.js";

const KEY = "cb.engines";
const N = () => window.CBNative || null;
const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch { return {}; } };

export function engines() {
  const v = read();
  return { stt: v.stt || "phone", tts: v.tts || "phone", lang: v.lang || locale(), names: v.names || {} };
}
export function saveEngines(patch) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...engines(), ...patch })); } catch { /* quota */ }
}
export const langCode = (lang = engines().lang) => lang.split("-")[0].toLowerCase();

export const LANGS = ["fr-FR", "fr-CA", "fr-BE", "fr-CH", "en-US", "en-GB", "es-ES", "es-MX", "de-DE", "it-IT", "pt-PT", "pt-BR", "nl-NL", "pl-PL", "ru-RU", "uk-UA",
  "ar-SA", "tr-TR", "ja-JP", "ko-KR", "zh-CN", "hi-IN", "vi-VN", "id-ID", "sv-SE", "da-DK", "nb-NO", "fi-FI", "el-GR", "cs-CZ", "ro-RO", "hu-HU", "bg-BG", "hr-HR",
  "sk-SK", "sl-SI", "et-EE", "lv-LV", "lt-LT", "he-IL", "fa-IR", "th-TH", "ca-ES"];
let names = null;
export function langName(lang) {
  try {
    names = names || new Intl.DisplayNames([current()], { type: "language", languageDisplay: "standard" });
    const n = names.of(lang); return n ? n[0].toUpperCase() + n.slice(1) : lang;
  } catch { return lang; }
}

// les quelques phrases que l'application dit elle-même
const SAY = {
  fr: { try: "Bonjour Monsieur. Voici comment je sonne.", ready: "Je vous écoute, Monsieur.", busy: "Je vous écoute. Je continue le travail en cours, vous pouvez me parler.",
    bye: "Au revoir, Monsieur.", stop: "D'accord, j'arrête.", noted: "Noté, je m'en occupe juste après cette étape.", project: "Il faut d'abord choisir un projet.",
    approve: (n) => `${n} a besoin de votre accord à l'écran.`, limit: "La limite du compte est atteinte.", error: "Il y a eu une erreur.", turnError: "Le tour s'est arrêté sur une erreur.",
    none: "Je n'ai pas de réponse pour l'instant.", failed: "Je n'ai pas pu répondre à cette question." },
  en: { try: "Hello. This is what I sound like.", ready: "I'm listening.", busy: "I'm listening. I keep working, you can talk to me.", bye: "Goodbye.", stop: "Alright, stopping.",
    noted: "Noted, I'll do it right after this step.", project: "Please choose a project first.", approve: (n) => `${n} needs your approval on screen.`,
    limit: "The account limit is reached.", error: "There was an error.", turnError: "The turn stopped on an error.", none: "I have no answer yet.", failed: "I could not answer that." },
  es: { try: "Hola. Así es como sueno.", ready: "Le escucho.", busy: "Le escucho. Sigo trabajando, puede hablarme.", bye: "Adiós.", stop: "De acuerdo, paro.",
    noted: "Anotado, lo haré después de este paso.", project: "Primero hay que elegir un proyecto.", approve: (n) => `${n} necesita su permiso en la pantalla.`,
    limit: "Se alcanzó el límite de la cuenta.", error: "Hubo un error.", turnError: "El turno se detuvo por un error.", none: "Todavía no tengo respuesta.", failed: "No pude responder." },
  de: { try: "Hallo. So klinge ich.", ready: "Ich höre zu.", busy: "Ich höre zu. Ich arbeite weiter, Sie können mit mir sprechen.", bye: "Auf Wiedersehen.", stop: "In Ordnung, ich höre auf.",
    noted: "Notiert, ich erledige es nach diesem Schritt.", project: "Bitte wählen Sie zuerst ein Projekt.", approve: (n) => `${n} braucht Ihre Zustimmung auf dem Bildschirm.`,
    limit: "Das Limit des Kontos ist erreicht.", error: "Es gab einen Fehler.", turnError: "Der Durchgang endete mit einem Fehler.", none: "Ich habe noch keine Antwort.", failed: "Ich konnte nicht antworten." },
  it: { try: "Buongiorno. Ecco come suono.", ready: "La ascolto.", busy: "La ascolto. Continuo a lavorare, può parlarmi.", bye: "Arrivederci.", stop: "Va bene, mi fermo.",
    noted: "Annotato, lo faccio dopo questo passaggio.", project: "Scelga prima un progetto.", approve: (n) => `${n} ha bisogno del suo consenso sullo schermo.`,
    limit: "Il limite dell'account è raggiunto.", error: "C'è stato un errore.", turnError: "Il turno si è fermato per un errore.", none: "Non ho ancora una risposta.", failed: "Non ho potuto rispondere." },
  pt: { try: "Olá. É assim que eu soo.", ready: "Estou a ouvir.", busy: "Estou a ouvir. Continuo a trabalhar, pode falar comigo.", bye: "Adeus.", stop: "Certo, vou parar.",
    noted: "Anotado, faço depois deste passo.", project: "Escolha primeiro um projeto.", approve: (n) => `${n} precisa da sua autorização no ecrã.`,
    limit: "O limite da conta foi atingido.", error: "Houve um erro.", turnError: "A tarefa parou com um erro.", none: "Ainda não tenho resposta.", failed: "Não consegui responder." },
};
export const phrase = (key, arg) => { const p = (SAY[langCode()] || SAY.en)[key]; return typeof p === "function" ? p(arg) : p; };

// ------------------------------------------------------------------ micro (pour les moteurs du PC)
export function canRecord() {
  if (N() && typeof N().recStart === "function") return true;
  return !!(window.isSecureContext && navigator.mediaDevices?.getUserMedia && (window.AudioContext || window.webkitAudioContext));
}
const NO_MIC = () => (N() ? "Mettez à jour l'application Android (1.9.0) pour utiliser un modèle du PC." : "Ce navigateur ne donne pas le micro à une page en http : utilisez l'application Android, ou la reconnaissance du téléphone.");

function wavBase64(chunks, rate) {
  const n = chunks.reduce((a, c) => a + c.length, 0), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) v.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true);
  const bytes = new Uint8Array(buf); let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const level01 = (rms) => Math.max(0, Math.min(1, (20 * Math.log10(rms || 1e-6) + 60) / 50));

let recSeq = 0;
/** Un enregistrement : rend { stop(): Promise<base64|"">, cancel() }. onLevel reçoit 0..1 une dizaine de fois par seconde. */
async function openMic(onLevel, onLost) {
  const n = N();
  if (n && typeof n.recStart === "function") {
    const id = "r" + (++recSeq) + "-" + Date.now();
    let started, finished, live = false, asked = false;
    const ready = new Promise((ok, no) => { started = { ok, no }; });
    const data = new Promise((ok) => { finished = ok; });
    const prev = window.__cbRec;
    window.__cbRec = (e) => {
      if (e.id !== id) return prev && prev(e);
      if (e.t === "start") { live = true; started.ok(); }
      else if (e.t === "level") onLevel(Number(e.v) || 0);
      else if (e.t === "data") finished(e.b64 || "");
      else if (e.t === "error") { if (live && !asked) onLost?.(); started.no(new Error(e.text === "not-allowed" ? "Micro refusé : autorisez-le pour ClaudyBot." : "Micro indisponible.")); finished(""); }
    };
    n.recStart(id);
    await ready;
    return { stop: () => { asked = true; n.recStop(id); return data; }, cancel: () => { asked = true; n.recCancel(id); finished(""); } };
  }
  if (!canRecord()) throw new Error(NO_MIC());
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
  catch (e) { throw new Error(e.name === "NotAllowedError" ? "Micro refusé : autorisez-le pour cette page." : "Aucun micro disponible."); }
  const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC({ sampleRate: 16000 });
  const src = ctx.createMediaStreamSource(stream), node = ctx.createScriptProcessor(2048, 1, 1), chunks = [];
  let total = 0;
  node.onaudioprocess = (e) => {
    const d = e.inputBuffer.getChannelData(0); let sum = 0;
    for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
    if (total < ctx.sampleRate * 90) { chunks.push(new Float32Array(d)); total += d.length; }
    onLevel(level01(Math.sqrt(sum / d.length)));
  };
  src.connect(node); node.connect(ctx.destination);
  const close = () => { node.onaudioprocess = null; try { node.disconnect(); src.disconnect(); } catch { /* déjà */ } stream.getTracks().forEach((t) => t.stop()); ctx.close().catch(() => {}); };
  return { stop: async () => { const rate = ctx.sampleRate; close(); return chunks.length ? wavBase64(chunks, rate) : ""; }, cancel: close };
}

// ------------------------------------------------------------------ écoute
// Logiciel Windows : la dictée du navigateur embarqué échoue souvent. Un modèle de dictée installé sur le PC prend le relais.
let hostStt = null;
export async function prepareStt() {
  if (hostStt !== null || !pcHost() || engines().stt !== "phone") return;
  try { hostStt = ((await api.voice.state()).models || []).find((m) => m.kind === "stt" && m.installed)?.id || ""; } catch { /* on réessaiera */ }
}
/** createListener({ silence, auto, onLevel, onPartial, onFinal, onBusy, onError, onEnd })
 *  auto : envoie seul après un silence (appel, dictée) ; sinon seulement à stop() (appuyer pour parler).
 *  onFinal(texte, { settled }) : settled = la pause a déjà eu lieu, inutile d'attendre encore. */
export function createListener(o) {
  const { lang } = engines();
  let { stt } = engines();
  if (stt === "phone" && hostStt) stt = hostStt;
  return stt === "phone" ? phoneListener(lang, o) : pcListener(stt, lang, o);
}

function phoneListener(lang, o) {
  const native = !!(N() && typeof N().speechStart === "function");
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let on = false, rec = null, prev = null;
  const end = () => { if (!on) return; on = false; if (native) window.__cbSpeech = prev || (() => {}); o.onEnd?.(); };
  return {
    kind: "phone",
    start() {
      if (on) return true;
      if (native) {
        if (N().hasSpeech && !N().hasSpeech()) { o.onError?.("Aucun service de reconnaissance vocale sur ce téléphone (installez Google).", true); return false; }
        on = true; prev = window.__cbSpeech;
        window.__cbSpeech = (e) => {
          if (e.t === "level") o.onLevel?.(Math.max(0, Math.min(1, (Number(e.text) + 2) / 12)));
          else if (e.t === "partial" && e.text) o.onPartial?.(e.text);
          else if (e.t === "final" && e.text) o.onFinal?.(e.text.trim(), { settled: false });
          else if (e.t === "error") { o.onError?.(e.text === "not-allowed" ? "Micro refusé : autorisez-le pour ClaudyBot." : e.text === "7" ? "Rien entendu." : `Écoute interrompue (${e.text}).`, e.text === "not-allowed"); end(); }
          else if (e.t === "end" && e.text !== "stop") end();   // « stop » : réponse tardive à notre propre arrêt, déjà traité
        };
        if (o.long && typeof N().speechLong === "function") N().speechLong(lang); else N().speechStart(lang);   // 2.33 : réunion, dictée
        return true;
      }
      if (!SR) { o.onError?.("Reconnaissance vocale indisponible sur cet appareil.", true); return false; }
      on = true; rec = new SR(); rec.lang = lang; rec.continuous = true; rec.interimResults = true;
      rec.onresult = (e) => { let fin = "", part = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; (r.isFinal ? (fin += r[0].transcript) : (part += r[0].transcript)); } if (part) o.onPartial?.(part); if (fin.trim()) o.onFinal?.(fin.trim(), { settled: false }); };
      rec.onend = () => { rec = null; end(); };
      rec.onerror = (e) => { if (pcHost() && /^(network|service-not-allowed|language-not-supported)$/.test(e.error)) { o.onError?.("La dictée de Windows ne répond pas : choisissez un moteur du PC dans Réglages, Voix.", true); return; } if (e.error !== "aborted") o.onError?.(e.error === "not-allowed" ? "Micro refusé : autorisez-le pour l'écoute." : e.error === "no-speech" ? "Rien entendu." : "Écoute interrompue.", e.error === "not-allowed"); };
      try { rec.start(); return true; } catch { on = false; rec = null; return false; }
    },
    stop() { if (!on) return; if (native) { try { N().speechStop(); } catch { /* déjà */ } } else { try { rec?.stop(); } catch { /* déjà */ } } end(); },
    cancel() { if (!on) return; if (native) { try { N().speechStop(); } catch { /* déjà */ } } else if (rec) { rec.onresult = rec.onend = null; try { rec.abort(); } catch { /* déjà */ } rec = null; } end(); },
  };
}

function pcListener(engine, lang, o) {
  const silence = o.silence ?? 1200, auto = o.auto !== false;
  let on = false, mic = null, gen = 0, spoke = false, loud = 0, quiet = 0, floor = 0.2, t0 = 0;
  const reset = () => { spoke = false; loud = 0; quiet = 0; t0 = performance.now(); };
  const level = (v) => {
    o.onLevel?.(v);
    floor = Math.min(v + 0.02, floor * 0.97 + v * 0.03);          // bruit ambiant, suivi lentement
    const voice = v > Math.max(0.22, floor + 0.13);
    const now = performance.now();
    if (voice) { loud++; quiet = 0; if (loud >= 2 && !spoke) { spoke = true; o.onPartial?.("…"); } }
    else if (spoke) { quiet = quiet || now; if (auto && now - quiet >= silence) cut(true); }
    else { loud = 0; if (now - t0 > 20000 && auto) cut(false); }   // long silence : on repart d'un enregistrement neuf
    if (now - t0 > 55000 && spoke) cut(true);
  };
  const send = async (b64) => {
    if (!b64) return;
    o.onBusy?.(true);
    try {
      const r = await api.voice.stt(engine, b64, lang);
      o.onFinal?.((r.text || "").trim(), { settled: true });
    } catch (e) { o.onError?.(e.message, false); }
    finally { o.onBusy?.(false); }
  };
  const open = async () => {
    const g = ++gen; reset();
    try {
      const m = await openMic((v) => { if (g === gen) level(v); }, () => {
        if (g !== gen) return;
        mic = null; gen++; on = false;                          // app mise de côté : on reprendra quand elle revient
        let done = false, later = 0;
        const back = () => { if (done) return; done = true; clearTimeout(later); document.removeEventListener("visibilitychange", back); o.onEnd?.(); };
        if (document.hidden) document.addEventListener("visibilitychange", back);
        later = setTimeout(back, document.hidden ? 4000 : 800);       // dehors (copilote) : on réessaie sans attendre le retour
      });
      if (g !== gen) return m.cancel();
      mic = m;
    } catch (e) { on = false; o.onError?.(e.message, true); o.onEnd?.(); }
  };
  async function cut(keep) {                                       // fin d'un segment : on l'envoie et on réécoute
    if (!mic) return;
    const m = mic; mic = null; gen++;
    if (!keep) { m.cancel(); if (on) open(); return; }
    const b64 = await m.stop();
    on = false; o.onEnd?.();                                       // l'appelant relance l'écoute quand il le veut
    send(b64);
  }
  return {
    kind: "pc",
    start() { if (on) return true; if (!canRecord()) { o.onError?.(NO_MIC(), true); return false; } on = true; open(); return true; },
    /** termine et envoie ce qui a été dit */
    async stop() {
      if (!on) return;
      on = false; const m = mic; mic = null; gen++;
      if (!m) { o.onEnd?.(); return; }
      const heard = spoke || !auto, b64 = await m.stop();
      o.onEnd?.();
      if (heard) send(b64);
    },
    cancel() { if (!on && !mic) return; on = false; gen++; mic?.cancel(); mic = null; o.onEnd?.(); },
  };
}

// ------------------------------------------------------------------ parole
export function phoneUtterance(text, v, lang = engines().lang) {
  const u = new SpeechSynthesisUtterance(text); u.lang = lang; u.rate = v.rate; u.pitch = v.pitch;
  const all = speechSynthesis.getVoices(), code = langCode(lang);
  const vo = all.find((x) => x.name === v.voice) || all.find((x) => x.lang.replace("_", "-").toLowerCase() === lang.toLowerCase()) || all.find((x) => x.lang.toLowerCase().startsWith(code));
  if (vo) u.voice = vo;
  return u;
}
export function phoneSpeak(text, v, id, lang = engines().lang) {
  const n = N();
  if (typeof n.speakIn === "function") n.speakIn(text, id, v.voice || "", v.rate, v.pitch, lang);
  else if (typeof n.speakAs === "function") n.speakAs(text, id, v.voice || "", v.rate, v.pitch);
  else n.speak(text, lang, id);
}

let uid = 0;
/** createSpeaker({ onIdle, onError }) : say(parties, réglages) lit à la suite ; stop() coupe net. */
export function createSpeaker({ onIdle, onError } = {}) {
  let busy = 0, gen = 0, audio = null, chain = Promise.resolve(), warned = false;
  const pending = new Set();
  let prevTTS = null, hooked = false;
  const done = () => { busy = Math.max(0, busy - 1); if (!busy) onIdle?.(); };
  const hook = () => {
    if (hooked) return; hooked = true; prevTTS = window.__cbTTS;
    window.__cbTTS = (e) => { if (!pending.has(e.id)) return prevTTS && prevTTS(e); if (e.t === "done" || e.t === "error" || e.t === "stop") { pending.delete(e.id); done(); } };
  };
  const local = (parts, v, lang) => {
    const n = N();
    if (n && typeof n.speak === "function" && (!n.hasTTS || n.hasTTS())) {
      hook();
      parts.forEach((p) => { const id = "cb" + (++uid); pending.add(id); busy++; phoneSpeak(p, v, id, lang); });
    } else if (window.speechSynthesis) {
      parts.forEach((p) => { const u = phoneUtterance(p, v, lang); busy++; const g = gen; u.onend = u.onerror = () => g === gen && done(); speechSynthesis.speak(u); });
    } else if (!busy) onIdle?.();
  };
  const play = (blob, g) => new Promise((ok) => {
    if (g !== gen) return ok();
    const url = URL.createObjectURL(blob);
    audio = new Audio(url);
    const end = () => { URL.revokeObjectURL(url); audio = null; ok(); };
    audio.onended = audio.onerror = end; audio.onpause = () => g !== gen && end();
    audio.play().catch(end);
  });
  return {
    get speaking() { return busy > 0; },
    say(parts, v) {
      const { tts, lang } = engines();
      if (tts === "phone") return local(parts, v, lang);
      const g = gen, voice = v.engineVoice?.[tts] ?? 0;
      const blobs = [];
      parts.forEach((text, i) => {
        busy++;
        // la phrase suivante se prépare pendant que la précédente est lue
        blobs[i] = (i ? blobs[i - 1] : Promise.resolve()).catch(() => {}).then(() => (g === gen ? api.voice.tts({ engine: tts, text, voice, lang, speed: v.rate }) : null));
        chain = chain.then(async () => {
          if (g !== gen) return;
          try { const b = await blobs[i]; if (b && g === gen) await play(b, g); }
          catch (e) {
            if (g !== gen) return;
            if (!warned) { warned = true; onError?.(`Voix du PC indisponible : ${e.message}. Voix du téléphone utilisée.`); }
            busy--; local([text], { ...v, voice: "" }, lang); return;
          }
          if (g === gen) done();
        });
      });
    },
    stop() {
      gen++; busy = 0; pending.clear(); chain = Promise.resolve();
      try { N()?.stopSpeak?.(); } catch { /* rien */ } try { window.speechSynthesis?.cancel(); } catch { /* rien */ }
      if (audio) { try { audio.pause(); } catch { /* rien */ } audio = null; }
    },
    close() { this.stop(); if (hooked) { window.__cbTTS = prevTTS; hooked = false; } },
  };
}
