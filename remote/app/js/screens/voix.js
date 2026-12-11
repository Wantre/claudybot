// Réglages « Voix » (2.19) : comment ClaudyBot écoute et répond. Deux onglets (Écoute, Parole), la langue, les modèles
// gratuits à télécharger sur le PC actif, leurs mises à jour, et les services facultatifs (ElevenLabs, serveur vocal).
import { locale } from "../i18n.js";
import { api, cfg } from "../api.js";
import { state } from "../state.js";
import { $, $$, el, esc, toast, haptic, sheet, confirmSheet, skeleton, when } from "../ui.js";
import { icon } from "../icons.js";
import { engines, saveEngines, LANGS, langName, langCode, createListener, createSpeaker, phrase } from "../speech.js";
import { voiceSheet, voiceOf } from "../voice.js";

const size = (b) => (b >= 1e9 ? `${(b / 1e9).toLocaleString(locale(), { maximumFractionDigits: 1 })} Go` : `${Math.max(1, Math.round(b / 1e6))} Mo`);
const BUSY = ["queued", "engine", "downloading", "extracting", "testing"];
const STEP = { queued: "En attente", engine: "Installation du moteur", downloading: "Téléchargement", extracting: "Décompression", testing: "Essai du modèle" };
const speaks = (m, code) => m.langs.includes("*") || m.langs.includes(code);
const EXT = {
  eleven: { stt: "ElevenLabs Scribe", tts: "ElevenLabs" },
  server: { stt: "Votre serveur vocal", tts: "Votre serveur vocal" },
};

