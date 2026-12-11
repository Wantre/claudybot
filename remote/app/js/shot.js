// Éditeur de captures (2.26), d'après les outils de ShareX : on choisit la zone, on annote, on valide.
// Les annotations restent des objets (déplaçables, annulables) jusqu'à la validation ; l'image rendue est aplatie
// (ce qui est flouté ou gommé n'est plus dans le fichier) et part avec une légende écrite pour Claude.
import { el, $, $$, haptic } from "./ui.js";
import { t } from "./i18n.js";

export const TOOLS = [
  ["select", "V", "Sélection"], ["rect", "R", "Rectangle"], ["ellipse", "E", "Ellipse"], ["line", "L", "Ligne"], ["arrow", "A", "Flèche"],
  ["pen", "F", "Crayon"], ["text", "T", "Texte"], ["balloon", "O", "Bulle"], ["step", "N", "Numéro d'étape"], ["highlight", "H", "Surligneur"],
  ["blur", "B", "Flou"], ["pixelate", "P", "Pixeliser"], ["spotlight", "S", "Projecteur"], ["eraser", "W", "Gomme intelligente"], ["crop", "C", "Recadrer"],
];
const SVG = {
  select: '<path d="M6 3l12 9-6 1-3 6z"/>', rect: '<rect x="4" y="6" width="16" height="12" rx="1.5"/>', ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
  line: '<path d="M5 19L19 5"/>', arrow: '<path d="M5 19L18 6M10 5h9v9"/>', pen: '<path d="M4 20c3-1 3-5 6-6s3 2 6 0 2-7 4-9"/>', text: '<path d="M5 6h14M12 6v13"/>',
  balloon: '<path d="M4 5h16v11h-9l-5 4v-4H4z"/>', step: '<circle cx="12" cy="12" r="8.5"/><path d="M10.5 9.5L12.5 8v8"/>', highlight: '<path d="M5 18h14M8 14l8-8 3 3-8 8H8z"/>',
  blur: '<path d="M12 4c4 5 6 8 6 10a6 6 0 0 1-12 0c0-2 2-5 6-10z"/>', pixelate: '<path d="M4 4h5v5H4zM15 4h5v5h-5zM9.5 9.5h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5z"/>',
  spotlight: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M6 6l1.5 1.5M16.5 16.5L18 18M18 6l-1.5 1.5M7.5 16.5L6 18"/>',
  eraser: '<path d="M8 18l-4-4 9-9 6 6-7 7zM8 18h12"/>', crop: '<path d="M7 2v15h15M2 7h15v15"/>',
  undo: '<path d="M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6"/>', redo: '<path d="M15 7l5 5-5 5M20 12H10a6 6 0 0 0-6 6"/>', trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
};
const svg = (k) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG[k]}</svg>`;
export const COLORS = [["#e5372b", "rouge"], ["#f28c1b", "orange"], ["#f5c518", "jaune"], ["#2f9e55", "vert"], ["#2b7de5", "bleu"], ["#8b4fd8", "violet"], ["#141414", "noir"], ["#ffffff", "blanc"]];
const SIZES = [3, 5, 9];
const BOXY = new Set(["rect", "ellipse", "highlight", "blur", "pixelate", "spotlight", "eraser", "crop"]);

export const norm = (s) => ({ x: Math.min(s.x, s.x + s.w), y: Math.min(s.y, s.y + s.h), w: Math.abs(s.w), h: Math.abs(s.h) });

/** Rectangle englobant d'une annotation, en pixels de l'image. */
export function bounds(s, k = 1) {
  if (s.k === "pen") {
    const xs = s.pts.map((p) => p[0]), ys = s.pts.map((p) => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  if (s.k === "step") return { x: s.x - 17 * k, y: s.y - 17 * k, w: 34 * k, h: 34 * k };
  if (s.k === "text") {
    const size = (14 + s.size * 2.4) * k, lines = String(s.text || "").split("\n");
    return { x: s.x, y: s.y, w: Math.max(...lines.map((l) => l.length)) * size * 0.56 + size * 0.5, h: lines.length * size * 1.3 };
  }
  return norm(s);
}

/** Où se trouve un point dans la vue, en mots. */
export function where(cx, cy, view) {
  const col = Math.min(2, Math.max(0, Math.floor(((cx - view.x) / view.w) * 3)));
  const row = Math.min(2, Math.max(0, Math.floor(((cy - view.y) / view.h) * 3)));
  return [["en haut à gauche", "en haut", "en haut à droite"], ["à gauche", "au centre", "à droite"], ["en bas à gauche", "en bas", "en bas à droite"]][row][col];
}

const NAMES = { rect: "Rectangle", ellipse: "Ellipse", line: "Ligne", arrow: "Flèche", pen: "Dessin à main levée", text: "Texte", balloon: "Bulle", step: "Étape",
  highlight: "Zone surlignée", blur: "Zone floutée", pixelate: "Zone pixelisée", spotlight: "Zone mise en lumière", eraser: "Zone effacée" };

/** Légende écrite des annotations, pour que Claude sache ce qui est montré. */
export function legend(shapes, view) {
  let step = 0;
  return shapes.map((s) => {
    if (s.k === "step") step++;
    const b = bounds(s);
    const tip = s.k === "arrow" ? [s.x + s.w, s.y + s.h] : s.k === "balloon" ? [s.x, s.y] : [b.x + b.w / 2, b.y + b.h / 2];
    const color = (COLORS.find((c) => c[0] === s.color) || [])[1];
    let out = t(NAMES[s.k] || s.k);
    if (s.k === "step") out += ` ${step}`;
    if (color && !["blur", "pixelate", "spotlight", "eraser", "highlight"].includes(s.k)) out += ` (${t(color)})`;
    if (s.text) out += ` « ${s.text.replace(/\s+/g, " ").trim()} »`;
    return `${out}, ${s.k === "arrow" ? t("pointe") + " " : ""}${t(where(tip[0], tip[1], view))}`;
  });
}

/** Dessine l'image et ses annotations. `view` : la partie gardée ; le canevas a sa taille. */
export function paint(ctx, base, shapes, view, k) {
  ctx.setTransform(1, 0, 0, 1, -view.x, -view.y);
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(base, 0, 0);
  const lights = shapes.filter((s) => s.k === "spotlight").map(norm);
  if (lights.length) {
    ctx.beginPath();
    ctx.rect(view.x, view.y, view.w, view.h);
    for (const r of lights) ctx.rect(r.x + r.w, r.y, -r.w, r.h);   // sens inverse : un trou
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.fill("nonzero");
  }
  let step = 0;
  for (const s of shapes) {
    const lw = s.size * k;
    ctx.lineWidth = lw; ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineCap = "round"; ctx.lineJoin = "round";
    const r = BOXY.has(s.k) ? norm(s) : null;
    if (s.k === "rect") ctx.strokeRect(r.x, r.y, r.w, r.h);
    else if (s.k === "ellipse") { ctx.beginPath(); ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2); ctx.stroke(); }
    else if (s.k === "line" || s.k === "arrow") {
      const x2 = s.x + s.w, y2 = s.y + s.h, a = Math.atan2(s.h, s.w), head = lw * 3.6;
      ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.k === "arrow" ? x2 - Math.cos(a) * head * 0.7 : x2, s.k === "arrow" ? y2 - Math.sin(a) * head * 0.7 : y2); ctx.stroke();
      if (s.k === "arrow") { ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2 - head * Math.cos(a - 0.45), y2 - head * Math.sin(a - 0.45)); ctx.lineTo(x2 - head * Math.cos(a + 0.45), y2 - head * Math.sin(a + 0.45)); ctx.closePath(); ctx.fill(); }
    } else if (s.k === "pen") { ctx.beginPath(); s.pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] + 0.1, s.pts[0][1]); ctx.stroke(); }
    else if (s.k === "highlight") { ctx.save(); ctx.globalCompositeOperation = "multiply"; ctx.fillStyle = "rgba(255,226,60,.62)"; ctx.fillRect(r.x, r.y, r.w, r.h); ctx.restore(); }
    else if (s.k === "eraser") { ctx.fillStyle = s.fill || "#ffffff"; ctx.fillRect(r.x, r.y, r.w, r.h); }
    else if ((s.k === "blur" || s.k === "pixelate") && r.w > 1 && r.h > 1) {
      const block = (s.k === "blur" ? 14 : 16) * k, small = document.createElement("canvas");
      small.width = Math.max(1, Math.round(r.w / block)); small.height = Math.max(1, Math.round(r.h / block));
      const sc = small.getContext("2d");
      sc.imageSmoothingQuality = "high";
      sc.drawImage(base, r.x, r.y, r.w, r.h, 0, 0, small.width, small.height);   // depuis l'original : rien ne transparaît
      ctx.save(); ctx.imageSmoothingEnabled = s.k === "blur"; ctx.imageSmoothingQuality = "high"; ctx.drawImage(small, 0, 0, small.width, small.height, r.x, r.y, r.w, r.h); ctx.restore();
    } else if (s.k === "step") {
      step++;
      ctx.beginPath(); ctx.arc(s.x, s.y, 16 * k, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 2 * k; ctx.strokeStyle = "#fff"; ctx.stroke();
      ctx.fillStyle = s.color === "#ffffff" || s.color === "#f5c518" ? "#141414" : "#fff";
      ctx.font = `700 ${18 * k}px system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(String(step), s.x, s.y + k);
      ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
    } else if (s.k === "text" || s.k === "balloon") {
      const size = (14 + s.size * 2.4) * k, lines = String(s.text || "").split("\n");
      ctx.font = `600 ${size}px system-ui, sans-serif`; ctx.textBaseline = "top";
      const width = Math.max(size, ...lines.map((l) => ctx.measureText(l).width)), pad = size * 0.45;
      if (s.k === "balloon") {
        const bx = s.x + s.w - width / 2 - pad, by = s.y + s.h - (lines.length * size * 1.3) / 2 - pad, bw = width + pad * 2, bh = lines.length * size * 1.3 + pad * 2;
        ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(bx + bw / 2 - size * 0.5, by + bh / 2); ctx.lineTo(bx + bw / 2 + size * 0.5, by + bh / 2); ctx.closePath();
        ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = Math.max(2, lw * 0.6); ctx.stroke();
        ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, size * 0.5); ctx.fill(); ctx.stroke();
        ctx.fillStyle = "#141414"; lines.forEach((l, i) => ctx.fillText(l, bx + pad, by + pad + i * size * 1.3 + size * 0.1));
      } else {
        ctx.lineWidth = size * 0.18; ctx.strokeStyle = s.color === "#ffffff" ? "#141414" : "#fff";
        lines.forEach((l, i) => { ctx.strokeText(l, s.x, s.y + i * size * 1.3); ctx.fillText(l, s.x, s.y + i * size * 1.3); });
      }
      ctx.textBaseline = "alphabetic";
    }
  }
}

