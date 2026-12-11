// Utilitaires d'interface : DOM, réglages, toasts, feuilles modales, haptique, gestes.
import { locale } from "./i18n.js";
import { icon } from "./icons.js";
export { esc } from "./md.js";
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export function frag(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content; }
export function el(html) { return frag(html).firstElementChild; }

// ---------- réglages persistants
const SKEY = "cbr.settings";
export const settings = Object.assign({ theme: "system", haptics: true, minimal: true, motion: "system", textSize: 1, autoLock: 5,
  model: "auto", effort: "", agent: "", pinned: [], archived: [], onboarded: false, readInbox: [] },
  (() => { try { return JSON.parse(localStorage.getItem(SKEY)) || {}; } catch { return {}; } })());
export function setSetting(k, v) { settings[k] = v; localStorage.setItem(SKEY, JSON.stringify(settings)); applyPrefs(); }
export function applyPrefs() {
  const r = document.documentElement;
  const dark = settings.theme === "dark" || (settings.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  r.dataset.theme = dark ? "dark" : "light";
  r.dataset.motion = settings.motion === "reduce" || (settings.motion === "system" && matchMedia("(prefers-reduced-motion: reduce)").matches) ? "reduce" : "full";
  r.style.setProperty("--text-scale", String(settings.textSize || 1));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? "#150e0a" : "#f6ede6";
  try { if (window.CBNative && typeof window.CBNative.bars === "function") window.CBNative.bars(dark ? "#150e0a" : "#f6ede6", !dark); } catch { /* APK ancienne */ }
}
export const reduced = () => document.documentElement.dataset.motion === "reduce";

export function haptic(p = 8) { if (settings.haptics && navigator.vibrate) try { navigator.vibrate(p); } catch { /* no-op */ } }

// ---------- temps relatif
export function when(iso) {
  if (!iso) return "";
  const d = new Date(iso), now = new Date(), s = (now - d) / 1000;
  if (s < 50) return "à l'instant";
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "hier";
  if (s < 6 * 86400) return d.toLocaleDateString(locale(), { weekday: "long" });
  return d.toLocaleDateString(locale(), { day: "numeric", month: "short" });
}
export function dayBucket(iso) {
  const d = new Date(iso), now = new Date(); const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  return days <= 0 ? "Aujourd'hui" : days === 1 ? "Hier" : days < 7 ? "Cette semaine" : days < 31 ? "Ce mois-ci" : "Plus ancien";
}
export const money = (v) => (v == null ? "—" : v.toLocaleString(locale(), { minimumFractionDigits: v < 1 ? 3 : 2, maximumFractionDigits: v < 1 ? 3 : 2 }) + " $");

// ---------- toasts
export function toast(text, { kind = "", action, onAction, ms = 2800, id = "" } = {}) {
  const host = $("#toasts");
  const leave = (n) => { n.leave = setTimeout(() => { n.classList.remove("in"); setTimeout(() => n.remove(), 300); }, ms); };
  const old = id && host.querySelector(`[data-id="${id}"]`);   // même sujet (progression d'un envoi) : un seul message, mis à jour
  if (old) { old.firstChild.textContent = text; old.className = `toast in ${kind}`; clearTimeout(old.leave); leave(old); return; }
  const t = el(`<div class="toast ${kind}" role="status"><span></span></div>`);
  t.firstChild.textContent = text;
  if (action) { const b = el(`<button type="button" class="toast-act"></button>`); b.textContent = action; b.onclick = () => { onAction && onAction(); t.remove(); }; t.append(b); }
  if (id) t.dataset.id = id;
  host.append(t);
  requestAnimationFrame(() => t.classList.add("in"));
  leave(t);
}

// ---------- feuille modale (bottom sheet) accessible
let openSheets = [];
export function sheet({ title, sub = "", body, onClose, cls = "" }) {
  const lastFocus = document.activeElement;
  const id = "sh" + Math.random().toString(36).slice(2, 7);
  const wrap = el(`<div class="sheet-wrap ${cls}"><div class="scrim" data-close></div>
    <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="${id}">
      <div class="grab" aria-hidden="true"></div>
      <header class="sheet-head"><div><h2 id="${id}" class="sheet-title"></h2><p class="sheet-sub"></p></div>
      <button type="button" class="icon-btn" data-close aria-label="Fermer">${icon("x")}</button></header>
      <div class="sheet-body"></div></section></div>`);
  $(".sheet-title", wrap).textContent = title; $(".sheet-sub", wrap).textContent = sub;
  if (!sub) $(".sheet-sub", wrap).remove();
  const bodyEl = $(".sheet-body", wrap);
  typeof body === "string" ? bodyEl.append(frag(body)) : bodyEl.append(body);
  document.body.append(wrap);
  $("#app").setAttribute("inert", "");
  requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add("open")));
  const s = $(".sheet", wrap);
  const close = () => {
    if (!wrap.isConnected) return;
    wrap.classList.remove("open"); openSheets = openSheets.filter((x) => x !== close);
    if (!openSheets.length) $("#app").removeAttribute("inert");
    setTimeout(() => wrap.remove(), reduced() ? 0 : 260);
    onClose && onClose(); lastFocus && lastFocus.focus && lastFocus.focus();
  };
  openSheets.push(close);
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
    if (e.key === "Tab") { const f = $$("button,input,textarea,select,a[href],[tabindex='0']", s).filter((x) => !x.disabled && x.offsetParent);
      if (!f.length) return; const [a, z] = [f[0], f[f.length - 1]];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } }
  });
  // glisser vers le bas pour fermer
  let y0 = null, dy = 0;
  $(".grab", wrap).parentElement.addEventListener("touchstart", (e) => { if (bodyEl.scrollTop <= 0) { y0 = e.touches[0].clientY; dy = 0; } }, { passive: true });
  s.addEventListener("touchmove", (e) => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); s.style.transform = `translateY(${dy}px)`; }, { passive: true });
  s.addEventListener("touchend", () => { if (y0 == null) return; s.style.transform = ""; if (dy > 110) close(); y0 = null; });
  setTimeout(() => { const f = $("[autofocus]", s) || $(".sheet-body button, .sheet-body input", s) || $("[data-close].icon-btn", s); f && f.focus({ preventScroll: true }); }, 60);
  return { el: wrap, body: bodyEl, close };
}
export const closeAllSheets = () => [...openSheets].forEach((c) => c());

