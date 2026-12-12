// Médias et fichiers : vignettes, visionneuse plein écran (zoom, glisser), aperçu PDF / texte / code / markdown,
// téléchargement, partage. Les fichiers passent par /api/raw (session + confinement côté serveur).
import { rawURL } from "./api.js";
import { $, el, esc, toast, haptic } from "./ui.js";
import { icon } from "./icons.js";
import { md, highlight } from "./md.js";

const EXT = {
  image: ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"], pdf: ["pdf"], md: ["md", "markdown"], doc: ["docx", "docm", "xlsx", "xlsm", "pptx", "pptm"],
  code: ["js", "mjs", "ts", "tsx", "jsx", "py", "ps1", "sh", "bat", "java", "kt", "c", "h", "cpp", "cs", "go", "rs", "rb", "php", "css", "scss", "html", "xml", "json", "jsonl", "yaml", "yml", "toml", "ini", "sql", "lua", "gradle", "vue", "swift"],
  text: ["txt", "log", "csv", "tsv", "env.example", "cfg", "conf"], audio: ["mp3", "ogg", "wav", "m4a", "flac"], video: ["mp4", "webm", "mov"],
};
export const extOf = (n) => (String(n).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";
export function kindOf(name) { const e = extOf(name); for (const [k, l] of Object.entries(EXT)) if (l.includes(e)) return k; return "other"; }
export const KIND_ICON = { image: "image", pdf: "file", doc: "file", md: "file", code: "terminal", text: "file", audio: "mic", video: "play", other: "file" };
export const fmtSize = (b) => b == null ? "" : b < 1024 ? `${b} o` : b < 1048576 ? `${(b / 1024).toFixed(0)} Ko` : `${(b / 1048576).toFixed(1)} Mo`;
const TYPE_LABEL = { zip: "Archive ZIP", "7z": "Archive 7-Zip", rar: "Archive RAR", tar: "Archive TAR", gz: "Archive compressée", tgz: "Archive compressée", jar: "Archive Java",
  apk: "Application Android", aab: "Paquet Android", exe: "Programme Windows", msi: "Installateur Windows", dll: "Bibliothèque Windows", iso: "Image disque", dmg: "Image disque macOS",
  bin: "Fichier binaire", db: "Base de données", sqlite: "Base de données", docx: "Document Word", xlsx: "Classeur Excel", pptx: "Présentation PowerPoint", pdf: "Document PDF" };
export const typeLabel = (name) => TYPE_LABEL[extOf(name)] || (extOf(name) ? extOf(name).toUpperCase() : "Fichier");
/** Élément de visionneuse depuis un fichier de projet, un chemin absolu ou une pièce jointe. */
export function item({ name, project, cwd, file, path, upload, size, sid, url, dims }) {
  if (url) { const n0 = name || "image"; return { name: n0, kind: "image", size, q: null, url, dl: url, text: null, dims }; }
  const q = upload ? { upload } : path ? (sid ? { path, sid } : { path }) : { project, cwd, file };
  const n = name || String(file || path || "fichier").split(/[\\/]/).pop();
  return { name: n, kind: kindOf(n), size, q, url: rawURL(q), dl: rawURL({ ...q, dl: 1 }), text: project || cwd ? { project, cwd, file } : null };
}
export const thumbHTML = (it, cls = "") => it.kind === "image"
  ? `<button type="button" class="cb-thumb ${cls}" data-view aria-label="Voir ${esc(it.name)}"><img src="${esc(it.url)}" alt="${esc(it.name)}" loading="lazy" decoding="async"></button>`
  : `<button type="button" class="cb-thumb file ${cls}" data-view aria-label="Ouvrir ${esc(it.name)}">${icon(KIND_ICON[it.kind])}<span>${esc(it.name)}</span></button>`;

// ---------------------------------------------------------------- téléchargement / partage
export function download(it) {
  haptic(6);
  try { if (window.CBNative && CBNative.download) { CBNative.download(new URL(it.dl, location.href).href, it.name); return; } } catch { /* repli navigateur */ }
  const a = document.createElement("a"); a.href = it.dl; a.download = it.name; document.body.append(a); a.click(); a.remove();
  toast("Téléchargement lancé : " + it.name);
}
export async function share(it) {
  haptic(6);
  try { if (window.CBNative && CBNative.shareFile) { CBNative.shareFile(new URL(it.dl, location.href).href, it.name); return; } } catch { /* repli */ }
  try {
    const r = await fetch(it.url, { credentials: "same-origin" }); const b = await r.blob();
    const f = new File([b], it.name, { type: b.type || "application/octet-stream" });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: it.name }); return; }
  } catch (e) { if (e && e.name === "AbortError") return; }
  download(it);
}

