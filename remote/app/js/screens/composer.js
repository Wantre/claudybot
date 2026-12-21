// Compositeur : texte, dictée vocale, pièces jointes, palette de commandes, sélecteurs modèle/effort/agent/PC/projet.
import { api, cfg, saveCfg, projectNew } from "../api.js";
import { state, set } from "../state.js";
import { $, $$, el, esc, sheet, settings, setSetting, toast, haptic, glyph } from "../ui.js";
import { icon } from "../icons.js";
import { agentAvatar } from "../avatar.js";
import { MODEL_META, EFFORTS, effortName, familyOf, modelLabel } from "./common.js";
import { canLocate, locate, WANTS_LOC } from "../geo.js";
import { saveDraft, loadDraft, dropDraft } from "../drafts.js";
import { createListener } from "../speech.js";
import { addInputs, bindAddInputs, openAddMenu } from "../addmenu.js";
import { quoteBlock } from "../quote.js";
import { attachPolish } from "../polish.js";
import { laterSheet } from "../later.js";
import { item as mediaItem, openViewer, annotate } from "../media.js";
import { defaults as prefDefaults, clean as cleanPrefs, syncModels } from "../convprefs.js";

export const SLASH = [
  { cmd: "/nouveau", desc: "Nouvelle conversation", local: "new" },
  { cmd: "/modele", desc: "Choisir le modèle et l'effort", local: "model" },
  { cmd: "/agent", desc: "Choisir un agent", local: "agent" },
  { cmd: "/pc", desc: "Changer de PC", local: "pc" },
  { cmd: "/arreter", desc: "Arrêter le tour en cours", local: "stop" },
  { cmd: "/memoire", desc: "Ouvrir la mémoire", local: "memory" },
  { cmd: "/capture", desc: "Capture d'écran jointe à la note", local: "capture" },
  { cmd: "/review", desc: "Revue du code modifié", pass: true },
  { cmd: "/init", desc: "Créer ou mettre à jour CLAUDE.md", pass: true },
  { cmd: "/compact", desc: "Résumer le contexte de la session", pass: true },
  { cmd: "/security-review", desc: "Revue de sécurité des changements", pass: true },
  { cmd: "/pr-comments", desc: "Lire les commentaires de la PR", pass: true },
];
const MAX_BODY = 180_000; // le serveur refuse les corps > 200 000 octets
const MAX_ATT = 10;

