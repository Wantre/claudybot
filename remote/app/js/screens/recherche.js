// Recherche globale (2.19) : conversations, fichiers et documents des projets, mémoire, skills, journaux du PC actif.
import { api, cfg } from "../api.js";
import { state } from "../state.js";
import { $, $$, esc, skeleton, when, haptic } from "../ui.js";
import { icon } from "../icons.js";
import { item, openViewer } from "../media.js";

const KINDS = [["", "Tout"], ["conversations", "Conversations"], ["sens", "Par le sens"], ["fichiers", "Fichiers"], ["memoire", "Mémoire"], ["skills", "Skills"], ["journaux", "Journaux"]];
const ICONS = { conversations: "chat", sens: "spark", fichiers: "file", memoire: "brain", skills: "puzzle", journaux: "terminal" };
const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// surligne les mots trouvés sans tenir compte des accents, sur du texte échappé morceau par morceau
function mark(text, words) {
  const low = fold(text);
  if (low.length !== text.length || !words.length) return esc(text);
  const hit = new Array(text.length).fill(false);
  for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) hit.fill(true, i, i + w.length);
  let out = "", i = 0;
  while (i < text.length) { let j = i; while (j < text.length && hit[j] === hit[i]) j++; const part = esc(text.slice(i, j)); out += hit[i] ? `<mark>${part}</mark>` : part; i = j; }
  return out;
}

export async function render(root, { query, setBar }) {
  setBar({ title: "Recherche", eyebrow: cfg.pc || state.me?.pc || "", back: true, tabbar: false, fab: false });
  let q = query.get("q") || "", only = query.get("dans") || "", seq = 0, timer = 0;
  root.innerHTML = `<div class="scroll rs">
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Chercher partout</span>
      <input id="rs-q" type="search" placeholder="Un mot, une phrase, un nom de fichier…" autocomplete="off" enterkeyhint="search" value="${esc(q)}"></label></div>
    <div class="rs-kinds hscroll" role="tablist" aria-label="Où chercher">${KINDS.map(([k, n]) => `<button type="button" role="tab" class="chip" data-k="${k}" aria-selected="${k === only}">${n}</button>`).join("")}</div>
    <div id="rs-out" aria-live="polite"></div></div>`;
  const out = $("#rs-out", root), input = $("#rs-q", root);

  async function run() {
    const my = ++seq, text = input.value.trim();
    history.replaceState(null, "", "#/recherche?" + new URLSearchParams({ ...(text ? { q: text } : {}), ...(only ? { dans: only } : {}) }));
    if (text.length < 2) { out.innerHTML = `<p class="note">Écrivez au moins deux lettres. La recherche porte sur le PC actif : conversations, fichiers des projets (Word, Excel et PowerPoint compris), mémoire, skills et journaux.</p>`; return; }
    out.innerHTML = skeleton(4, "row");
    let d;
    try { d = await api.searchAll(text, only); } catch (e) { if (my === seq) out.innerHTML = `<div class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}</span></div>`; return; }
    if (my !== seq || !root.isConnected) return;
    const groups = d.groups.filter((g) => g.hits.length || g.error);
    if (!groups.length) { out.innerHTML = `<p class="note">Rien trouvé pour « ${esc(text)} »${only ? " dans ce domaine" : ""}. Essayez moins de mots.</p>`; return; }
    out.innerHTML = groups.map((g) => `<h2 class="group">${KINDS.find(([k]) => k === g.kind)[1]} <span class="count">${g.hits.length}${g.partial ? "+" : ""}</span></h2>
      ${g.error ? `<p class="note err">${esc(g.error)}</p>` : `<ul class="rs-list card">${g.hits.map((h, i) => `<li><button type="button" class="rs-hit" data-g="${g.kind}" data-i="${i}">
        <span class="rs-ic">${icon(ICONS[g.kind])}</span><span class="rs-main"><b>${mark(h.title, d.words)}</b>
        <small>${esc([h.sub, h.ts ? when(h.ts) : ""].filter(Boolean).join(" · "))}</small>${h.snippet ? `<span class="rs-snip">${mark(h.snippet, d.words)}</span>` : ""}</span></button></li>`).join("")}</ul>`}`).join("")
      + (d.groups.some((g) => g.partial) ? `<p class="note">Il y en a d'autres : précisez la recherche.</p>` : "");
    $$(".rs-hit", out).forEach((b) => (b.onclick = () => {
      const g = d.groups.find((x) => x.kind === b.dataset.g), h = g.hits[+b.dataset.i];
      haptic(4);
      if (g.kind === "fichiers") openViewer([item({ name: h.title, cwd: h.cwd, file: h.file })], 0);
      else location.hash = h.href;
    }));
  }

  input.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 350); };
  input.onkeydown = (e) => { if (e.key === "Enter") { clearTimeout(timer); input.blur(); run(); } };
  $$("[data-k]", root).forEach((b) => (b.onclick = () => { only = b.dataset.k; $$("[data-k]", root).forEach((x) => x.setAttribute("aria-selected", String(x === b))); run(); }));
  run();
  if (!q) setTimeout(() => input.focus({ preventScroll: true }), 200);
}