// ---------------------------------------------------------------- visionneuse plein écran
/** Le fichier est-il là, et quelle taille ? Une requête d'un octet, sans le télécharger. */
async function probe(it) {
  try {
    const r = await fetch(it.url, { credentials: "same-origin", headers: { Range: "bytes=0-0" }, cache: "no-store" });
    if (r.status === 416) return { ok: true, size: 0 };   // fichier vide : aucun octet à demander, mais il est bien là
    if (!r.ok && r.status !== 206) return { ok: false, status: r.status };
    const m = /\/(\d+)$/.exec(r.headers.get("Content-Range") || "");
    return { ok: true, size: m ? +m[1] : (+r.headers.get("Content-Length") || it.size || null) };
  } catch { return { ok: false, status: 0 }; }
}
const ABSENT = ["Ce fichier n'est plus sur le PC.", "Le PC ne répond pas pour le moment."];
const absentNote = (s) => (s === 404 || s === 403 ? ABSENT[0] : ABSENT[1]);
/** Carte d'un fichier : nom, type, taille et téléchargement. Sert à tout ce qui n'a pas d'aperçu, et de repli quand un aperçu échoue. */
function fileCard(stage, it, { note = "", size = it.size } = {}) {
  stage.replaceChildren(el(`<div class="cb-v-other">${icon("file")}<b>${esc(it.name)}</b><small>${esc([typeLabel(it.name), fmtSize(size)].filter(Boolean).join(" · "))}</small>${note ? `<p class="cb-v-note">${esc(note)}</p>` : ""}
    ${ABSENT.includes(note) ? "" : `<button type="button" class="btn primary" data-d>${icon("download")}<span>Télécharger</span></button>`}</div>`));
  const dl = $("[data-d]", stage); if (dl) dl.onclick = () => download(it);   // fichier absent du PC : rien à télécharger
}