export function confirmSheet({ title, text, ok = "Confirmer", danger = false, body: extra = null }) {
  return new Promise((res) => {
    let done = false;
    const b = el(`<div class="confirm"><p></p><div class="row-btns"><button type="button" class="btn ghost" data-no>Annuler</button><button type="button" class="btn ${danger ? "danger" : "primary"}" data-yes></button></div></div>`);
    $("p", b).textContent = text || ""; $("[data-yes]", b).textContent = ok;
    if (extra) b.prepend(extra);
    const sh = sheet({ title, body: b, onClose: () => { if (!done) res(false); } });
    $("[data-no]", b).onclick = () => { done = true; res(false); sh.close(); };
    $("[data-yes]", b).onclick = () => { done = true; haptic(12); res(true); sh.close(); };
  });
}

// ---------- squelettes
export const skeleton = (n = 4, kind = "row") => Array.from({ length: n }, (_, i) => `<div class="sk sk-${kind}" aria-hidden="true"><i></i><i></i><i></i></div>`).join("") + `<span class="sr-only" role="status">Chargement…</span>`;

// ---------- tirer pour rafraîchir
export function pullToRefresh(scroller, onRefresh) {
  const ind = el(`<div class="ptr" aria-hidden="true"><span class="ptr-dot"></span></div>`);
  scroller.prepend(ind);
  let y0 = null, d = 0, busy = false;
  scroller.addEventListener("touchstart", (e) => { if (scroller.scrollTop <= 0 && !busy) { y0 = e.touches[0].clientY; d = 0; } }, { passive: true });
  scroller.addEventListener("touchmove", (e) => {
    if (y0 == null) return; d = Math.max(0, Math.min(120, (e.touches[0].clientY - y0) * 0.5));
    ind.style.setProperty("--pull", d + "px"); ind.classList.toggle("armed", d > 64);
  }, { passive: true });
  scroller.addEventListener("touchend", async () => {
    if (y0 == null) return; y0 = null;
    if (d > 64) { busy = true; haptic(10); ind.classList.add("spin"); ind.style.setProperty("--pull", "56px");
      try { await onRefresh(); } finally { busy = false; ind.classList.remove("spin", "armed"); ind.style.setProperty("--pull", "0px"); } }
    else ind.style.setProperty("--pull", "0px");
  });
}

// ---------- balayage (swipe) sur une ligne : actions révélées à gauche
export function swipeRow(row, actions) {
  const track = row.querySelector(".swipe-track"); if (!track) return;
  let x0 = null, y0 = 0, dx = 0, lock = null;
  const W = 76 * actions.length;
  row.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; lock = null; track.classList.add("drag"); }, { passive: true });
  row.addEventListener("touchmove", (e) => {
    if (x0 == null) return; const ddx = e.touches[0].clientX - x0, ddy = e.touches[0].clientY - y0;
    if (lock == null && (Math.abs(ddx) > 8 || Math.abs(ddy) > 8)) lock = Math.abs(ddx) > Math.abs(ddy) ? "x" : "y";
    if (lock !== "x") return;
    dx = Math.max(-W - 20, Math.min(0, ddx + (row.classList.contains("open") ? -W : 0))); track.style.transform = `translateX(${dx}px)`;
  }, { passive: true });
  row.addEventListener("touchend", () => {
    track.classList.remove("drag"); if (lock !== "x") { x0 = null; return; }
    const open = dx < -W / 2; row.classList.toggle("open", open); track.style.transform = open ? `translateX(${-W}px)` : ""; if (open) haptic(6); x0 = null;
  });
}

export function emptyState({ title, text, art = "" }) {
  return `<div class="empty">${art}<h3>${title}</h3><p>${text}</p></div>`;
}

// Glyphe géométrique génératif (pas de lettres) à partir d'une chaîne.
export function glyph(seed, size = 44) {
  let h = 2166136261; for (const c of String(seed)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  const r = (n) => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return Math.abs(h) % n; };
  const pal = ["f-terra", "f-sage", "f-ochre", "f-plum", "f-indigo"];
  const bg = pal[r(5)]; let fg = pal[r(5)]; if (fg === bg) fg = "f-ink";
  const shapes = [
    `<circle cx="16" cy="16" r="9" class="${fg}"/>`,
    `<path d="M4 28 28 4v24z" class="${fg}"/>`,
    `<rect x="9" y="9" width="14" height="14" class="${fg}" transform="rotate(45 16 16)"/>`,
    `<path d="M4 16a12 12 0 0 1 24 0z" class="${fg}"/>`,
    `<path d="M4 4h12v12H4zM16 16h12v12H16z" class="${fg}"/>`,
    `<path d="M16 4 28 28H4z" class="${fg}"/>`,
  ];
  const dots = r(3) === 0 ? `<circle cx="${8 + r(16)}" cy="${8 + r(16)}" r="2.6" class="f-paper"/>` : "";
  return `<svg class="glyph" viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true"><rect width="32" height="32" rx="8" class="${bg}"/>${shapes[r(shapes.length)]}${dots}</svg>`;
}
