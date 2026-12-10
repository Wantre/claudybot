// Voix par agent (2.17, refaites en 2.18) : chacun la sienne (voix, style, débit, hauteur), gardée sur ce téléphone,
// et les réglages de l'appel (pause avant envoi, longueur lue, appuyer pour parler, sous-titres).
// 2.19 : la liste suit le moteur de parole choisi (téléphone ou modèle du PC) et la langue ; la lecture est dans speech.js.
import { $, $$, el, esc, toast, haptic, sheet } from "./ui.js";
import { icon } from "./icons.js";
import { api } from "./api.js";
import { engines, langCode, langName, phrase, createSpeaker } from "./speech.js";

const KEY = (slug) => `cb.voice.${slug || "claude"}`, CALL = "cb.call";
const N = () => window.CBNative || null;
const clamp = (v, d) => Math.min(1.6, Math.max(0.6, Number(v) || d));
const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || "{}") || {}; } catch { return {}; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota */ } };

export const STYLES = [
  { id: "naturelle", label: "Naturelle", rate: 1, pitch: 1 },
  { id: "posee", label: "Posée", rate: 0.9, pitch: 0.9 },
  { id: "vive", label: "Vive", rate: 1.2, pitch: 1.1 },
  { id: "grave", label: "Grave", rate: 1, pitch: 0.7 },
  { id: "claire", label: "Claire", rate: 1, pitch: 1.3 },
];
export const SILENCE = { court: 600, normal: 1200, long: 2500 };

export function voiceOf(slug) {
  const v = read(KEY(slug));
  return { voice: typeof v.voice === "string" ? v.voice : "", rate: clamp(v.rate, 1), pitch: clamp(v.pitch, 1), engineVoice: v.engineVoice && typeof v.engineVoice === "object" ? v.engineVoice : {} };
}
export function saveVoice(slug, v) { write(KEY(slug), v); }
export function callPrefs() {
  const v = read(CALL);
  return { silence: SILENCE[v.silence] ? v.silence : "normal", read: v.read === "tout" ? "tout" : "essentiel", ptt: !!v.ptt, captions: v.captions !== false };
}
export const saveCallPrefs = (v) => write(CALL, v);

/** Voix du téléphone pour la langue choisie : celles de l'APK (locales puis en ligne), sinon celles du navigateur. */
export async function listVoices(lang = engines().lang) {
  const n = N(), code = langCode(lang);
  let raw = [];
  if (n && typeof n.voicesFor === "function") { try { raw = JSON.parse(n.voicesFor(code)); } catch { raw = []; } }
  else if (n && typeof n.voicesDetail === "function") { try { raw = code === "fr" ? JSON.parse(n.voicesDetail()) : []; } catch { raw = []; } }
  else if (window.speechSynthesis) {
    if (!speechSynthesis.getVoices().length) await new Promise((r) => { speechSynthesis.onvoiceschanged = r; setTimeout(r, 600); });
    raw = speechSynthesis.getVoices().filter((x) => x.lang.toLowerCase().startsWith(code)).map((x) => ({ name: x.name, locale: x.lang, network: !x.localService, title: x.name }));
  }
  const count = {};
  return raw.map((x) => {
    const region = (String(x.locale || "").split(/[-_]/)[1] || String(x.name).split(/[-_]/)[1] || "").toUpperCase();
    let place = region;
    try { if (region) place = new Intl.DisplayNames(["fr"], { type: "region" }).of(region); } catch { /* code gardé */ }
    count[place] = (count[place] || 0) + 1;
    return { id: x.name, label: x.title || `${place || langName(lang)} ${count[place]}`, online: !!x.network,
      sub: x.network ? "En ligne, plus naturelle (le texte passe par le service vocal)" : x.quality >= 400 ? "Sur le téléphone, haute qualité" : "Sur le téléphone" };
  });
}

/** Les voix du moteur de parole choisi, pour la feuille de réglage. */
async function engineVoices() {
  const { tts, lang, names } = engines();
  if (tts === "phone") return { engine: "phone", title: "Voix du téléphone", list: [{ id: "", label: "Voix par défaut", sub: "Celle du téléphone" }, ...(await listVoices(lang))] };
  const title = names[tts] || tts;
  if (tts === "server") return { engine: tts, title: "Votre serveur vocal", list: [{ id: "0", label: "Voix réglée sur le serveur", sub: "Choisie dans Réglages, Voix" }] };
  try {
    const vs = await api.voice.voices(tts, lang);
    const kind = { f: "féminine", m: "masculine" };
    return { engine: tts, title, list: vs.map((x) => ({ id: String(x.id), label: x.name, sub: x.lang ? [kind[x.gender] ? `Voix ${kind[x.gender]}` : "", langName(x.lang)].filter(Boolean).join(" · ") : title })) };
  } catch (e) { return { engine: tts, title, error: e.message, list: [{ id: "0", label: "Voix par défaut", sub: title }] }; }
}

/** Vrai si les réglages (voix, débit, hauteur) peuvent s'appliquer ici. */
export const tunable = () => !N() || typeof N().speak !== "function" || typeof N().speakAs === "function";

let tester = null;
function tryVoice(v) {
  try {
    tester?.close();
    tester = createSpeaker({ onError: (m) => toast(m, { kind: "err" }) });
    tester.say([phrase("try")], v);
  } catch (e) { toast(e.message, { kind: "err" }); }
}