let pdfjs = null;
async function loadPdf() {
  if (pdfjs) return pdfjs;
  pdfjs = await import("../vendor/pdfjs/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  return pdfjs;
}

// 2.28 : bouton « Dessin » de l'aperçu. L'écran qui affiche les images dit quoi faire du résultat.
let drawHandler = null;
export const setDrawHandler = (fn) => { drawHandler = fn; };
/** Ouvre l'éditeur d'annotation sur une image ; rend un File annoté, ou null si on annule. */
export async function annotate(source, name, { sameType = false } = {}) {
  const blob = typeof source === "string" ? await (await fetch(source, { credentials: "same-origin", cache: "no-store" })).blob() : source;
  const type = sameType ? (/\.jpe?g$/i.test(name) ? "image/jpeg" : "image/png") : "";
  const { openEditor } = await import("./shot.js");
  const r = await openEditor(blob, { chooseZone: false, okLabel: "Enregistrer", title: "Dessiner sur l'image", type });
  if (!r) return null;
  const ext = r.name.endsWith(".jpg") ? "jpg" : "png";
  const out = sameType ? name : `${String(name || "image").replace(/\.\w+$/, "")}-annotee.${ext}`.replace("-annotee-annotee", "-annotee");
  return new File([r.blob], out, { type: r.blob.type || `image/${ext === "jpg" ? "jpeg" : "png"}` });
}

export function openViewer(items, index = 0, { draw } = {}) {
  if (!items.length) return;
  let i = Math.max(0, Math.min(items.length - 1, index)), cleanup = () => {};
  const v = el(`<div class="cb-viewer" role="dialog" aria-modal="true" aria-label="Visionneuse">
    <header class="cb-v-bar"><button type="button" class="icon-btn" data-x aria-label="Fermer">${icon("x")}</button>
      <div class="cb-v-title"><b></b><small></small></div>
      <button type="button" class="cb-v-draw" data-draw hidden>${icon("pencil")}<span>Dessin</span></button>
      <button type="button" class="icon-btn" data-share aria-label="Partager">${icon("share")}</button>
      <button type="button" class="icon-btn" data-dl aria-label="Télécharger">${icon("download")}</button></header>
    <div class="cb-v-stage"></div>
    <button type="button" class="cb-v-nav prev" aria-label="Précédent">${icon("back")}</button><button type="button" class="cb-v-nav next" aria-label="Suivant">${icon("chev")}</button>
  </div>`);
  const stage = $(".cb-v-stage", v);
  const close = () => { cleanup(); v.classList.add("out"); removeEventListener("keydown", key); removeEventListener("hashchange", close); setTimeout(() => v.remove(), 180); };
  const key = (e) => { if (e.key === "Escape") close(); if (e.key === "ArrowRight") go(i + 1); if (e.key === "ArrowLeft") go(i - 1); };
  const go = (n) => { if (n < 0 || n >= items.length || n === i) return; i = n; haptic(4); show(); };
  $("[data-x]", v).onclick = close; $("[data-dl]", v).onclick = () => download(items[i]); $("[data-share]", v).onclick = () => share(items[i]);
  $(".prev", v).onclick = () => go(i - 1); $(".next", v).onclick = () => go(i + 1);
  $("[data-draw]", v).onclick = () => { const it = items[i]; close(); Promise.resolve((draw || drawHandler)(it)).catch((e) => toast(e.message || "Dessin impossible.", { kind: "err" })); };
  addEventListener("keydown", key); addEventListener("hashchange", close);
  async function show() {
    cleanup(); cleanup = () => {};
    const it = items[i];
    $(".cb-v-title b", v).textContent = it.name; $(".cb-v-title small", v).textContent = [items.length > 1 ? `${i + 1} / ${items.length}` : "", fmtSize(it.size)].filter(Boolean).join(" · ");
    $(".prev", v).hidden = i === 0; $(".next", v).hidden = i === items.length - 1;
    v.dataset.kind = it.kind; stage.replaceChildren();
    $("[data-draw]", v).hidden = !(it.kind === "image" && extOf(it.name) !== "svg" && (draw || drawHandler));
    if (it.kind === "image") cleanup = imageView(stage, it, { next: () => go(i + 1), prev: () => go(i - 1), close });
    else if (it.kind === "pdf") cleanup = await pdfView(stage, it);
    else if (it.kind === "doc") await officeView(stage, it, close);
    else if (it.kind === "md" || it.kind === "code" || it.kind === "text") await textView(stage, it);
    else if (it.kind === "audio" || it.kind === "video") {
      const m = el(`<div class="cb-v-media">${it.kind === "audio" ? `<audio controls preload="metadata"></audio>` : `<video controls playsinline preload="metadata"></video>`}</div>`);
      const media = $(it.kind === "audio" ? "audio" : "video", m);
      media.onerror = async () => { const p = await probe(it); fileCard(stage, it, { size: p.size, note: p.ok ? "Ce format ne se lit pas dans l'application : téléchargez-le pour l'ouvrir ailleurs." : absentNote(p.status) }); };
      media.src = it.url; stage.append(m);
    }
    else await otherView(stage, it);
  }
  document.body.append(v); requestAnimationFrame(() => v.classList.add("in")); show();
  return close;
}

function imageView(stage, it, { next, prev, close }) {
  const wrap = el(`<div class="cb-v-img"><img alt="${esc(it.name)}" draggable="false"></div>`); const img = $("img", wrap);
  img.src = it.url; stage.append(wrap);
  let s = 1, x = 0, y = 0; const pts = new Map(); let start = null, lastTap = 0;
  const apply = () => { img.style.transform = `translate(${x}px, ${y}px) scale(${s})`; wrap.classList.toggle("zoomed", s > 1.01); };
  const clamp = () => { if (s <= 1) { s = 1; x = 0; y = 0; } s = Math.min(s, 6); };
  const zoomAt = (ns, cx, cy) => { const r = wrap.getBoundingClientRect(); const ox = cx - r.left - r.width / 2, oy = cy - r.top - r.height / 2;
    x = ox - (ox - x) * (ns / s); y = oy - (oy - y) * (ns / s); s = ns; clamp(); apply(); };
  const down = (e) => { wrap.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { start = { x: e.clientX, y: e.clientY, tx: x, ty: y, t: Date.now() };
      if (Date.now() - lastTap < 280) { zoomAt(s > 1 ? 1 : 2.5, e.clientX, e.clientY); lastTap = 0; start = null; } else lastTap = Date.now(); }
    if (pts.size === 2) { const [a, b] = [...pts.values()]; start = { d: Math.hypot(a.x - b.x, a.y - b.y), s, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 }; } };
  const move = (e) => { if (!pts.has(e.pointerId) || !start) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && start.d) { const [a, b] = [...pts.values()]; zoomAt(Math.max(1, start.s * Math.hypot(a.x - b.x, a.y - b.y) / start.d), start.cx, start.cy); return; }
    if (pts.size === 1 && start.tx !== undefined) {
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (s > 1) { x = start.tx + dx; y = start.ty + dy; apply(); }
      else { img.style.transform = `translate(${dx}px, ${Math.max(0, dy) * .6}px)`; img.style.opacity = String(1 - Math.min(.6, Math.max(0, dy) / 500)); } } };
  const up = (e) => { if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId);
    if (start && start.tx !== undefined && s <= 1 && pts.size === 0) {
      const dx = e.clientX - start.x, dy = e.clientY - start.y; img.style.opacity = "";
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) { dx < 0 ? next() : prev(); return; }
      if (dy > 110) { close(); return; }
      apply(); }
    if (pts.size === 0) start = null; };
  const wheel = (e) => { e.preventDefault(); zoomAt(Math.max(1, s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)), e.clientX, e.clientY); };
  wrap.addEventListener("pointerdown", down); wrap.addEventListener("pointermove", move); wrap.addEventListener("pointerup", up); wrap.addEventListener("pointercancel", up);
  wrap.addEventListener("wheel", wheel, { passive: false });
  img.onerror = async () => { const p = await probe(it); fileCard(stage, it, { size: p.size, note: p.ok ? "Cette image ne s'affiche pas dans l'application : téléchargez-la pour l'ouvrir ailleurs." : absentNote(p.status) }); };
  return () => {};
}