const load = (src) => new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error("image illisible")); i.src = src; });

let open = null;
/** Ouvre l'éditeur sur une image (data:, blob: ou Blob). Rend { blob, legend } ou null si on annule. */
export async function openEditor(source, { chooseZone = true, okLabel = "Joindre", title = "Annoter la capture", type = "" } = {}) {
  if (open) return open;
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  let base;
  try { base = await load(url); } finally { if (typeof source !== "string") setTimeout(() => URL.revokeObjectURL(url), 30_000); }
  open = new Promise((done) => {
    const k = Math.max(1, Math.max(base.naturalWidth, base.naturalHeight) / 1100);
    const full = { x: 0, y: 0, w: base.naturalWidth, h: base.naturalHeight };
    let shapes = [], view = { ...full }, tool = chooseZone ? "crop" : "arrow", color = COLORS[0][0], size = SIZES[1], sel = -1, drag = null, typing = null;
    const past = [], future = [];
    const v = el(`<div class="shot" role="dialog" aria-modal="true" aria-label="${title}">
      <header class="shot-top"><button type="button" class="shot-b" data-a="cancel">Annuler</button>
        <p class="shot-hint" aria-live="polite"></p>
        <button type="button" class="shot-b primary" data-a="ok">${okLabel}</button></header>
      <div class="shot-stage"><div class="shot-wrap"><canvas></canvas></div></div>
      <footer class="shot-bar">
        <div class="shot-tools" role="toolbar" aria-label="Outils">${TOOLS.map(([id, key, name]) => `<button type="button" class="shot-t" data-tool="${id}" aria-label="${name}" title="${name} (${key})" aria-pressed="false">${svg(id)}</button>`).join("")}</div>
        <div class="shot-opts">
          <div class="shot-colors" role="radiogroup" aria-label="Couleur">${COLORS.map(([hex, name]) => `<button type="button" class="shot-c" data-color="${hex}" role="radio" aria-label="${name}" aria-checked="false"></button>`).join("")}</div>
          <div class="shot-sizes" role="radiogroup" aria-label="Épaisseur">${SIZES.map((n, i) => `<button type="button" class="shot-s s${i}" data-size="${n}" role="radio" aria-label="${["Fin", "Moyen", "Épais"][i]}" aria-checked="false"><i></i></button>`).join("")}</div>
          <button type="button" class="shot-t" data-a="undo" aria-label="Annuler l'annotation" title="Ctrl+Z">${svg("undo")}</button>
          <button type="button" class="shot-t" data-a="redo" aria-label="Rétablir" title="Ctrl+Y">${svg("redo")}</button>
          <button type="button" class="shot-t" data-a="del" aria-label="Supprimer la sélection" title="Suppr">${svg("trash")}</button>
        </div></footer></div>`);
    document.body.append(v);
    $$(".shot-c", v).forEach((b) => b.style.setProperty("--c", b.dataset.color));   // posé par script : pas de style en ligne
    const canvas = $("canvas", v), ctx = canvas.getContext("2d"), wrap = $(".shot-wrap", v);
    const snap = () => JSON.stringify({ shapes, view });
    const restore = (s) => { ({ shapes, view } = JSON.parse(s)); sel = -1; };
    const commit = (before) => { if (before === snap()) return; past.push(before); future.length = 0; if (past.length > 80) past.shift(); };
    const render = () => {
      if (canvas.width !== Math.round(view.w) || canvas.height !== Math.round(view.h)) { canvas.width = Math.round(view.w); canvas.height = Math.round(view.h); }
      const all = drag?.shape && drag.shape.k !== "crop" ? [...shapes, drag.shape] : shapes;
      paint(ctx, base, all, view, k);
      const mark = drag?.shape?.k === "crop" ? norm(drag.shape) : sel >= 0 && shapes[sel] ? bounds(shapes[sel], k) : null;
      if (mark) { ctx.setLineDash([8 * k, 6 * k]); ctx.lineWidth = 2 * k; ctx.strokeStyle = "#2b7de5"; ctx.strokeRect(mark.x - 3 * k, mark.y - 3 * k, mark.w + 6 * k, mark.h + 6 * k); ctx.setLineDash([]); }
      $$("[data-tool]", v).forEach((b) => b.setAttribute("aria-pressed", b.dataset.tool === tool));
      $$("[data-color]", v).forEach((b) => b.setAttribute("aria-checked", b.dataset.color === color));
      $$("[data-size]", v).forEach((b) => b.setAttribute("aria-checked", Number(b.dataset.size) === size));
      $("[data-a=undo]", v).disabled = !past.length; $("[data-a=redo]", v).disabled = !future.length; $("[data-a=del]", v).disabled = sel < 0;
      const hint = tool === "crop" ? "Glissez pour choisir la zone, ou annotez directement" : (TOOLS.find((x) => x[0] === tool) || [])[2];
      const h = $(".shot-hint", v); if (h.dataset.h !== hint) { h.dataset.h = hint; h.textContent = t(hint); }
    };
    const at = (e) => { const r = canvas.getBoundingClientRect(); return [view.x + ((e.clientX - r.left) / r.width) * view.w, view.y + ((e.clientY - r.top) / r.height) * view.h]; };
    const sample = (x, y) => {
      const c = document.createElement("canvas"); c.width = c.height = 1;
      const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(base, x, y, 1, 1, 0, 0, 1, 1);
      const [r, gr, b] = g.getImageData(0, 0, 1, 1).data; return `rgb(${r},${gr},${b})`;
    };
    const pick = (x, y) => {
      for (let i = shapes.length - 1; i >= 0; i--) { const b = bounds(shapes[i], k), m = 10 * k; if (x >= b.x - m && x <= b.x + b.w + m && y >= b.y - m && y <= b.y + b.h + m) return i; }
      return -1;
    };
    const endText = (keep) => {
      if (!typing) return;
      const { box, shape, before } = typing; typing = null;
      shape.text = box.value.trim(); box.remove();
      if (keep && shape.text) { shapes.push(shape); commit(before); }
      render();
    };
    const write = (shape, px, py) => {
      const before = snap(), box = el(`<textarea class="shot-text" rows="2" aria-label="Texte de l'annotation"></textarea>`);
      const r = canvas.getBoundingClientRect(), w = wrap.getBoundingClientRect();
      wrap.append(box);
      box.style.left = `${Math.min(r.left - w.left + ((px - view.x) / view.w) * r.width, w.width - 190)}px`;
      box.style.top = `${Math.min(r.top - w.top + ((py - view.y) / view.h) * r.height, w.height - 60)}px`;
      typing = { box, shape, before };
      box.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); endText(true); } if (e.key === "Escape") endText(false); });
      box.addEventListener("blur", () => endText(true));
      box.focus();   // tout de suite : les premières lettres tapées ne se perdent pas
    };

    canvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (typing) return endText(true);
      const [x, y] = at(e);
      canvas.setPointerCapture(e.pointerId);
      if (tool === "select") { sel = pick(x, y); if (sel >= 0) drag = { move: [x, y], before: snap() }; return render(); }
      sel = -1;
      if (tool === "step") { const before = snap(); shapes.push({ k: "step", x, y, color, size }); commit(before); haptic(6); return render(); }
      if (tool === "text") return write({ k: "text", x, y, color, size }, x, y);
      const shape = tool === "pen" ? { k: "pen", pts: [[x, y]], color, size } : { k: tool, x, y, w: 0, h: 0, color, size };
      if (tool === "eraser") shape.fill = sample(x, y);
      drag = { shape, before: snap() };
      render();
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      let [x, y] = at(e);
      if (drag.move) {
        const [px, py] = drag.move, s = shapes[sel]; drag.move = [x, y];
        if (s.k === "pen") s.pts = s.pts.map((p) => [p[0] + x - px, p[1] + y - py]); else { s.x += x - px; s.y += y - py; }
        return render();
      }
      const s = drag.shape;
      if (s.k === "pen") s.pts.push([x, y]);
      else {
        s.w = x - s.x; s.h = y - s.y;
        if (e.shiftKey && (s.k === "line" || s.k === "arrow")) { const a = Math.round(Math.atan2(s.h, s.w) / (Math.PI / 4)) * (Math.PI / 4), d = Math.hypot(s.w, s.h); s.w = Math.cos(a) * d; s.h = Math.sin(a) * d; }
        else if (e.shiftKey) { const d = Math.max(Math.abs(s.w), Math.abs(s.h)); s.w = Math.sign(s.w || 1) * d; s.h = Math.sign(s.h || 1) * d; }
      }
      render();
    });
    const up = () => {
      if (!drag) return;
      const { shape, before, move } = drag; drag = null;
      if (move) { commit(before); return render(); }
      const big = shape.k === "pen" || Math.hypot(shape.w, shape.h) > 8 * k;
      if (!big) return render();
      if (shape.k === "balloon") { write(shape, shape.x + shape.w, shape.y + shape.h); return render(); }
      if (shape.k === "crop") {
        const r = norm(shape), x = Math.max(view.x, r.x), y = Math.max(view.y, r.y);
        const w = Math.min(view.x + view.w, r.x + r.w) - x, h = Math.min(view.y + view.h, r.y + r.h) - y;
        if (w > 20 && h > 20) { view = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }; tool = "arrow"; }
      } else shapes.push(shape);
      commit(before); render();
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", () => { drag = null; render(); });

    const undo = () => { if (!past.length) return; future.push(snap()); restore(past.pop()); render(); };
    const redo = () => { if (!future.length) return; past.push(snap()); restore(future.pop()); render(); };
    const del = () => { if (sel < 0) return; const before = snap(); shapes.splice(sel, 1); sel = -1; commit(before); render(); };
    const finish = (result) => { window.removeEventListener("keydown", keys, true); window.removeEventListener("hashchange", cancel); v.remove(); open = null; done(result); };
    const cancel = () => finish(null);
    const ok = () => {
      endText(true); sel = -1; drag = null;
      const out = document.createElement("canvas"), g = out.getContext("2d");
      out.width = Math.round(view.w); out.height = Math.round(view.h);
      paint(g, base, shapes, view, k);
      const f = Math.min(1, 2000 / Math.max(out.width, out.height));   // assez fin pour lire, assez léger pour partir vite
      let final = out;
      if (f < 1) { final = document.createElement("canvas"); final.width = Math.round(out.width * f); final.height = Math.round(out.height * f); const fg = final.getContext("2d"); fg.imageSmoothingQuality = "high"; fg.drawImage(out, 0, 0, final.width, final.height); }
      const notes = legend(shapes, view);
      if (type === "image/jpeg" || type === "image/png") {   // remplacement en place : même format que l'original
        final.toBlob((blob) => finish(blob && { blob, legend: notes, name: type === "image/jpeg" ? "capture.jpg" : "capture.png" }), type, 0.92);
        return;
      }
      final.toBlob((png) => {
        if (png && png.size < 1_800_000) return finish({ blob: png, legend: notes, name: "capture.png" });
        final.toBlob((jpg) => finish({ blob: jpg || png, legend: notes, name: jpg ? "capture.jpg" : "capture.png" }), "image/jpeg", 0.9);
      }, "image/png");
    };
    function keys(e) {
      if (typing) return;
      const key = e.key.toLowerCase();
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return cancel(); }
      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); return ok(); }
      if ((e.ctrlKey || e.metaKey) && key === "z") { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
      if ((e.ctrlKey || e.metaKey) && key === "y") { e.preventDefault(); return redo(); }
      if ((e.ctrlKey || e.metaKey) && key === "d" && sel >= 0) { e.preventDefault(); const before = snap(), c = structuredClone(shapes[sel]); if (c.k === "pen") c.pts = c.pts.map((p) => [p[0] + 14 * k, p[1] + 14 * k]); else { c.x += 14 * k; c.y += 14 * k; } shapes.push(c); sel = shapes.length - 1; commit(before); return render(); }
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); return del(); }
      if (sel >= 0 && e.key.startsWith("Arrow")) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1, dx = key === "arrowleft" ? -d : key === "arrowright" ? d : 0, dy = key === "arrowup" ? -d : key === "arrowdown" ? d : 0, before = snap(), s = shapes[sel];
        if (s.k === "pen") s.pts = s.pts.map((p) => [p[0] + dx, p[1] + dy]); else { s.x += dx; s.y += dy; }
        commit(before); return render();
      }
      const hit = !e.ctrlKey && !e.metaKey && !e.altKey && TOOLS.find((x) => x[1].toLowerCase() === key);
      if (hit) { e.preventDefault(); e.stopPropagation(); tool = hit[0]; sel = -1; render(); }
    }
    window.addEventListener("keydown", keys, true);
    window.addEventListener("hashchange", cancel);
    v.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.tool) { tool = b.dataset.tool; sel = -1; }
      else if (b.dataset.color) { color = b.dataset.color; if (sel >= 0) { const before = snap(); shapes[sel].color = color; commit(before); } }
      else if (b.dataset.size) { size = Number(b.dataset.size); if (sel >= 0) { const before = snap(); shapes[sel].size = size; commit(before); } }
      else if (b.dataset.a === "undo") return undo();
      else if (b.dataset.a === "redo") return redo();
      else if (b.dataset.a === "del") return del();
      else if (b.dataset.a === "ok") return ok();
      else if (b.dataset.a === "cancel") return cancel();
      render();
    });
    render();
  });
  return open;
}