export function createComposer({ readOnly = false, needProject = false, onSend, onStop, onLocal, onCall = null, fixedAgent = null, ephemeral = false, sessionId = () => null, onPrefs = null, onIdeas = null }) {
  // fixedAgent : conversation avec un agent précis (écran Agents) — l'agent ne se change pas au milieu du fil.
  const c = el(`<form class="composer" novalidate>
    <div class="palette" id="palette" role="listbox" aria-label="Commandes" hidden></div>
    <div class="q-chips" id="q-chips" aria-label="Passages cités" hidden></div>
    <div class="attach-row" id="attach-row" hidden></div>
    <button type="button" class="paste-chip" id="paste-chip" hidden>${icon("plus")}Coller l'image copiée</button>
    <div class="ctx-row" role="toolbar" aria-label="Contexte du tour">
      <button type="button" class="ctx model" id="ctx-model"></button>
      <button type="button" class="ctx boost" id="ctx-boost" hidden></button>
      <button type="button" class="ctx" id="ctx-agent"></button>
      ${onIdeas ? `<button type="button" class="ctx" id="ctx-ideas" aria-label="Dicter mes idées">${icon("bulb")}Idées</button>` : ""}
      <button type="button" class="ctx" id="ctx-proj" hidden></button>
      <button type="button" class="ctx eph" id="ctx-eph" hidden aria-pressed="false"></button>
      <button type="button" class="ctx loc" id="ctx-loc" hidden aria-pressed="false"></button>
      <button type="button" class="ctx" id="ctx-pc"></button>
    </div>
    <div class="input-row">
      <button type="button" class="icon-btn soft" id="att" aria-label="Ajouter : photo, image ou fichier" aria-haspopup="dialog">${icon("plus")}</button>
      ${addInputs("att")}
      <label class="field"><span class="sr-only">Message pour Claude</span>
        <textarea id="msg" rows="1" placeholder="Demandez à Claude…" enterkeyhint="send" autocomplete="off"></textarea></label>
      <button type="button" class="icon-btn soft" id="mic" aria-label="Dicter" aria-pressed="false">${icon("mic")}</button>
      <button type="submit" class="send" id="send" aria-label="Envoyer" title="Envoyer (appui long : plus tard)" disabled>${icon("send")}</button>
      <button type="button" class="send callbtn" id="call" aria-label="Mode Appel : parler avec Claude" hidden>${icon("wave")}</button>
      <button type="button" class="send stop" id="stop" aria-label="Arrêter le tour" hidden>${icon("stop")}</button>
    </div>
  </form>`);
  const ta = $("#msg", c), send = $("#send", c), stop = $("#stop", c), pal = $("#palette", c);
  let polish = null;   // bouton ✨ (polish.js)
  const quotes = [];   // passages cités, envoyés en tête du message
  const paintQuotes = () => {
    const box = c.querySelector("#q-chips"); box.hidden = !quotes.length; box.innerHTML = "";
    quotes.forEach((q, i) => {
      const chip = el(`<p class="q-chip">${icon("reply")}<span><b>${q.who === "me" ? "Mon message" : "Claude"}</b><i></i></span><button type="button" class="icon-btn" aria-label="Retirer la citation">${icon("x")}</button></p>`);
      chip.querySelector("i").textContent = q.text.replace(/\s+/g, " ").slice(0, 140);
      chip.querySelector("button").onclick = () => { quotes.splice(i, 1); paintQuotes(); };
      box.append(chip);
    });
  };
  const withQuotes = (text) => (!quotes.length || text.startsWith("/") ? text : quotes.map(quoteBlock).join("\n\n") + "\n\n" + text);
  const files = []; let project = null; let eph = !!ephemeral; let locOn = false;
  // 2.29 : modèle (ou Auto), mode renforcé et effort sont propres à CETTE conversation ; la conversation les retient (chat.js)
  let P = prefDefaults();
  const setPref = (k, v) => { P = { ...P, [k]: v }; onPrefs && onPrefs({ ...P }); };
  const scope = { get: (k) => P[k], set: setPref, sub: "Pour cette conversation seulement" };
  if (readOnly) { c.classList.add("ro"); ta.disabled = true; ta.placeholder = "Projet protégé : lecture seule"; $$("button", c).forEach((b) => (b.disabled = true)); }
  else if (fixedAgent) ta.placeholder = `Demandez à ${fixedAgent.name}…`;
  // Texte d'aide sur UNE ligne : nom entier si la place suffit, sinon prénom de l'agent, sinon formule courte (jamais coupé en deux).
  let group = null;   // conversation de groupe : « @ » ne propose que les membres, plus « @tous »
  let phName = fixedAgent ? fixedAgent.name : "Claude", phCx = null;
  const fitPh = (name) => {
    if (readOnly) return;
    phName = name || "Claude";
    if (group) { ta.placeholder = "Écrire au groupe…"; return; }
    const full = `Demandez à ${phName}…`, first = String(phName).split(/\s+[·\-–—|:]\s+|\s+/)[0] || phName;
    const cs = getComputedStyle(ta), w = ta.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - 4;
    if (!(w > 40)) { ta.placeholder = full; return; }
    phCx = phCx || document.createElement("canvas").getContext("2d");
    phCx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    ta.placeholder = [full, `Demandez à ${first}…`, `À ${first}…`, "Votre message…"].find((t) => phCx.measureText(t).width <= w) || "Message…";
  };
  if (window.ResizeObserver) new ResizeObserver(() => fitPh(phName)).observe(ta);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitPh(phName));

  const paintBoost = () => {
    const b = $("#ctx-boost", c), m = P.boost || "";
    c.classList.toggle("boost-ultracode", m === "ultracode"); c.classList.toggle("boost-profond", m === "profond");
    b.hidden = !m; if (!m) return;
    b.innerHTML = `${icon(m === "ultracode" ? "bolt" : "wand")}<span>${m === "ultracode" ? "UltraCode" : "Profond"}</span>${icon("x")}`;
    b.setAttribute("aria-label", `Mode ${m === "ultracode" ? "UltraCode" : "Profond"} actif. Désactiver`);
    b.onclick = () => { haptic(6); setPref("boost", ""); paintBoost(); toast("Mode renforcé désactivé pour cette conversation."); };
  };
  const paintCtx = () => {
    paintBoost();
    const m = P.model || "auto", meta = MODEL_META[m];
    $("#ctx-model", c).innerHTML = `<span class="mdot ${meta.cls}" aria-hidden="true"></span>${meta.name}${P.effort && familyOf(m) !== "haiku" ? ` · ${effortName(P.effort)}` : ""}${icon("down")}`;
    $("#ctx-model", c).setAttribute("aria-label", `Modèle : ${meta.name}${P.effort ? ", effort " + effortName(P.effort) : ""}. Changer`);
    const ag = fixedAgent || state.agents.find((a) => a.slug === settings.agent);
    $("#ctx-agent", c).innerHTML = `${icon("agent")}${esc(ag ? ag.name : "Claude")}`;
    $("#ctx-agent", c).setAttribute("aria-label", fixedAgent ? `Agent : ${ag.name}` : `Agent : ${ag ? ag.name : "Claude par défaut"}. Changer`);
    $("#ctx-agent", c).classList.toggle("fixed", !!fixedAgent);
    fitPh(ag ? ag.name : "Claude");   // le champ suit l'agent choisi (avant : « Demandez à Claude… » même avec un agent)
    $("#ctx-pc", c).innerHTML = `${icon("pc")}${esc(cfg.pc || state.me?.pc || "PC")}`;
    $("#ctx-pc", c).setAttribute("aria-label", `PC : ${cfg.pc || state.me?.pc}. Changer`);
    const ep = $("#ctx-eph", c); ep.hidden = !needProject; ep.classList.toggle("on", eph); ep.setAttribute("aria-pressed", String(eph));
    ep.innerHTML = `${icon("clock")}${eph ? "Éphémère" : "Éphémère ?"}`;
    ep.setAttribute("aria-label", eph ? "Conversation éphémère : supprimée après un temps d'inactivité. Désactiver" : "Rendre cette conversation éphémère");
    c.classList.toggle("is-eph", eph);
    const lc = $("#ctx-loc", c), wants = WANTS_LOC.test(ta.value);
    lc.hidden = readOnly || !(locOn || canLocate() || wants); lc.classList.toggle("on", locOn); lc.classList.toggle("hint", wants && !locOn);
    lc.setAttribute("aria-pressed", String(locOn));
    lc.innerHTML = `${icon("locate")}${locOn ? "Position partagée" : wants ? "Partager ma position ?" : "Position"}`;
    lc.setAttribute("aria-label", locOn ? "Position du téléphone jointe au prochain message. Ne plus la partager" : "Joindre la position du téléphone au prochain message");
    const pj = $("#ctx-proj", c); pj.hidden = !needProject || eph;
    if (needProject) { pj.innerHTML = `${icon("folder")}${project ? esc(project.name) : "Choisir un projet"}`; pj.classList.toggle("warn", !project); pj.setAttribute("aria-label", project ? `Projet : ${project.name}. Changer` : "Choisir un projet"); }
  };
  const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 168) + "px"; };
  const valid = () => {
    const empty = !ta.value.trim() && !files.length; send.disabled = readOnly || empty;
    const run = c.classList.contains("running"), callBtn = c.querySelector("#call");
    const show = !!(callBtn && onCall) && empty && !readOnly;   // champ vide : le bouton d'envoi devient « Appel » (même pendant un tour)
    if (callBtn) callBtn.hidden = !show;
    send.hidden = show || (run && empty);
    c.classList.toggle("typed", !empty);
    send.setAttribute("aria-label", run ? "Envoyer après ce tour" : "Envoyer");
    polish?.refresh();
  };

  // ---- palette
  let palIdx = 0;
  // ---- @agent (2.15) : taper « @ » propose les agents ; l'agent mentionné est appelé par Claude (outil agent_ask)
  const ments = new Map();   // nom affiché -> slug
  const mentTok = () => { const before = ta.value.slice(0, ta.selectionStart ?? ta.value.length); return before.match(/(^|\s)@([\p{L}\p{N}_-]*)$/u); };
  const mentionable = () => group ? [{ slug: "__all", name: "tous", purpose: "Tout le groupe répond" }, ...group.members.map((m) => ({ purpose: "", ...(state.agents || []).find((a) => a.slug === m.slug), ...m }))] : (state.agents || []);
  const paintMent = (m) => {
    const q = m[2].toLowerCase(), cur = fixedAgent ? fixedAgent.slug : "";
    const list = mentionable().filter((a) => a.slug !== cur && (!q || a.name.toLowerCase().includes(q) || a.slug.includes(q)))
      .sort((a, b) => (b.name.toLowerCase().startsWith(q) ? 1 : 0) - (a.name.toLowerCase().startsWith(q) ? 1 : 0)).slice(0, group ? 7 : 6);
    if (!list.length) { pal.hidden = true; ta.removeAttribute("aria-activedescendant"); return; }
    palIdx = Math.min(palIdx, list.length - 1);
    pal.innerHTML = `<p class="pal-head">Mentionner un agent</p>` + list.map((a, i) => `<button type="button" role="option" id="pal-${i}" class="pal-item pal-ag ${i === palIdx ? "on" : ""}" aria-selected="${i === palIdx}" data-ag="${esc(a.slug)}">
      ${a.avatar ? agentAvatar(a.avatar, 26, { label: a.name }) : glyph(a.slug, 26)}<span class="pal-ag-n">@${esc(a.name)}</span><small>${esc(a.purpose || a.role || "")}</small></button>`).join("");
    pal.hidden = false; ta.setAttribute("aria-activedescendant", "pal-" + palIdx);
    $$(".pal-item", pal).forEach((b) => b.onmousedown = (e) => { e.preventDefault(); pickAgent(b.dataset.ag); });
  };
  const pickAgent = (slug) => {
    const a = mentionable().find((x) => x.slug === slug); const m = mentTok(); if (!a || !m) return;
    haptic(6); pal.hidden = true;
    const end = ta.selectionStart ?? ta.value.length, start = end - m[2].length - 1;
    ta.value = ta.value.slice(0, start) + "@" + a.name + " " + ta.value.slice(end);
    const pos = start + a.name.length + 2; ta.setSelectionRange(pos, pos); ments.set(a.name, a.slug); grow(); valid(); ta.focus();
  };
  const mentionsOf = (text) => [...ments].filter(([n]) => new RegExp("(^|\\s)@" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\p{L}\\p{N}_-])", "u").test(text)).map(([, s]) => s);
  const paintPal = () => {
    const mt = mentTok(); if (mt) return paintMent(mt);
    const v = ta.value; const show = /^\/[\w-]*$/.test(v);
    if (!show) { pal.hidden = true; ta.removeAttribute("aria-activedescendant"); return; }
    const list = SLASH.filter((s) => s.cmd.startsWith(v.toLowerCase()));
    if (!list.length) { pal.hidden = true; return; }
    palIdx = Math.min(palIdx, list.length - 1);
    pal.innerHTML = `<p class="pal-head">Commandes</p>` + list.map((s, i) => `<button type="button" role="option" id="pal-${i}" class="pal-item ${i === palIdx ? "on" : ""}" aria-selected="${i === palIdx}" data-cmd="${s.cmd}">
      <span class="mono">${s.cmd}</span><span>${s.desc}</span><small>${s.pass ? "Claude Code" : "App"}</small></button>`).join("");
    pal.hidden = false; ta.setAttribute("aria-activedescendant", "pal-" + palIdx);
    $$(".pal-item", pal).forEach((b) => b.onmousedown = (e) => { e.preventDefault(); pick(b.dataset.cmd); });
  };
  const pick = (cmd) => {
    const s = SLASH.find((x) => x.cmd === cmd); haptic(6); pal.hidden = true;
    if (s.local) { ta.value = ""; grow(); valid(); return runLocal(s.local); }
    ta.value = s.cmd + " "; grow(); valid(); ta.focus();
  };
  const runLocal = (k) => {
    if (k === "model") return modelSheet(ta.value, paintCtx, scope);
    if (k === "agent") return agentSheet(paintCtx);
    if (k === "pc") return pcSheet(paintCtx);
    onLocal && onLocal(k);
  };
  let wantsWas = false;
  ta.addEventListener("input", () => { keep(); grow(); valid(); palIdx = 0; paintPal(); const w = WANTS_LOC.test(ta.value); if (w !== wantsWas) { wantsWas = w; paintCtx(); } });
  ta.addEventListener("keydown", (e) => {
    if (!pal.hidden && ["ArrowDown", "ArrowUp", "Tab", "Enter", "Escape"].includes(e.key)) {
      const items = $$(".pal-item", pal);
      if (e.key === "Escape") { pal.hidden = true; return; }
      e.preventDefault();
      if (e.key === "ArrowDown") palIdx = (palIdx + 1) % items.length; else if (e.key === "ArrowUp") palIdx = (palIdx - 1 + items.length) % items.length;
      else return items[palIdx].dataset.ag ? pickAgent(items[palIdx].dataset.ag) : pick(items[palIdx].dataset.cmd);
      return paintPal();
    }
    if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) { e.preventDefault(); c.requestSubmit(); }
  });
  ta.addEventListener("blur", () => setTimeout(() => (pal.hidden = true), 120));

  // ---- pièces jointes
  $("#att", c).onclick = () => openAddMenu(c, "att", { note: `${MAX_ATT} pièces jointes au plus, 15 Mo chacune.` });
  // un seul ajout à la fois : deux choix rapprochés ne se mélangent pas et la limite reste juste
  let adding = Promise.resolve();
  const addFiles = (list) => (adding = adding.then(() => addNow(list)).catch((e) => toast(e.message || "Ajout impossible.", { kind: "err" })));
  const addNow = async (list) => {
    const refused = []; let over = 0;
    for (const f of list) {
      if (files.length >= MAX_ATT) { over++; continue; }
      const isText = /^text\/|json|xml|javascript|csv|yaml|toml/.test(f.type) || /\.(md|txt|py|js|ts|tsx|jsx|json|css|html|sh|ps1|yml|yaml|toml|csv|log|ini|sql|rs|go|java|kt|c|cpp|h)$/i.test(f.name);
      const item = { name: f.name, size: f.size, kind: isText ? "text" : f.type.startsWith("image/") ? "image" : "bin" };
      try {
        if (!f.size) { refused.push(`${f.name} est vide`); continue; }
        if (isText && f.size <= 120_000) item.text = await f.text();
        else {
          if (f.size > 15_000_000) { refused.push(`${f.name} dépasse 15 Mo`); continue; }
          if (isText) item.kind = "bin";   // gros fichier texte : envoyé comme fichier au lieu d'être refusé
          await f.slice(0, 1).arrayBuffer();   // lisible ? (un fichier distant peut ne pas l'être)
          item.file = f;
        }
      } catch { refused.push(`${f.name} est illisible`); continue; }
      if (item.kind === "image") item.url = URL.createObjectURL(f);
      files.push(item);
    }
    if (over) refused.push(`${over} de trop (${MAX_ATT} au plus)`);
    if (refused.length) toast(`Non ajouté : ${refused.join(", ")}.`, { kind: "err", ms: 6000 });
    paintFiles(); valid(); keep();
  };
  bindAddInputs(c, "att", addFiles);
  const stamp = () => new Date().toLocaleTimeString("fr-FR").replace(/\D/g, "");
  /** Une image collée s'appelle toujours « image.png » : on lui donne un nom qui la distingue. */
  const named = (f, i = 0) => (/^image\.\w+$/i.test(f.name || "") || !f.name)
    ? new File([f], `image-collee-${stamp()}${i ? "-" + i : ""}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }) : f;
  ta.addEventListener("paste", (e) => {
    const got = [...(e.clipboardData?.files || [])];
    if (!got.length || readOnly) return;   // texte : collage normal
    e.preventDefault(); haptic(8); addFiles(got.map(named));
  });
  c.addEventListener("dragover", (e) => { if (!readOnly && [...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); c.classList.add("dropping"); } });
  c.addEventListener("dragleave", (e) => { if (!c.contains(e.relatedTarget)) c.classList.remove("dropping"); });
  c.addEventListener("drop", (e) => { c.classList.remove("dropping"); const got = [...(e.dataTransfer?.files || [])]; if (!got.length || readOnly) return; e.preventDefault(); addFiles(got.map(named)); });
  // App Android : image insérée par le clavier (presse-papiers, GIF) ou image copiée, transmise par l'application
  const nat = window.CBNative;
  if (nat && typeof nat.takePaste === "function" && !readOnly) {
    window.__cbPaste = () => {
      let x; try { x = JSON.parse(nat.takePaste() || "null"); } catch { x = null; }
      if (!x || !x.data) return toast(x?.error || "Image illisible.", { kind: "err" });
      const bin = atob(x.data), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      haptic(8); addFiles([named(new File([bytes], x.name || "image.png", { type: x.mime || "image/png" }))]);
    };
  }
  const chip = $("#paste-chip", c); let clipSeen = 0;
  const lookClip = () => {
    if (readOnly || !nat || typeof nat.clipImage !== "function") return;
    let at = 0; try { at = +nat.clipImage(); } catch { at = 0; }   // ne lit que le type : l'image n'est ouverte qu'à l'appui
    chip.hidden = !at || at === clipSeen; chip.dataset.at = at;
  };
  chip.onclick = () => { clipSeen = +chip.dataset.at; chip.hidden = true; try { nat.clipPaste(); } catch { toast("Collage impossible.", { kind: "err" }); } };
  ta.addEventListener("focus", lookClip);
  /** Aperçu d'une image jointe, avec « Dessin » : l'image annotée prend sa place avant l'envoi. */
  const seeFile = (f) => {
    if (!f || !f.url) return;
    openViewer([mediaItem({ url: f.url, name: f.name })], 0, { draw: async () => {
      const out = await annotate(f.file || f.url, f.name);
      const i = files.indexOf(f);
      if (!out || i < 0) return;
      URL.revokeObjectURL(f.url);
      files[i] = { name: out.name, size: out.size, kind: "image", file: out, url: URL.createObjectURL(out) };
      paintFiles(); valid(); keep(); haptic(8);
    } });
  };
  const paintFiles = () => {
    const row = $("#attach-row", c); row.hidden = !files.length;
    row.innerHTML = files.map((f, i) => `<span class="att ${f.kind}">${f.kind === "image" ? `<button type="button" class="att-see" data-see="${i}" aria-label="Voir ${esc(f.name)}"><img src="${f.url}" alt="${esc(f.name)}"></button>` : icon("file")}<span class="att-n">${esc(f.name)}</span><small>${f.kind === "text" ? Math.ceil(f.size / 1024) + " Ko" : f.kind === "image" ? "image" : "fichier"}</small>
      <button type="button" class="att-x" data-i="${i}" aria-label="Retirer ${esc(f.name)}">${icon("x")}</button></span>`).join("");
    $$(".att-x", row).forEach((b) => b.onclick = () => { const f = files.splice(+b.dataset.i, 1)[0]; f.url && URL.revokeObjectURL(f.url); paintFiles(); valid(); keep(); });
    $$("[data-see]", row).forEach((b) => b.onclick = () => seeFile(files[+b.dataset.see]));
    requestAnimationFrame(() => row.classList.toggle("more", row.scrollWidth > row.clientWidth + 4));   // fondu : il y en a plus à droite
  };

  // ---- brouillon : texte et pièces jointes retrouvés en revenant dans la conversation
  let draftKey = null, keepT = 0;
  const keepNow = () => { clearTimeout(keepT); keepT = 0; if (draftKey && !readOnly) saveDraft(draftKey, { text: ta.value, files }); };
  const keep = () => { clearTimeout(keepT); keepT = setTimeout(keepNow, 250); };
  const onHide = () => { if (keepT) keepNow(); };
  addEventListener("pagehide", onHide); document.addEventListener("visibilitychange", onHide);
  const openDraft = async (key) => {
    if (key === draftKey) return;
    const old = draftKey; draftKey = key;
    if (ta.value || files.length) { if (old) dropDraft(old); keepNow(); return; }   // le fil vient d'obtenir son numéro : le brouillon le suit
    const d = await loadDraft(key);
    if (!d || draftKey !== key || ta.value || files.length) return;
    ta.value = d.text || "";
    for (const f of d.files || []) files.push({ ...f, url: f.kind === "image" && f.file ? URL.createObjectURL(f.file) : undefined });
    paintFiles(); grow(); valid();
  };
  let lastSent = null;

  // ---- dictée vocale : moteur choisi dans Réglages, Voix (téléphone ou modèle du PC), dans la langue choisie (speech.js)
  let lst = null, recOn = false;
  const mic = $("#mic", c);
  const setRec = (on) => {
    recOn = on; mic.classList.toggle("rec", on); mic.setAttribute("aria-pressed", String(on));
    mic.setAttribute("aria-label", on ? "Arrêter la dictée" : "Dicter");
  };
  // arrêter : ce qui vient d'être dit est transcrit ; l'état est remis à zéro quoi qu'il arrive
  const stopRec = () => { setRec(false); const l = lst; lst = null; try { l?.stop(); } catch { /* déjà arrêté */ } };
  const dictate = () => {
    let base = ta.value ? ta.value.replace(/\s*$/, " ") : "", finals = "";
    const l = createListener({
      silence: 1500, auto: true,
      onPartial: (t) => { if (l.kind === "phone") { ta.value = base + finals + t; grow(); valid(); } },
      onFinal: (t) => {
        if (!t) return;
        if (l.kind === "phone") { finals += t + " "; ta.value = base + finals; }
        else ta.value = (ta.value ? ta.value.replace(/\s*$/, " ") : "") + t + " ";   // arrive après coup : on ajoute à la suite
        grow(); valid();
      },
      onBusy: (b) => mic.classList.toggle("busy", b),
      onError: (msg, fatal) => { toast(msg); if (fatal) { setRec(false); lst = null; } },
      onEnd: () => { if (lst !== l) return; lst = null; if (recOn && l.kind === "pc") dictate(); else setRec(false); },
    });
    lst = l; setRec(true);
    if (!l.start()) { lst = null; setRec(false); ta.focus(); return false; }
    return true;
  };
  mic.onclick = () => {
    if (recOn) { stopRec(); haptic(8); return; }
    if (dictate()) haptic(14);
  };

  $("#ctx-model", c).onclick = () => modelSheet(ta.value, paintCtx, scope);
  if (onIdeas) $("#ctx-ideas", c).onclick = () => { haptic(8); stopRec(); onIdeas(project); };
  $("#ctx-agent", c).onclick = () => (fixedAgent ? toast(`Conversation avec ${fixedAgent.name}.`) : agentSheet(paintCtx));
  $("#ctx-pc", c).onclick = () => pcSheet(paintCtx);
  $("#ctx-eph", c).onclick = () => { haptic(6); eph = !eph; paintCtx(); if (eph) toast("Conversation éphémère : effacée après un temps sans activité."); };
  $("#ctx-loc", c).onclick = async () => {
    haptic(6);
    if (locOn) { locOn = false; paintCtx(); return; }
    if (!canLocate()) { toast("Position indisponible ici : ouvrez ClaudyBot dans l'app Android."); return; }
    try { await locate(); locOn = true; paintCtx(); toast("Position jointe à vos messages dans cette conversation."); }
    catch (e) { toast(e.message, { kind: "err" }); }
  };
  $("#ctx-proj", c).onclick = () => projectSheet((p) => { project = p; paintCtx(); });
  stop.onclick = () => { haptic([10, 40, 10]); onStop && onStop(); };

  const b64 = (f) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => ko(r.error); r.readAsDataURL(f); });
  /** Position fraîche si Monsieur la partage (sinon rien) : un échec n'empêche jamais l'envoi. */
  const here = async () => {
    if (!locOn) return undefined;
    try { return await locate(10000); } catch (e) { toast(`${e.message} Message envoyé sans position.`, { kind: "err" }); return undefined; }
  };
  let sending = false;   // taper pendant l'envoi des pièces ne doit pas envoyer deux fois
  c.addEventListener("submit", async (e) => {
    e.preventDefault(); if (send.disabled || sending) return;
    sending = true;
    try { await submit(); } finally { sending = false; }
  });
  // 2.28 : appui long, clic droit ou Ctrl+Maj+Entrée sur « Envoyer » — programmer ou mettre en file
  const openLater = () => {
    if (readOnly || sending || send.disabled) return;
    if (recOn) stopRec();
    laterSheet({ running: c.classList.contains("running"), onPick: async (later) => {
      if (sending) return;
      sending = true;
      try { await submit(later); } finally { sending = false; }
    } });
  };
  let pressT = 0, held = false;
  const release = () => clearTimeout(pressT);
  send.addEventListener("pointerdown", (e) => { if (e.button) return; held = false; release(); pressT = setTimeout(() => { held = true; haptic(18); openLater(); }, 480); });
  ["pointerup", "pointerleave", "pointercancel"].forEach((n) => send.addEventListener(n, release));
  send.addEventListener("click", (e) => { if (held) { e.preventDefault(); e.stopPropagation(); held = false; } });
  send.addEventListener("contextmenu", (e) => { e.preventDefault(); release(); if (!held) { openLater(); held = e.pointerType !== "mouse" && e.button !== 2; } });
  send.addEventListener("keydown", () => { held = false; });
  c.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.shiftKey && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); openLater(); } }, true);
  const submit = async (later) => {
    polish?.settle();
    let text = ta.value.trim();
    const sl = SLASH.find((s) => s.local && text === s.cmd); if (sl) { ta.value = ""; return runLocal(sl.local); }
    if (needProject && !project && !eph) { toast("Choisissez d'abord un projet."); return projectSheet((p) => { project = p; paintCtx(); }); }
    await adding;
    const going = [...files];   // ce qui part : un ajout fait pendant l'envoi reste dans le compositeur
    const texts = going.filter((f) => f.kind === "text"), others = going.filter((f) => f.kind !== "text");
    for (const f of texts) text += `\n\nPièce jointe : ${f.name}\n\`\`\`\n${f.text}\n\`\`\``;
    if (new Blob([text]).size > MAX_BODY) { toast("Message trop long (180 Ko max)."); return; }
    const attachments = []; let waitFiles;
    if (others.length) {
      send.disabled = true;
      try {
        for (const [i, f] of others.entries()) {
          toast(others.length > 1 ? `Envoi de la pièce jointe ${i + 1} sur ${others.length}…` : "Envoi de la pièce jointe…", { id: "envoi" });
          if (!f.id || f.pc !== cfg.pc) {   // déjà reçue lors d'un essai précédent : on ne la renvoie pas
            const r = await api.upload(f.name, await b64(f.file)); if (!r || !r.id) throw new Error(`${f.name} : refusé par le serveur`);
            f.id = r.id; f.pc = cfg.pc;
          }
          attachments.push(f.id);
        }
      }
      catch (err) {
        if (err.status === 0 && !later) { attachments.length = 0; waitFiles = others; }   // 2.31 : pas de réseau : les fichiers attendent avec le message
        else { toast(err.message || "Pièce jointe refusée.", { kind: "err" }); valid(); return; }
      }
    }
    if (recOn) stopRec();
    haptic(10);
    lastSent = { text: ta.value, files: going.map((f) => ({ ...f, id: undefined })), quotes: [...quotes] };
    const location = later ? undefined : await here();   // un envoi différé ne garde pas une position périmée
    let mentions = mentionsOf(text); ments.clear();
    const everyone = !!group && /(^|\s)@tous(?![\p{L}\p{N}_-])/iu.test(text); mentions = mentions.filter((x) => x !== "__all");
    onSend({ later, everyone: everyone || undefined, mentions: mentions.length ? mentions : undefined, message: withQuotes(text), display: withQuotes(ta.value.trim()), files: going.map((f) => ({ name: f.name, kind: f.kind, url: f.url, id: f.id })), model: P.model || "auto", effort: P.effort || undefined, boost: P.boost || undefined, ephemeral: (needProject && eph) || undefined, agent: fixedAgent ? fixedAgent.slug : settings.agent || undefined, cwd: project && project.cwd, attachments, waitFiles, location });
    if (!text.startsWith("/")) { quotes.length = 0; paintQuotes(); }
    for (const f of going) { const i = files.indexOf(f); if (i >= 0) files.splice(i, 1); }
    const keepUrls = going.map((f) => f.url).filter(Boolean);   // vignettes affichées dans le fil : libérées plus tard
    setTimeout(() => keepUrls.forEach((u) => URL.revokeObjectURL(u)), 10 * 60 * 1000);
    ta.value = ""; polish?.reset(); paintFiles(); grow(); valid();
    clearTimeout(keepT); keepT = 0; if (draftKey) dropDraft(draftKey);
  };

  c.querySelector("#call").onclick = () => { if (onCall) { haptic(14); if (recOn) stopRec(); onCall(); } };
  const row = $(".ctx-row", c), fade = () => row.classList.toggle("more", row.scrollWidth - row.scrollLeft - row.clientWidth > 4);
  row.addEventListener("scroll", fade, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(fade).observe(row);
  new MutationObserver(fade).observe(row, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  if (!readOnly) polish = attachPolish({ composer: c, field: $(".field", c), ta, session: sessionId, changed: () => { grow(); valid(); keep(); } });
  paintCtx(); valid();
  return {
    el: c, focus: () => ta.focus(), getText: () => ta.value, setText: (t) => { ta.value = t; grow(); valid(); },
    setRunning(on) { stop.hidden = !on; c.classList.toggle("running", on); valid(); },
    /** Renvoie un message mis en attente, tel qu'il avait été préparé. */
    resend: (b) => onSend(b),
    /** Répondre à un passage : il s'affiche au-dessus du champ et part avec le prochain message. */
    addQuote(q) {
      if (readOnly) return;
      if (quotes.some((x) => x.text === q.text)) return ta.focus();
      if (quotes.length >= 3) quotes.shift();
      quotes.push(q); paintQuotes(); ta.focus();
    },
    /** Rend au champ un texte qui n'est pas parti, sans écraser ce qui y est. */
    addText(t) { if (!t) return; ta.value = [ta.value.trim(), t].filter(Boolean).join("\n\n"); grow(); valid(); keepNow(); },
    /** Bouton d'une réponse (bloc cbui « actions ») : envoie ce texte avec les réglages du compositeur. */
    sendText(text) {
      if (needProject && !project && !eph) { ta.value = text; grow(); valid(); toast("Choisissez d'abord un projet."); projectSheet((p) => { project = p; paintCtx(); }); return false; }
      here().then((location) => onSend({ message: text, display: text, files: [], model: P.model || "auto", effort: P.effort || undefined, boost: P.boost || undefined,
        ephemeral: (needProject && eph) || undefined, agent: fixedAgent ? fixedAgent.slug : settings.agent || undefined, cwd: project && project.cwd, attachments: [], location }));
      return true;
    },
    /** Partage la position pour ce fil (comme le bouton « Position »), demandé depuis le Tableau. */
    async shareLocation() {
      if (!canLocate()) { toast("Position indisponible ici : ouvrez ClaudyBot dans l'app Android."); return false; }
      try { await locate(); locOn = true; paintCtx(); return true; } catch (e) { toast(`${e.message} Message envoyé sans position.`, { kind: "err" }); return false; }
    },
    /** Mode Appel : envoie une phrase dite, avec les réglages du compositeur (modèle, agent, projet). false si un projet manque. */
    sendVoice(text, images = []) {   // images : l'écran partagé au moment de la phrase
      if (needProject && !project && !eph) { toast("Choisissez d'abord un projet."); projectSheet((p) => { project = p; paintCtx(); }); return false; }
      const up = Promise.all(images.map(async (blob) => {
        const name = `ecran-${stamp()}.${blob.type === "image/jpeg" ? "jpg" : "png"}`;
        try { const r = await api.upload(name, await b64(blob)); return r?.id ? { id: r.id, name, kind: "image", url: URL.createObjectURL(blob) } : null; }
        catch { toast("L'écran n'a pas pu être joint.", { kind: "err" }); return null; }
      }));
      Promise.all([here(), up]).then(([location, got]) => {
        const ok = got.filter(Boolean);
        onSend({ message: text, display: text, files: ok.map(({ name, kind, url }) => ({ name, kind, url })), voice: true, model: P.model || "auto", effort: P.effort || undefined, boost: P.boost || undefined,
          ephemeral: (needProject && eph) || undefined, agent: fixedAgent ? fixedAgent.slug : settings.agent || undefined, cwd: project && project.cwd, attachments: ok.map((x) => x.id), location });
      });
      return true;
    },
    /** Envoie un texte préparé (note de l'appel) avec ses images, par le chemin habituel. */
    async sendWith(text, list = []) {
      if (readOnly || sending) { toast("Un message est déjà en cours d'envoi."); return false; }
      if (needProject && !project && !eph) { toast("Choisissez d'abord un projet."); projectSheet((p) => { project = p; paintCtx(); }); return false; }
      if (files.length + list.length > MAX_ATT) { toast("10 pièces jointes au plus : retirez-en."); return false; }
      if (list.length) await addFiles(list);
      ta.value = [ta.value.trim(), text].filter(Boolean).join("\n\n"); grow(); valid();
      c.requestSubmit();
      return true;
    },
    stopDictation: () => { if (recOn) stopRec(); },
    addFiles: (list) => addFiles(list),
    draft: openDraft,
    /** Fermeture du fil : le dernier état du champ est gardé. */
    leave() { if (keepT) keepNow(); removeEventListener("pagehide", onHide); document.removeEventListener("visibilitychange", onHide); },
    /** L'envoi a échoué (PC injoignable…) : le message et ses pièces jointes reviennent dans le champ. */
    giveBack() {
      if (!lastSent || ta.value || files.length) return;
      ta.value = lastSent.text; for (const f of lastSent.files) files.push({ ...f, url: f.kind === "image" && f.file ? URL.createObjectURL(f.file) : undefined });
      quotes.push(...(lastSent.quotes || [])); paintQuotes();
      lastSent = null; paintFiles(); grow(); valid(); keepNow();
    },
    setProject(p) { project = p; paintCtx(); },
    /** Réglages retenus de la conversation (modèle, effort, mode renforcé), ou le point de départ. Ne déclenche pas onPrefs. */
    setPrefs(p) { const { at, ...rest } = cleanPrefs(p); P = { ...prefDefaults(), ...rest }; paintCtx(); },
    getPrefs: () => ({ ...P }),
    /** Fil déjà lié à un agent (lu dans l'historique) : la pastille et le champ affichent son nom, et les envois restent avec lui. */
    lockAgent(a) {
      if (!a || !a.slug || (fixedAgent && fixedAgent.slug === a.slug)) return;
      fixedAgent = { slug: a.slug, name: a.name || a.slug }; paintCtx();
    },
    dictate: () => mic.click(),
    setGroup(g) {
      group = g; const chip = $("#ctx-agent", c); if (chip) chip.hidden = true;
      fitPh(phName);
    },
  };
}

// ---------------------------------------------------------------- sélecteurs
/** Réglages par défaut (Réglages › Modèle et effort) : le point de départ des nouvelles conversations. */
export const globalScope = { get: (k) => settings[k], set: (k, v) => setSetting(k, v), sub: "Point de départ des nouvelles conversations" };

export function modelSheet(draft, after, scope = globalScope) {
  const body = el(`<div class="models">
    <div class="auto-card" id="auto-card"></div>
    <div class="model-grid" role="radiogroup" aria-label="Famille de modèle"></div>
    <h3 class="mini-title" id="ver-t">Version précise</h3>
    <div class="ver-list" role="radiogroup" aria-labelledby="ver-t" id="ver-list"><p class="note">Chargement des versions…</p></div>
    <h3 class="mini-title" id="boost-t">Mode renforcé</h3>
    <div class="boost-list" role="radiogroup" aria-labelledby="boost-t" id="boost-list"><p class="note">Vérification des comptes…</p></div>
    <h3 class="mini-title" id="eff-t">Effort de réflexion</h3>
    <div class="eff" role="radiogroup" aria-labelledby="eff-t" id="eff"></div>
    <p class="note" id="eff-note"></p>
    <button type="button" class="btn primary block" data-close>Valider</button></div>`);
  const grid = $(".model-grid", body);
  const traits = { haiku: [3, 1], sonnet: [2, 2], opus: [1, 3] };
  const paintVersions = () => {
    const m = scope.get("model") || "auto", cat = state.catalog; const box = $("#ver-list", body); if (!box) return;
    if (!cat) { box.innerHTML = `<p class="note">Versions indisponibles pour l'instant.</p>`; return; }
    const group = (title, list) => list.length ? `<p class="ver-h">${title}</p>` + list.map((x) => {
      const on = m === x.id, price = x.in != null ? `${x.in} / ${x.out} $ par M jetons` : "";
      return `<button type="button" role="radio" aria-checked="${on}" class="ver ${MODEL_META[x.id].cls} ${on ? "on" : ""}" data-v="${esc(x.id)}">
        <span class="mdot ${MODEL_META[x.id].cls}" aria-hidden="true"></span>
        <span class="ver-main"><b>${esc(x.label)}</b><small class="mono">${esc(x.id)}</small><small>${[x.context ? "contexte " + x.context : "", price].filter(Boolean).join(" · ")}</small></span>
        <span class="ver-tags">${x.recent ? `<span class="tag ok">utilisé ici</span>` : ""}${cat.claude_default && (cat.claude_default === x.id || cat.claude_default === x.family) ? `<span class="tag">défaut Claude Code</span>` : ""}${x.ready === false ? `<span class="tag warn">Claude Code trop ancien</span>` : ""}</span></button>`;
    }).join("") : "";
    const ms = cat.models || [];
    box.innerHTML = group("Récentes", ms.filter((x) => x.status === "current")) + group("Précédentes", ms.filter((x) => x.status !== "current"))
      + `<p class="note">Haiku, Sonnet et Opus prennent toujours la dernière version. Les nouveaux modèles s'ajoutent ici tout seuls. Source : ${esc(cat.source || "catalogue")}.</p>`;
    $$(".ver", box).forEach((b) => b.onclick = () => { haptic(6); scope.set("model", b.dataset.v); paint(); });
  };
  syncModels().then((changed) => { if (changed) paint(); else if (!state.catalog) paintVersions(); });   // toujours relue sur le PC
  const paint = () => {
    const m = scope.get("model") || "auto";
    const dots = (n, k) => `<span class="dots" aria-label="${k} ${n} sur 3">${[1, 2, 3].map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</span>`;
    grid.innerHTML = ["haiku", "sonnet", "opus"].map((id) => `<button type="button" role="radio" aria-checked="${m === id}" class="mcard ${MODEL_META[id].cls} ${m === id ? "on" : ""}" data-m="${id}">
      <span class="mcard-geo" aria-hidden="true"></span><b>${esc(state.catalog?.latest?.[id]?.label || MODEL_META[id].name)}</b><small>${MODEL_META[id].note}</small>
      <span class="trait">Vitesse ${dots(traits[id][0], "vitesse")}</span><span class="trait">Puissance ${dots(traits[id][1], "puissance")}</span></button>`).join("");
    $$(".mcard", grid).forEach((b) => b.onclick = () => { haptic(6); scope.set("model", b.dataset.m); paint(); });
    paintVersions();
    const auto = $("#auto-card", body);
    auto.className = "auto-card" + (m === "auto" ? " on" : "");
    auto.innerHTML = `<button type="button" role="radio" aria-checked="${m === "auto"}" class="auto-btn">${icon("wand")}<span><b>Auto intelligent</b><small>Le routeur de ClaudyBot lit la demande et choisit modèle et effort. Il escalade si la tâche est difficile.</small></span><span class="switch ${m === "auto" ? "on" : ""}" aria-hidden="true"><i></i></span></button>
      <p class="route-preview mono" id="route" aria-live="polite">${draft ? "Analyse du brouillon…" : "Écrivez un message pour voir le choix du routeur."}</p>`;
    $(".auto-btn", auto).onclick = () => { haptic(6); scope.set("model", m === "auto" ? "sonnet" : "auto"); paint(); };
    const ed = $("#eff", body); const dis = familyOf(m) === "haiku";
    const effBtn = ([k, n], cls = "") => `<button type="button" role="radio" aria-checked="${(scope.get("effort") || "") === k}" class="${cls} ${(scope.get("effort") || "") === k ? "on" : ""}" data-e="${k}" ${dis ? "disabled" : ""}>${n}</button>`;
    ed.innerHTML = `${effBtn(["", "Auto"], "eff-auto")}<div class="seg">${EFFORTS.map((x) => effBtn(x)).join("")}</div>`;
    $$("button", ed).forEach((b) => b.onclick = () => { haptic(4); scope.set("effort", b.dataset.e); paint(); });
    $("#eff-note", body).textContent = dis ? "Haiku ne prend pas de réglage d'effort." : "Plus d'effort : réponses plus réfléchies, plus lentes et plus coûteuses.";
    if (draft) api.route(draft).then((r) => { const x = $("#route", body); if (x) x.textContent = `Pour ce brouillon : ${MODEL_META[r.model]?.name || r.model} · effort ${effortName(r.effort) || r.effort}${r.class ? " · classe " + r.class : ""}`; }).catch(() => {});
  };
  paint();
  paintBoosts(body, scope);
  sheet({ title: "Modèle", sub: scope.sub, body, onClose: after });
}

export function agentSheet(after) {
  const ags = [{ slug: "", name: "Claude", role: "", purpose: "Claude Code sans agent spécialisé.", model: "" }, ...state.agents];
  const cur = settings.agent || "";
  const item = (a) => `<button type="button" role="radio" aria-checked="${cur === a.slug}" class="pick ${cur === a.slug ? "on" : ""}" data-a="${esc(a.slug)}" data-s="${esc((a.name + " " + (a.purpose || "") + " " + (a.role || "")).toLowerCase())}">
    ${a.avatar ? agentAvatar(a.avatar, 40, { label: a.name }) : glyph(a.slug || "claude", 40)}<span class="pick-main"><b>${esc(a.name)}</b><small>${esc(a.purpose || a.role || "")}</small></span>${a.model ? `<span class="tag ${MODEL_META[a.model]?.cls || ""}">${esc(MODEL_META[a.model]?.name || a.model)}</span>` : ""}<span class="radio" aria-hidden="true"></span></button>`;
  const groups = {}; ags.slice(1).forEach((a) => (groups[a.role || "Agents"] ||= []).push(a));
  const body = el(`<div>${ags.length > 6 ? `<input class="input" type="search" id="ag-q" placeholder="Chercher un agent…" aria-label="Chercher un agent" autocomplete="off">` : ""}
    <div class="pick-list" role="radiogroup" aria-label="Agent">${item(ags[0])}
    ${Object.entries(groups).map(([g, xs]) => `<p class="pick-group">${esc(g)}</p>${xs.map(item).join("")}`).join("")}</div>
    <p class="note">L'agent choisi reprend la conversation avec ses instructions et ses skills, à partir du prochain message.</p></div>`);
  const sh = sheet({ title: "Agent", sub: `${ags.length - 1} agent${ags.length > 2 ? "s" : ""} · qui répond`, body, onClose: after });
  $$(".pick", body).forEach((b) => b.onclick = () => { haptic(6); setSetting("agent", b.dataset.a); toast(b.dataset.a ? `${b.querySelector("b").textContent} reprend la conversation.` : "Claude reprend la conversation."); sh.close(); });
  const q = $("#ag-q", body);
  if (q) q.oninput = () => { const v = q.value.trim().toLowerCase(); $$(".pick", body).forEach((b) => { b.hidden = !!v && !b.dataset.s.includes(v); }); $$(".pick-group", body).forEach((g) => { g.hidden = !!v; }); };
}

export function pcSheet(after) {
  const pcs = state.pcs.length ? state.pcs : [{ name: state.me?.pc, self: true }];
  const sel = cfg.pc || state.me?.pc;
  const body = el(`<div class="pick-list" role="radiogroup" aria-label="PC">${pcs.map((p) => { const st = state.pcStatus[p.name] || { online: true };
    return `<button type="button" role="radio" aria-checked="${p.name === sel}" class="pick ${p.name === sel ? "on" : ""}" data-pc="${esc(p.name)}" ${st.online ? "" : "disabled"}>
    <span class="pick-ic ${st.online ? "on" : "off"}">${icon("pc")}</span><span class="pick-main"><b>${esc(p.name)}</b><small>${p.self ? "Ce serveur" : "Relayé via le serveur"}${st.latency ? ` · ${st.latency} ms` : st.online ? "" : " · hors ligne"}</small></span><span class="radio" aria-hidden="true"></span></button>`; }).join("")}
    <a class="pick pick-cloud" href="#/cloud"><span class="pick-ic on">${icon("globe")}</span><span class="pick-main"><b>Cloud Claude</b><small>Chez Anthropic : tâches et conversations cloud</small></span>${icon("chev")}</a></div>`);
  const sh = sheet({ title: "Appareil", sub: "Où Claude s'exécute", body, onClose: after });
  $("a.pick-cloud", body).onclick = () => { haptic(6); sh.close(); };
  $$("button.pick", body).forEach((b) => b.onclick = () => { haptic(6); saveCfg({ pc: b.dataset.pc }); toast(`PC actif : ${b.dataset.pc}`); sh.close(); });
}

export async function projectSheet(cb) {
  const ps = await api.projects().catch(() => []);
  const body = el(`<ul class="pick-list">${ps.map((p) => `<li><button type="button" class="pick" data-id="${esc(p.id)}" ${p.read_only ? "disabled" : ""}>${glyph(p.id, 40)}
    <span class="pick-main"><b>${esc(p.name || p.id)}</b><small class="mono">${esc(p.cwd || "")}</small></span>${p.read_only ? `<span class="tag lock">${icon("lock")}Protégé</span>` : ""}</button></li>`).join("")}</ul>`);
  const form = el(`<form class="pj-new"><label class="sr-only" for="pj-name">Nom du nouveau projet ou chemin d'un dossier</label>
    <input class="input" id="pj-name" placeholder="${ps.length ? "Nouveau projet…" : "Nom de votre premier projet"}" maxlength="240" autocomplete="off">
    <button type="submit" class="btn primary">${icon("plus")}Créer</button></form>
    <p class="hint">Ou collez le chemin d'un dossier du PC, par exemple C:\\Jeux\\MonMod.</p>`);
  const wrap = el(`<div></div>`); wrap.append(...(ps.length ? [body] : []), form);
  const sh = sheet({ title: "Projet", sub: "Dossier de travail du nouveau tour", body: wrap });
  $$(".pick", body).forEach((b) => b.onclick = () => { const p = ps.find((x) => x.id === b.dataset.id); cb({ ...p, name: p.name || p.id }); sh.close(); });
  const f = $("form", wrap);
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = $("#pj-name", f).value.trim(); if (!v) return;
    try { const p = await projectNew(/^[a-z]:[\\/]|^\\\\/i.test(v) ? { path: v } : { name: v }); haptic(10); cb(p); sh.close(); toast(`Projet « ${p.name} » prêt.`); }
    catch (err) { toast(err.message, { kind: "err" }); }
  };
}