async function pdfView(stage, it) {
  const box = el(`<div class="cb-v-pdf"><div class="cb-v-pages" tabindex="0"></div><div class="cb-v-zoom"><button type="button" class="icon-btn" data-z="-1" aria-label="Dézoomer">−</button><span>100 %</span><button type="button" class="icon-btn" data-z="1" aria-label="Zoomer">+</button></div></div>`);
  stage.append(box); const pages = $(".cb-v-pages", box); pages.innerHTML = `<p class="cb-v-load">Ouverture du PDF…</p>`;
  let doc = null, zoom = 1, alive = true, io = null;
  try {
    const lib = await loadPdf();
    doc = await lib.getDocument({ url: it.url, withCredentials: true, isEvalSupported: false }).promise;
  } catch (e) {
    const p = await probe(it); fileCard(stage, it, { size: p.size, note: p.ok ? "Téléchargez-le pour l'ouvrir dans un lecteur PDF." : absentNote(p.status) }); return () => {};
  }
  const render = () => {
    pages.replaceChildren(); io && io.disconnect();
    io = new IntersectionObserver((es) => es.forEach(async (en) => {
      if (!en.isIntersecting || en.target.dataset.done) return; en.target.dataset.done = "1";
      const pg = await doc.getPage(+en.target.dataset.p); if (!alive) return;
      const w = Math.min(pages.clientWidth - 16, 1100) * zoom; const vp0 = pg.getViewport({ scale: 1 }); const sc = w / vp0.width; const vp = pg.getViewport({ scale: sc * (devicePixelRatio || 1) });
      const c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height; c.style.width = (vp.width / (devicePixelRatio || 1)) + "px";
      en.target.replaceChildren(c); await pg.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    }), { root: pages, rootMargin: "600px" });
    for (let n = 1; n <= doc.numPages; n++) { const d = el(`<div class="cb-v-page" data-p="${n}"><span>Page ${n}</span></div>`); pages.append(d); io.observe(d); }
    $(".cb-v-zoom span", box).textContent = Math.round(zoom * 100) + " %";
  };
  box.querySelectorAll("[data-z]").forEach((b) => (b.onclick = () => { zoom = Math.max(.5, Math.min(3, zoom + (+b.dataset.z) * .25)); render(); }));
  render();
  return () => { alive = false; io && io.disconnect(); doc && doc.destroy(); };
}