export async function render(root, { setBar }) {
  setBar({ title: "Voix", eyebrow: "Réglages", back: true, tabbar: false, fab: false });
  root.innerHTML = `<div class="scroll vo"><header class="page-head"><h1 class="display">Votre <em>voix</em></h1>
    <p class="lede">Comment ClaudyBot vous écoute et vous répond, pendant l'appel et la dictée.</p></header>
    <button type="button" class="vo-lang card" id="vo-lang"></button>
    <div class="seg big" role="tablist" aria-label="Écoute ou parole">
      <button type="button" role="tab" data-tab="stt">${icon("mic")}Écoute</button><button type="button" role="tab" data-tab="tts">${icon("wave")}Parole</button></div>
    <div id="vo-body" role="tabpanel">${skeleton(3, "card")}</div></div>`;

  let st = null, err = "", tab = sessionStorage.getItem("cb.voix.tab") || "stt", timer = 0, listener = null, heard = "", listening = false, opened = new Set();
  const speaker = createSpeaker({ onError: (m) => toast(m, { kind: "err" }) });
  const alive = () => root.isConnected && !!$(".vo", root);
  const pcName = () => cfg.pc || state.me?.pc || "ce PC";
  const model = (id) => st?.models.find((m) => m.id === id);
  const jobOf = (m) => (m.job && BUSY.includes(m.job.state) ? m.job : null);

  const choose = (id, name) => {
    const e = engines();
    saveEngines({ [tab]: id, names: { ...e.names, [id]: name } }); haptic(8); heard = ""; paint();
  };

  // ------------------------------------------------------------ lignes
  const choice = (id, name, sub, on, extra = "", attrs = "") => `<li class="vo-row ${on ? "on" : ""}">
    <button type="button" class="vo-pick" role="radio" aria-checked="${on}" data-pick="${esc(id)}" data-name="${esc(name)}" ${attrs}>
      <span class="vo-mark" aria-hidden="true">${on ? icon("check") : ""}</span><span class="vo-main"><b>${esc(name)}</b><small>${sub}</small></span></button>${extra}</li>`;

  const offer = (m) => {
    const j = jobOf(m), pct = j && j.total ? Math.min(100, Math.round((j.done / j.total) * 100)) : 0;
    const act = j
      ? `<button type="button" class="icon-btn" data-cancel="${esc(m.id)}" aria-label="Annuler : ${esc(m.name)}">${icon("x")}</button>`
      : `<button type="button" class="btn small ghost vo-get" data-get="${esc(m.id)}" aria-label="Télécharger ${esc(m.name)}, ${size(m.size)}">${icon("download")}${size(m.size)}</button>`;
    return `<li class="vo-row vo-offer"><div class="vo-main"><b>${esc(m.name)}${m.recommended ? ` <span class="vo-tag">Conseillé</span>` : ""}</b>
      <small>${esc(m.note)}</small><small class="vo-lic">Licence : ${esc(m.license)}</small>
      ${j ? `<span class="vo-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" data-bar="${pct}"><i></i></span><small class="vo-step">${STEP[j.state]}${j.state === "downloading" ? ` · ${pct} %` : "…"}</small>` : ""}
      ${m.job && m.job.state === "error" ? `<small class="vo-err">${esc(m.job.error)}</small>` : ""}</div>${act}</li>`;
  };

  const list = (items) => `<ul class="vo-list card">${items.join("")}</ul>`;
  const fold = (key, title, items) => (items.length ? `<details class="vo-fold" data-fold="${key}" ${opened.has(key) ? "open" : ""}><summary>${title} <span class="count">${items.length}</span></summary>${list(items)}</details>` : "");

  function engineList() {
    const e = engines(), cur = e[tab], code = langCode(e.lang);
    const rows = [];
    rows.push(choice("phone", tab === "stt" ? "Reconnaissance du téléphone" : "Voix du téléphone", "Aucun téléchargement", cur === "phone"));
    if (st) {
      for (const m of st.models.filter((x) => x.kind === tab && x.installed)) {
        const bad = !speaks(m, code);
        const j = jobOf(m);
        rows.push(choice(m.id, m.name, `${bad ? `<span class="vo-warn">Ne connaît pas : ${esc(langName(e.lang))}</span> · ` : ""}Sur ${esc(pcName())} · ${size(m.disk || m.size)}${j ? ` · ${STEP[j.state].toLowerCase()}…` : m.update ? ` · <span class="vo-new">mise à jour prête</span>` : ""}`, cur === m.id));
      }
      for (const k of ["eleven", "server"]) {
        const ready = k === "eleven" ? st.keys.eleven : !!st.settings.server_url;
        const sub = ready ? (k === "eleven" ? "Clé enregistrée · service en ligne" : esc(st.settings.server_url)) : k === "eleven" ? "Ajoutez une clé d'API pour l'utiliser" : "Indiquez l'adresse de votre serveur";
        rows.push(choice(k, EXT[k][tab], sub, cur === k, `<button type="button" class="icon-btn" data-conf="${k}" aria-label="Régler : ${EXT[k][tab]}">${icon("sliders")}</button>`, ready ? "" : `data-need="${k}"`));
      }
    }
    return `<h2 class="group">${tab === "stt" ? "Reconnaissance vocale" : "Voix des réponses"}</h2><ul class="vo-list card" role="radiogroup" aria-label="${tab === "stt" ? "Moteur d'écoute" : "Moteur de parole"}">${rows.join("")}</ul>
      <p class="note">${tab === "stt" ? "Le moteur coché comprend ce que vous dites pendant l'appel et la dictée." : "La voix cochée lit les réponses pendant l'appel."}</p>`;
  }

  function detail() {
    const e = engines(), cur = e[tab], m = model(cur);
    const rows = [];
    if (m && m.installed) {
      const j = jobOf(m);
      rows.push(`<li class="vo-row"><div class="vo-main"><b>Modèle</b><small>Installé · ${size(m.disk || m.size)}${m.version ? ` · version du ${esc(m.version)}` : ""}</small><small class="vo-lic">Licence : ${esc(m.license)}</small></div>
        <button type="button" class="btn small ghost vo-del" data-del="${esc(m.id)}">Supprimer</button></li>`);
      if (m.update && !j) rows.push(`<li class="vo-row"><div class="vo-main"><b>Mise à jour</b><small>Publiée le ${esc(m.update.date)} · ${size(m.update.size)}</small></div><button type="button" class="btn small primary" data-up="${esc(m.id)}">Mettre à jour</button></li>`);
    }
    if (tab === "tts") {
      rows.push(`<li class="vo-row"><button type="button" class="vo-pick" data-voice><span class="vo-main"><b>Voix et style de Claude</b><small>Chaque agent peut avoir la sienne depuis sa fiche</small></span>${icon("chev")}</button></li>`);
      rows.push(`<li class="vo-row"><button type="button" class="vo-link" data-listen>${icon("play")}Écouter</button></li>`);
    } else {
      rows.push(`<li class="vo-row"><button type="button" class="vo-link" data-try aria-pressed="${listening}">${icon(listening ? "stop" : "mic")}${listening ? "Terminer l'essai" : "Essayer le micro"}</button></li>`);
      if (listening || heard) rows.push(`<li class="vo-row"><p class="vo-heard" aria-live="polite">${esc(heard || "Parlez…")}</p></li>`);
    }
    const title = cur === "phone" ? "Téléphone" : EXT[cur] ? EXT[cur][tab] : m ? m.name : cur;
    return `<h2 class="group">${esc(title)}</h2>${m && !m.installed ? `<p class="note">Ce modèle n'est pas installé sur ${esc(pcName())} : le téléphone prend le relais.</p>` : ""}${list(rows)}`;
  }

  function downloads() {
    if (!st) return "";
    const e = engines(), code = langCode(e.lang);
    const rest = st.models.filter((m) => m.kind === tab && !m.installed);
    const mine = rest.filter((m) => !m.piper && speaks(m, code)).sort((a, b) => b.recommended - a.recommended);
    const other = rest.filter((m) => !m.piper && !speaks(m, code));
    const piper = rest.filter((m) => m.piper && speaks(m, code));
    // un téléchargement en cours reste visible, même rangé dans une liste repliée
    for (const [key, arr] of [["piper", piper], ["other", other]]) if (arr.some(jobOf)) opened.add(key);
    return `<h2 class="group">À télécharger <span class="count">${mine.length}</span></h2>
      ${mine.length ? list(mine.map(offer)) : `<p class="note">Tous les modèles adaptés à cette langue sont installés.</p>`}
      ${tab === "tts" ? fold("piper", `Voix Piper en ${esc(langName(code)).toLowerCase()}`, piper.map(offer)) : ""}
      ${fold("other", "Pour d'autres langues", other.map(offer))}
      <p class="note">Les modèles sont gratuits et tournent sur ${esc(pcName())} : rien ne part sur Internet quand vous parlez.</p>`;
  }

  function upkeep() {
    if (!st) return "";
    const eng = st.engine, used = st.models.filter((m) => m.installed).reduce((a, m) => a + (m.disk || 0), 0);
    const ej = eng.job && BUSY.includes(eng.job.state);
    const newer = eng.installed && eng.latest && eng.latest !== eng.version && eng.latest.localeCompare(eng.version, undefined, { numeric: true }) > 0;
    return `<h2 class="group">Mises à jour</h2><ul class="vo-list card">
      <li class="vo-row"><button type="button" class="vo-pick" role="switch" aria-checked="${st.settings.auto_update}" data-auto><span class="vo-main"><b>Mettre les modèles à jour tout seul</b><small>Vérifié chaque jour sur le PC</small></span><span class="switch ${st.settings.auto_update ? "on" : ""}" aria-hidden="true"><i></i></span></button></li>
      <li class="vo-row"><div class="vo-main"><b>Dernière vérification</b><small>${st.checked ? esc(when(new Date(st.checked * 1000).toISOString())) : "jamais"}${st.error ? ` · ${esc(st.error)}` : ""}</small></div><button type="button" class="btn small ghost" data-check>${icon("refresh")}Vérifier</button></li>
      ${eng.installed ? `<li class="vo-row"><div class="vo-main"><b>Moteur vocal</b><small>Version ${esc(eng.version)}${ej ? " · mise à jour…" : newer ? ` · ${esc(eng.latest)} disponible` : " · à jour"}</small></div>${newer && !ej ? `<button type="button" class="btn small ghost" data-engine>Mettre à jour</button>` : ""}</li>` : ""}
      ${st.news.map((n) => `<li class="vo-row"><div class="vo-main"><b>Nouveau modèle publié</b><small class="mono">${esc(n.asset)}</small><small>Il sera ajouté à la liste avec une prochaine version de ClaudyBot.</small></div></li>`).join("")}
      </ul><p class="note">Espace libre sur ${esc(pcName())} : ${size(st.free)}${used ? ` · modèles installés : ${size(used)}` : ""}.</p>`;
  }

  function paint() {
    if (!alive()) return;
    const e = engines(), body = $("#vo-body", root), sc = $(".vo", root), y = sc.scrollTop;
    $("#vo-lang", root).innerHTML = `<span class="set-ic">${icon("globe")}</span><span class="vo-main"><b>Langue parlée</b><small>${esc(langName(e.lang))}</small></span>${icon("chev")}`;
    $$("[data-tab]", root).forEach((b) => { const on = b.dataset.tab === tab; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
    body.innerHTML = (err ? `<div class="turn-err" role="alert">${icon("alert")}<span>${esc(err)}</span></div>` : "") + engineList() + detail() + downloads() + upkeep();
    $$("[data-bar]", body).forEach((b) => b.firstElementChild.style.setProperty("width", `${b.dataset.bar}%`));
    sc.scrollTop = y;
    bind(body);
    clearTimeout(timer);
    if (st && (st.models.some(jobOf) || (st.engine.job && BUSY.includes(st.engine.job.state)))) timer = setTimeout(load, 1200);
  }

  async function load(check = false) {
    const before = new Set((st?.models || []).filter(jobOf).map((m) => m.id));
    try { st = await api.voice.state(check); err = ""; }
    catch (e) { err = e.message; }
    if (!alive()) return;
    for (const id of before) {
      const m = model(id);
      if (m && m.job?.state === "done") toast(`${m.name} est prêt.`, engines()[m.kind] === id ? {} : { action: "Utiliser", ms: 6000, onAction: () => { tab = m.kind; choose(m.id, m.name); } });
      else if (m && m.job?.state === "error") toast(`${m.name} : ${m.job.error}`, { kind: "err", ms: 6000 });
    }
    paint();
  }

  const act = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { kind: "err" }); } await load(); };

  function bind(body) {
    $$("[data-pick]", body).forEach((b) => (b.onclick = () => { if (b.dataset.need) return configure(b.dataset.need, () => choose(b.dataset.pick, b.dataset.name)); choose(b.dataset.pick, b.dataset.name); }));
    $$("[data-conf]", body).forEach((b) => (b.onclick = () => configure(b.dataset.conf)));
    $$("[data-get]", body).forEach((b) => (b.onclick = () => { haptic(10); b.disabled = true; act(() => api.voice.model(b.dataset.get, "download")); }));
    $$("[data-up]", body).forEach((b) => (b.onclick = () => { haptic(10); act(() => api.voice.model(b.dataset.up, "update")); }));
    $$("[data-cancel]", body).forEach((b) => (b.onclick = () => act(() => api.voice.model(b.dataset.cancel, "cancel"))));
    $$("[data-del]", body).forEach((b) => (b.onclick = async () => {
      const m = model(b.dataset.del);
      if (!(await confirmSheet({ title: `Supprimer ${m.name} ?`, text: `${size(m.disk || m.size)} seront libérés sur ${pcName()}. Vous pourrez le retélécharger.`, ok: "Supprimer", danger: true }))) return;
      if (engines()[m.kind] === m.id) saveEngines({ [m.kind]: "phone" });
      act(() => api.voice.model(m.id, "delete"));
    }));
    $$("[data-fold]", body).forEach((d) => (d.ontoggle = () => (d.open ? opened.add(d.dataset.fold) : opened.delete(d.dataset.fold))));
    const v = $("[data-voice]", body); if (v) v.onclick = () => voiceSheet(null, "Claude").then(paint);
    const l = $("[data-listen]", body); if (l) l.onclick = () => { haptic(6); speaker.stop(); speaker.say([phrase("try")], voiceOf(null)); };
    const t = $("[data-try]", body); if (t) t.onclick = () => (listening ? stopTry() : startTry());
    const au = $("[data-auto]", body); if (au) au.onclick = () => act(() => api.voice.settings({ auto_update: !st.settings.auto_update }));
    const ck = $("[data-check]", body); if (ck) ck.onclick = () => { haptic(6); ck.disabled = true; load(true); };
    const en = $("[data-engine]", body); if (en) en.onclick = () => act(() => api.voice.engine("update"));
  }

  function startTry() {
    heard = ""; listening = true;
    listener = createListener({
      auto: false,
      onPartial: (x) => { if (x !== "…") { heard = x; paint(); } },
      onFinal: (x) => { heard = x || "Rien entendu."; paint(); },
      onBusy: (b) => { if (b) { heard = "Transcription…"; paint(); } },
      onError: (m) => { heard = m; listening = false; paint(); },
      onEnd: () => { listening = false; paint(); },
    });
    if (!listener.start()) listening = false;
    paint();
  }
  function stopTry() { listening = false; listener?.stop(); paint(); }

  // ------------------------------------------------------------ services facultatifs (les clés sont saisies par Monsieur)
  function configure(kind, after) {
    const s = st?.settings || {}, has = st?.keys?.[kind];
    const field = (name, label, value, extra = "") => `<label class="lbl" for="vc-${name}">${label}</label><input id="vc-${name}" name="${name}" class="input" value="${esc(value || "")}" autocomplete="off" ${extra}>`;
    const body = el(`<form class="form">
      ${kind === "eleven"
        ? `<p class="note">Service en ligne d'ElevenLabs : ce que vous dites et les réponses lues passent chez eux, selon leur offre.</p>
           ${field("eleven_key", has ? "Nouvelle clé d'API (laisser vide pour garder l'actuelle)" : "Clé d'API", "", `type="password"`)}`
        : `<p class="note">Un serveur compatible avec l'API vocale d'OpenAI (transcriptions et speech), sur votre réseau ou ailleurs.</p>
           ${field("server_url", "Adresse", s.server_url, `inputmode="url" placeholder="http://100.x.y.z:8000/v1"`)}
           ${field("server_stt_model", "Modèle d'écoute", s.server_stt_model)}${field("server_tts_model", "Modèle de parole", s.server_tts_model)}${field("server_voice", "Voix", s.server_voice)}
           ${field("server_key", has ? "Nouvelle clé (facultative)" : "Clé (facultative)", "", `type="password"`)}`}
      <p class="note">La clé est rangée dans le coffre de Windows de ${esc(pcName())} et n'est plus jamais affichée.</p>
      <button type="submit" class="btn primary block">${icon("check")}Enregistrer</button>
      ${has ? `<button type="button" class="btn ghost block" data-forget>Oublier la clé</button>` : ""}</form>`);
    const sh = sheet({ title: kind === "eleven" ? "ElevenLabs" : "Votre serveur vocal", body });
    body.onsubmit = async (ev) => {
      ev.preventDefault();
      const patch = Object.fromEntries(new FormData(body).entries());
      try { await api.voice.settings(patch); sh.close(); toast("Enregistré."); await load(); if (after && (kind === "eleven" ? st.keys.eleven : st.settings.server_url)) after(); }
      catch (e) { toast(e.message, { kind: "err" }); }
    };
    const f = $("[data-forget]", body);
    if (f) f.onclick = async () => { sh.close(); const e = engines(); for (const t of ["stt", "tts"]) if (e[t] === kind) saveEngines({ [t]: "phone" }); await act(() => api.voice.settings({ [`${kind}_forget`]: true })); };
  }

  function languageSheet() {
    const e = engines();
    const all = [...new Set([e.lang, ...LANGS])].map((c) => ({ c, n: langName(c) })).sort((a, b) => (a.c === e.lang ? -1 : b.c === e.lang ? 1 : a.n.localeCompare(b.n, "fr")));
    const body = el(`<div class="form"><input type="search" class="input" placeholder="Chercher une langue" aria-label="Chercher une langue">
      <ul class="vo-list vo-langs" role="radiogroup">${all.map((x) => `<li class="vo-row" data-q="${esc((x.n + " " + x.c).toLowerCase())}"><button type="button" class="vo-pick" role="radio" aria-checked="${x.c === e.lang}" data-lang="${x.c}"><span class="vo-mark">${x.c === e.lang ? icon("check") : ""}</span><span class="vo-main"><b>${esc(x.n)}</b><small>${x.c}</small></span></button></li>`).join("")}</ul></div>`);
    const sh = sheet({ title: "Langue parlée", sub: "Pour l'écoute, la voix et la dictée", body });
    $("input", body).oninput = (ev) => { const q = ev.target.value.trim().toLowerCase(); $$("[data-q]", body).forEach((li) => (li.hidden = q && !li.dataset.q.includes(q))); };
    $$("[data-lang]", body).forEach((b) => (b.onclick = () => { saveEngines({ lang: b.dataset.lang }); haptic(8); sh.close(); paint(); }));
  }

  $("#vo-lang", root).onclick = languageSheet;
  $$("[data-tab]", root).forEach((b) => (b.onclick = () => { tab = b.dataset.tab; sessionStorage.setItem("cb.voix.tab", tab); listener?.cancel(); listening = false; heard = ""; speaker.stop(); paint(); }));
  const leave = () => { if (location.hash.startsWith("#/voix")) return; clearTimeout(timer); listener?.cancel(); speaker.close(); removeEventListener("hashchange", leave); };
  addEventListener("hashchange", leave);
  paint();
  await load();
}