// ---- Modes renforcés : UltraCode (officiel, violet, selon le compte) et Profond (ClaudyBot, jade, partout)
async function paintBoosts(body, scope) {
  const box = $("#boost-list", body); if (!box) return;
  let M = null;
  try { M = await api.modes(); } catch { box.innerHTML = `<p class="note">Modes indisponibles sur ce serveur.</p>`; return; }
  const U = M.ultracode || {}, cur = scope.get("boost") || "";
  const uAcc = (U.accounts || []).filter((a) => a.ultracode);
  const uWhy = !U.available ? "Aucun compte n'y a accès (workflows désactivés ou forfait)." : !(U.usable || []).length ? (uAcc.map((a) => `${a.label} : ${a.quota}`).join(" ; ") || "Quota insuffisant.") : "";
  const opt = (id, cls, ic, name, desc, ok, why) => `<button type="button" role="radio" class="boost-opt ${cls} ${cur === id ? "on" : ""}" data-b="${id}" aria-checked="${cur === id}" ${ok ? "" : "disabled"}>
      <span class="boost-ic">${icon(ic)}</span><span class="boost-main"><b>${name}</b><small>${esc(ok ? desc : why)}</small></span><span class="switch ${cur === id ? "on" : ""}" aria-hidden="true"><i></i></span></button>`;
  const accTxt = uAcc.length ? `Comptes : ${uAcc.map((a) => a.label + (a.active ? " (actif)" : "")).join(", ")}.` : "";
  box.innerHTML = (U.available || cur === "ultracode" ? opt("ultracode", "b-ultra", "bolt", "UltraCode", `Workflows officiels de Claude Code : sous-agents en parallèle et vérification croisée. ${accTxt} Consomme beaucoup plus.`, (U.usable || []).length > 0, uWhy) : "")
    + opt("profond", "b-profond", "wand", "Profond · ClaudyBot", "Cinq rôles et leurs modèles : Éclaireur (Haiku), Architecte et Critique (Opus), Artisan et Vérificateur (Sonnet). Plan, exécution, vérification réelle, corrections. Pour tous les comptes.", true, "")
    + `<p class="note">Une question simple reçoit une réponse directe ; l'orchestration démarre pour les vraies tâches.</p>`;
  $$(".boost-opt", box).forEach((b) => (b.onclick = () => { haptic(8); scope.set("boost", cur === b.dataset.b ? "" : b.dataset.b); paintBoosts(body, scope); }));
}