async function textView(stage, it) {
  const box = el(`<div class="cb-v-text"><p class="cb-v-load">Chargement…</p></div>`); stage.append(box);
  try {
    let t;
    if (it.text) { const { api } = await import("./api.js"); const r = await api.fileText(it.text); t = r.text ?? ""; if (r.truncated) t += "\n\n… (tronqué)"; }
    else { const r = await fetch(it.url, { credentials: "same-origin" }); if (!r.ok) throw Object.assign(new Error("introuvable"), { status: r.status }); t = (await r.text()).slice(0, 400000); }
    box.innerHTML = it.kind === "md" ? `<article class="md">${md(t)}</article>` : `<pre class="cb-v-code"><code>${highlight(t, extOf(it.name))}</code></pre>`;
  } catch (e) { const p = await probe(it); fileCard(stage, it, { size: p.size, note: p.ok ? "Téléchargez-le pour l'ouvrir dans un éditeur." : absentNote(p.status ?? e.status) }); }
}

/** Type inconnu (archive, programme, fichier sans extension…) : un fichier de texte s'affiche comme tel, le reste devient une carte à télécharger. */
async function otherView(stage, it) {
  const box = el(`<div class="cb-v-text"><p class="cb-v-load">Ouverture…</p></div>`); stage.append(box);
  const p = await probe(it);
  if (!p.ok) return fileCard(stage, it, { note: absentNote(p.status) });
  if (p.size > 0 && p.size <= 400000) {
    try {
      const r = await fetch(it.url, { credentials: "same-origin" }); const buf = new Uint8Array(await r.arrayBuffer());
      if (r.ok && !buf.includes(0)) {
        const t = new TextDecoder("utf-8", { fatal: true }).decode(buf);
        box.innerHTML = `<pre class="cb-v-code"><code>${highlight(t, extOf(it.name))}</code></pre>`; return;
      }
    } catch { /* pas du texte : carte */ }
  }
  fileCard(stage, it, { size: p.size });
}

// ---------------------------------------------------------------- Word, Excel, PowerPoint : lire, marquer des passages, demander à Claude
const runsHTML = (runs) => runs.map(([t, s]) => { let h = esc(t); if (s.includes("b")) h = `<b>${h}</b>`; if (s.includes("i")) h = `<i>${h}</i>`; return h; }).join("");
const colName = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : "") + String.fromCharCode(65 + (i % 26));

function docHTML(d) {
  const mark = (inner, tag, cls, where) => `<${tag} class="of-sel ${cls}" tabindex="0" role="button" aria-pressed="false" data-where="${esc(where)}">${inner}</${tag}>`;
  if (d.kind === "docx") {
    let n = 0;
    return d.blocks.map((b) => {
      if (b.t === "table") return `<div class="tbl"><table>${b.rows.map((r, i) => mark(r.map((c) => `<td>${esc(c)}</td>`).join(""), "tr", "", `tableau, ligne ${i + 1}`)).join("")}</table></div>`;
      n++;
      const tag = b.t === "h" ? `h${b.level}` : "p";
      return mark(runsHTML(b.runs), tag, b.t === "li" ? "li" : "", `paragraphe ${n}`);
    }).join("") || `<p class="of-none">Document vide.</p>`;
  }
  if (d.kind === "xlsx") {
    const one = (s, k) => {
      const width = Math.max(1, ...s.rows.map((r) => r.cells.length));
      return `<section class="of-sheet" data-sheet="${k}" ${k ? "hidden" : ""}><div class="tbl"><table><thead><tr><th></th>${Array.from({ length: width }, (_, i) => `<th>${colName(i)}</th>`).join("")}</tr></thead>
        <tbody>${s.rows.map((r) => mark(`<th scope="row">${r.n}</th>${Array.from({ length: width }, (_, i) => `<td>${esc(r.cells[i] || "")}</td>`).join("")}`, "tr", "", `feuille « ${s.name} », ligne ${r.n}`)).join("")}</tbody></table></div>
        ${s.rows.length ? "" : `<p class="of-none">Feuille vide.</p>`}${s.truncated ? `<p class="of-none">Aperçu limité aux premières lignes et colonnes.</p>` : ""}</section>`;
    };
    return `${d.sheets.length > 1 ? `<div class="of-tabs hscroll" role="tablist">${d.sheets.map((s, k) => `<button type="button" role="tab" class="chip" aria-selected="${!k}" data-tab="${k}">${esc(s.name)}</button>`).join("")}</div>` : ""}${d.sheets.map(one).join("")}`;
  }
  return d.slides.map((s, i) => mark(`<small>Diapositive ${i + 1}</small>${s.title ? `<h3>${esc(s.title)}</h3>` : ""}${s.body.map((t) => `<p>${esc(t)}</p>`).join("")}${s.notes ? `<p class="of-notes">Notes : ${esc(s.notes)}</p>` : ""}`, "section", "of-slide", `diapositive ${i + 1}`)).join("") || `<p class="of-none">Présentation vide.</p>`;
}

