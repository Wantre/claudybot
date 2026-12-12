// Langues de l'interface. Le français est la langue source ; les autres sont des tables « français → traduction »
// appliquées à l'écran (textes, bulles d'aide, champs). Ce que vous et Claude écrivez n'est jamais traduit.
export const LANGS = { fr: "Français", en: "English", es: "Español" };
const KEY = "cbr.lang";
export const chosen = () => localStorage.getItem(KEY) || "";
export function current() {
  const c = chosen();
  if (LANGS[c]) return c;
  const n = (navigator.language || "fr").slice(0, 2).toLowerCase();
  return LANGS[n] ? n : "en";
}
export function setLang(code) {
  if (code) localStorage.setItem(KEY, code); else localStorage.removeItem(KEY);
  location.reload();
}
/** Pour les dates et les nombres. */
export const locale = () => ({ fr: "fr-FR", en: "en-GB", es: "es-ES" })[current()];

// contenus écrits par une personne ou par Claude
const MINE = ".bubble, .md:not(.ui), pre, code, .tool-arg, .grp-now, .q-card i, .ag-name, .ag-l2 > span:not(.ag-state), .convo-title, .convo-last, .task-t, .rt-d, .ag-none, .ag-name, .ag-hero-name, .ag-sec-h, .agd-name, .agd-purpose, .agd-cwd, .pc-name, .mono, .linkish, [data-nt]";
const OURS = "figure.code > figcaption button, .route-preview, .tbl-acts";   // boutons de l'interface posés dans une réponse
const ATTRS = ["placeholder", "aria-label", "title", "alt", "data-ok"];
let table = null, patterns = [];
const memo = new Map();

const flat = (s) => s.replace(/\s+/g, " ").trim();
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const plain = (v, depth) => {
  const s = v.trim();
  return !s || /^[\d"«“#~(+\-–—·:]/.test(s) || (s.split(" ").length <= 4 && s[0] !== s[0].toLowerCase()) || s in table || (depth < 2 && lookup(s, depth + 1) != null);
};

function lookup(key, depth = 0) {
  if (key in table) return table[key];
  if (memo.has(key)) return memo.get(key);
  let out = null;
  for (const p of patterns) {
    const m = key.length >= p.min && p.rx.exec(key);
    if (!m || (p.loose && !m.slice(1).every((v) => plain(v, depth)))) continue;
    if (!p.dot && m.slice(1).some((v) => v.includes(" · "))) continue;   // un vide n'avale pas « un · deux » : on coupe d'abord
    let i = 0;
    out = p.to.replace(/\{(\d?)\}/g, (_, n) => { const v = m[n ? +n : ++i] ?? ""; return depth < 2 ? lookup(v, depth + 1) ?? v : table[v] ?? v; });
    break;
  }
  if (out == null && depth < 2) out = pieces(key, depth);
  if (memo.size > 4000) memo.clear();
  memo.set(key, out);
  return out;
}

/** Texte composé : « Bonne nuit, », « Phrase. Autre phrase. », « Un · deux » se traduisent morceau par morceau. */
function pieces(key, depth) {
  for (const cut of [/(?<=[.!?…])\s+(?=\p{Lu}|\d)/u, /(?<= ·)\s+|\s+(?=· )/u]) {
    const parts = key.split(cut);
    if (parts.length < 2) continue;
    const done = parts.map((x) => lookup(x, depth + 1));
    if (done.some((x) => x != null)) return parts.map((x, i) => done[i] ?? x).join(" ");
  }
  // les coupes d'abord, la ponctuation finale ensuite : sinon la dernière phrase perdrait son point avant d'être reconnue
  const end = /^(.*?[^\s,:.!?…])(\s?[,:.!?…]+)$/.exec(key);
  if (end) { const head = lookup(end[1], depth + 1); if (head != null) return head + end[2].trim(); }
  return null;
}

/** Traduction d'un texte de l'interface ; le texte lui-même si elle n'existe pas. */
export function t(s) {
  if (!table || !s) return s;
  const key = flat(String(s));
  if (!key) return s;
  const out = lookup(key);
  if (out == null || out === key) return s;
  return String(s).match(/^\s*/)[0] + out + String(s).match(/\s*$/)[0];
}

function text(node) {
  const p = node.parentElement;
  // l'en-tête d'un bloc de code (Copier, Aperçu) appartient à l'interface, même au milieu d'une réponse
  if (!p || (p.closest(MINE) && !p.closest(OURS)) || p.closest("script, style, textarea, [contenteditable]")) return;
  const out = t(node.nodeValue);
  if (out !== node.nodeValue) node.nodeValue = out;
}
function attrs(el) {
  if (el.closest(".bubble, .md:not(.ui)") && !el.closest("figure.code > figcaption")) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (!v) continue;
    const out = t(v);
    if (out !== v) el.setAttribute(a, out);
  }
}
function walk(root) {
  if (root.nodeType === 3) return text(root);
  if (root.nodeType !== 1) return;
  attrs(root);
  const it = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = it.nextNode(); n; n = it.nextNode()) n.nodeType === 3 ? text(n) : attrs(n);
}

export function install(dict) {
  table = dict;
  patterns = Object.entries(dict).filter(([k]) => k.includes("{}")).map(([k, to]) => ({
    rx: new RegExp("^" + k.split("{}").map(escapeRx).join("(.*?)") + "$"), to, dot: k.includes("·"), min: k.replace(/\{\}/g, "").length,
    loose: k.replace(/\{\}/g, "").replace(/[^A-Za-zÀ-ÿ]/g, "").length < 12,
  })).filter((p) => p.min >= 2).sort((a, b) => b.min - a.min);
  memo.clear();
}

export async function init() {
  const code = current();
  document.documentElement.lang = code;
  if (code === "fr") return;
  try { install((await import(`./lang/${code}.js`)).default); } catch { return; }   // table absente : on reste en français
  for (const name of ["confirm", "prompt", "alert"]) {
    const real = window[name].bind(window);
    window[name] = (msg, ...rest) => real(t(msg), ...rest);
  }
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "childList") m.addedNodes.forEach(walk);
      else if (m.type === "characterData") text(m.target);
      else attrs(m.target);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  walk(document.body);
}