/** Feuille « Voix et appel ». inCall : affichée par-dessus l'écran d'appel. Se résout à la fermeture. */
export async function voiceSheet(slug, name = "Claude", { inCall = false } = {}) {
  const cur = voiceOf(slug), pref = callPrefs(), ev = await engineVoices();
  const phone = ev.engine === "phone", list = ev.list;
  const chosen = phone ? cur.voice : String(cur.engineVoice[ev.engine] ?? list[0]?.id ?? "0");
  const voiceRow = (x) => `<li class="vx-voice"><label><input type="radio" name="voice" value="${esc(x.id)}" ${x.id === chosen ? "checked" : ""}>
      <span class="vx-dot" aria-hidden="true"></span><span class="vx-main"><b>${esc(x.label)}</b><small>${esc(x.sub)}</small></span></label>
    <button type="button" class="vx-play" data-play="${esc(x.id)}" aria-label="Écouter : ${esc(x.label)}">${icon("play")}</button></li>`;
  const seg = (field, value, opts, label) => `<fieldset class="vx-field"><legend>${label}</legend><div class="vx-seg">${opts.map(([k, t]) => `<label><input type="radio" name="${field}" value="${k}" ${k === value ? "checked" : ""}><span>${t}</span></label>`).join("")}</div></fieldset>`;
  const toggle = (field, on, label, sub) => `<label class="vx-toggle"><span class="vx-main"><b>${label}</b><small>${sub}</small></span><input type="checkbox" role="switch" name="${field}" ${on ? "checked" : ""}></label>`;
  const body = el(`<form class="form voice-form">
    ${!phone || tunable() ? "" : `<p class="note">Cette version de l'application Android n'a qu'une voix. Installez la dernière version de ClaudyBot pour choisir la voix de chaque agent.</p>`}
    ${ev.error ? `<p class="note">${esc(ev.error)}</p>` : ""}
    <p class="vx-engine">${icon("wave")}<span><b>${esc(ev.title)}</b><small>${esc(langName(engines().lang))}</small></span>${inCall ? "" : `<a href="#/voix" data-engines>Changer</a>`}</p>
    <h3 class="vx-h">Timbre</h3>
    <ul class="vx-voices">${list.map(voiceRow).join("")}</ul>
    <h3 class="vx-h">Style</h3>
    <div class="vx-styles" role="group" aria-label="Style de voix">${STYLES.filter((s) => phone || s.pitch === 1 || s.id === "posee" || s.id === "vive").map((s) => `<button type="button" class="vx-style" data-style="${s.id}">${s.label}</button>`).join("")}</div>
    <details class="vx-fine"><summary>Ajuster finement</summary>
      <label class="voice-r"><span>Débit <output data-o="rate"></output></span><input type="range" name="rate" min="0.6" max="1.6" step="0.05" value="${cur.rate}"></label>
      <label class="voice-r" ${phone ? "" : "hidden"}><span>Hauteur <output data-o="pitch"></output></span><input type="range" name="pitch" min="0.6" max="1.6" step="0.05" value="${cur.pitch}"></label></details>
    <h3 class="vx-h">Pendant l'appel</h3>
    ${seg("silence", pref.silence, [["court", "Courte"], ["normal", "Normale"], ["long", "Longue"]], "Pause avant d'envoyer ce que vous dites")}
    ${seg("read", pref.read, [["essentiel", "L'essentiel"], ["tout", "Toute la réponse"]], "Ce qui est lu à voix haute")}
    ${toggle("ptt", pref.ptt, "Appuyer pour parler", "Le micro n'écoute que pendant l'appui sur le cercle. Utile dans le bruit.")}
    ${toggle("captions", pref.captions, "Sous-titres", "Affiche ce que vous dites et les réponses.")}
    <button type="submit" class="btn primary block">${icon("check")}Enregistrer</button></form>`);
  const pick = (id) => (phone ? { voice: id, engineVoice: cur.engineVoice } : { voice: cur.voice, engineVoice: { ...cur.engineVoice, [ev.engine]: id } });
  const voiceNow = (id = $("input[name=voice]:checked", body)?.value || "") => ({ ...pick(id), rate: Number(body.elements.rate.value), pitch: Number(body.elements.pitch.value) });
  const paint = () => {
    const v = voiceNow();
    $("[data-o=rate]", body).textContent = `× ${v.rate.toFixed(2)}`; $("[data-o=pitch]", body).textContent = `× ${v.pitch.toFixed(2)}`;
    $$("[data-style]", body).forEach((b) => { const s = STYLES.find((x) => x.id === b.dataset.style); b.setAttribute("aria-pressed", String(Math.abs(s.rate - v.rate) < 0.01 && (!phone || Math.abs(s.pitch - v.pitch) < 0.01))); });
  };
  body.oninput = paint;
  $$("[data-style]", body).forEach((b) => (b.onclick = () => {
    const s = STYLES.find((x) => x.id === b.dataset.style); body.elements.rate.value = s.rate; body.elements.pitch.value = s.pitch; haptic(6); paint(); tryVoice(voiceNow());
  }));
  $$("[data-play]", body).forEach((b) => (b.onclick = () => { haptic(6); tryVoice(voiceNow(b.dataset.play)); }));
  paint();
  return new Promise((done) => {
    const sh = sheet({ title: `Voix de ${name}`, sub: "Réglée sur ce téléphone", body, cls: inCall ? "over-call vx-sheet" : "vx-sheet",
      onClose: () => { tester?.close(); tester = null; done(); } });
    const link = $("[data-engines]", body); if (link) link.onclick = () => sh.close();
    body.onsubmit = (e) => {
      e.preventDefault(); saveVoice(slug, voiceNow());
      saveCallPrefs({ silence: $("input[name=silence]:checked", body).value, read: $("input[name=read]:checked", body).value, ptt: body.elements.ptt.checked, captions: body.elements.captions.checked });
      haptic(8); toast(`Voix de ${name} enregistrée.`); sh.close();
    };
  });
}