async function officeView(stage, it, close) {
  const box = el(`<div class="cb-v-office"><div class="of-page"><p class="cb-v-load">Ouverture du document…</p></div></div>`); stage.append(box);
  const page = $(".of-page", box);
  let d;
  try { const { api } = await import("./api.js"); d = await api.office(it.q); }
  catch (e) { const p = await probe(it); fileCard(stage, it, { size: p.size, note: p.ok ? "Téléchargez-le pour l'ouvrir dans Word, Excel ou PowerPoint." : absentNote(p.status ?? e.status) }); return; }
  page.innerHTML = docHTML(d) + (d.truncated && d.kind !== "xlsx" ? `<p class="of-none">Aperçu limité au début du document.</p>` : "");
  const bar = el(`<div class="of-bar"><span aria-live="polite">Touchez un passage pour le citer.</span><button type="button" class="btn primary small">${icon("chat")}<span>Demander à Claude</span></button></div>`);
  box.append(bar);
  const picked = () => [...page.querySelectorAll(".of-sel[aria-pressed=true]")];
  const toggle = (x) => {
    if (x.getAttribute("aria-pressed") !== "true" && picked().length >= 10) return toast("Dix passages au plus.");
    x.setAttribute("aria-pressed", String(x.getAttribute("aria-pressed") !== "true")); haptic(4);
    const n = picked().length;
    $("span", bar).textContent = n ? `${n} passage${n > 1 ? "s" : ""} choisi${n > 1 ? "s" : ""}` : "Touchez un passage pour le citer.";
  };
  page.onclick = (e) => {
    const t = e.target.closest("[data-tab]");
    if (t) { page.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b === t))); page.querySelectorAll("[data-sheet]").forEach((s) => (s.hidden = s.dataset.sheet !== t.dataset.tab)); return; }
    const s = e.target.closest(".of-sel"); if (s) toggle(s);
  };
  page.onkeydown = (e) => { const s = e.target.closest(".of-sel"); if (s && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(s); } };
  $("button", bar).onclick = () => {
    const quotes = picked().map((x) => `> ${x.dataset.where} : ${(x.tagName === "TR" ? [...x.cells].map((c) => c.innerText.trim()).join(" | ") : x.innerText).replace(/\s+/g, " ").trim().slice(0, 500)}`);
    const text = `Dans le fichier « ${d.ref} » :\n${quotes.join("\n")}${quotes.length ? "\n" : ""}\n`;
    const q = new URLSearchParams({ text });
    if (d.cwd) { q.set("cwd", d.cwd); q.set("project", d.cwd.split(/[\\/]/).filter(Boolean).pop()); }
    close(); location.hash = "#/chat/new?" + q.toString();
  };
}

/** Branche les vignettes [data-view] d'un conteneur sur la visionneuse (toutes les vignettes du conteneur = une galerie). */
export function bindThumbs(root, items) {
  root.querySelectorAll("[data-view]").forEach((b, n) => (b.onclick = (e) => { e.preventDefault(); openViewer(items, n); }));
}
