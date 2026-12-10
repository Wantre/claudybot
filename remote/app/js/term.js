// Vrai terminal (xterm.js 6, MIT, servi par le PC) relié à une pseudo-console Windows (ConPTY) du serveur.
// Plein écran sur le téléphone, rangée de touches (Échap, Tab, Ctrl, flèches…), se rattache à un terminal déjà ouvert.
import { $, $$, el, esc, toast, haptic, confirmSheet } from "./ui.js";
import { icon } from "./icons.js";
import { cb } from "./claudy/api.js";

const V = "/vendor/xterm-6.0.0/";
let lib = null;

// CSP stricte de l'app (pas de <style> ni d'attribut style en ligne) : xterm écrit ses styles par ces deux voies.
// On les fait passer par le CSSOM (feuilles construites + element.style), ce que la CSP autorise. Rien d'autre ne change.
function cspShim() {
  if (window.__cbStyleShim) return; window.__cbStyleShim = true;
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, opts) {
    if (typeof tag !== "string" || tag.toLowerCase() !== "style") return create.call(this, tag, opts);
    const doc = this, node = create.call(this, "cb-style"), sheet = new CSSStyleSheet(); let css = "", on = false;
    node.hidden = true;
    Object.defineProperty(node, "textContent", { configurable: true, get: () => css, set: (v) => {
      css = String(v ?? ""); try { sheet.replaceSync(css); } catch { /* règle invalide ignorée */ }
      if (!on) { doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]; on = true; } } });
    const rm = node.remove.bind(node);
    node.remove = () => { doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet); on = false; rm(); };
    return node;
  };
  const setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) { if (n === "style") { this.style.cssText = String(v); return; } return setAttr.call(this, n, v); };
}

async function load() {
  if (lib) return lib;
  cspShim();
  if (!document.querySelector(`link[href="${V}xterm.css"]`)) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = V + "xterm.css"; document.head.append(l); }
  const [x, f] = await Promise.all([import(V + "xterm.mjs"), import(V + "addon-fit.mjs")]);
  // rendu DOM d'xterm : fiable sur tous les téléphones et toutes les densités d'écran (le rendu WebGL restait vide en densité 2)
  lib = { Terminal: x.Terminal, FitAddon: f.FitAddon };
  return lib;
}

const THEME = {
  dark: { background: "#1d1915", foreground: "#ece6dc", cursor: "#e07a5a", cursorAccent: "#1d1915", selectionBackground: "#e07a5a55",
    black: "#2a2420", red: "#e66a55", green: "#8fbf7f", yellow: "#e2b86b", blue: "#7fa3d6", magenta: "#c592c8", cyan: "#79c2bd", white: "#d9d2c7",
    brightBlack: "#6e655b", brightRed: "#f2877a", brightGreen: "#a8d69a", brightYellow: "#f0cf8a", brightBlue: "#9dbbe6", brightMagenta: "#d8acd9", brightCyan: "#98d6d1", brightWhite: "#fbf7f0" },
};
const KEYS = [["Échap", "\x1b"], ["Tab", "\t"], ["Ctrl", null], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["←", "\x1b[D"], ["→", "\x1b[C"], ["Ctrl+C", "\x03"], ["|", "|"], ["~", "~"], ["/", "/"], ["-", "-"]];

// ouvre (ou rejoint) un terminal du projet `cwd`, en plein écran
export async function openTerminal({ cwd, name, id = null, onClose } = {}) {
  let L; try { L = await load(); } catch (e) { toast("Terminal indisponible : " + e.message, { kind: "err" }); return; }
  const wrap = el(`<div class="tm" role="dialog" aria-modal="true" aria-label="Terminal ${esc(name || "")}">
    <header class="tm-h"><button type="button" class="icon-btn" data-x="back" aria-label="Réduire (le terminal continue)">${icon("down")}</button>
      <div class="tm-t"><b>${esc(name || "Terminal")}</b><small class="mono" id="tm-st">connexion…</small></div>
      <button type="button" class="btn small ghost" data-x="kill">${icon("stop")}Fermer</button></header>
    <div class="tm-screen" id="tm-screen"></div>
    <div class="tm-keys" role="toolbar" aria-label="Touches">${KEYS.map(([l], i) => `<button type="button" data-k="${i}" class="tm-k">${esc(l)}</button>`).join("")}</div></div>`);
  document.body.append(wrap); $("#app").setAttribute("inert", "");
  const term = new L.Terminal({ fontFamily: "ui-monospace, 'Cascadia Mono', Menlo, Consolas, monospace", fontSize: innerWidth < 500 ? 12.5 : 14, cursorBlink: true,
    theme: THEME.dark, scrollback: 5000, allowProposedApi: false, convertEol: false });
  const fit = new L.FitAddon(); term.loadAddon(fit);
  term.open($("#tm-screen", wrap));
  fit.fit();
  const st = $("#tm-st", wrap);
  let pty, since = 0, alive = true, ctrl = false, chain = Promise.resolve();
  try { pty = id ? { id } : await cb.ptyOpen(cwd, term.cols, term.rows); } catch (e) { toast(e.message, { kind: "err" }); close(false); return; }
  st.textContent = "PowerShell · " + (cwd || "").split(/[\\/]/).filter(Boolean).pop();
  const send = (d) => { chain = chain.then(() => cb.ptyWrite(cwd, pty.id, d).then((r) => { if (r && r.ok === false) haptic([20, 40, 20]); }).catch((e) => st.textContent = e.message)); };
  term.onData((d) => { if (ctrl && d.length === 1) { const c = d.toUpperCase().charCodeAt(0); if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64); setCtrl(false); } send(d); });
  const setCtrl = (v) => { ctrl = v; const b = $$(".tm-k", wrap)[2]; b.classList.toggle("on", v); b.setAttribute("aria-pressed", String(v)); };
  $$(".tm-k", wrap).forEach((b) => (b.onclick = () => { haptic(4); const k = KEYS[+b.dataset.k]; if (k[1] === null) setCtrl(!ctrl); else send(k[1]); term.focus(); }));
  const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* caché */ } });
  ro.observe($("#tm-screen", wrap));
  let rz = 0; term.onResize(({ cols, rows }) => { clearTimeout(rz); rz = setTimeout(() => cb.ptyResize(cwd, pty.id, cols, rows).catch(() => {}), 150); });
  cb.ptyResize(cwd, pty.id, term.cols, term.rows).catch(() => {});
  (async function pump() {
    while (alive) {
      let r; try { r = await cb.ptyRead(cwd, pty.id, since); } catch (e) {
        if (e.status === 404) { st.textContent = "terminal fermé"; break; }
        st.textContent = "reconnexion…"; await new Promise((ok) => setTimeout(ok, 1500)); continue; }
      if (r.reset) term.write("\r\n\x1b[2m(début de la sortie coupé)\x1b[0m\r\n");
      if (r.data) term.write(r.data);
      since = r.next;
      if (r.done) { st.textContent = `terminé (code ${r.rc ?? "?"})`; term.write("\r\n\x1b[2m— session terminée —\x1b[0m\r\n"); break; }
      if (st.textContent !== "PowerShell · " + (cwd || "").split(/[\\/]/).filter(Boolean).pop()) st.textContent = "PowerShell · " + (cwd || "").split(/[\\/]/).filter(Boolean).pop();
    }
  })();
  setTimeout(() => term.focus(), 120);
  function close(kill) {
    alive = false; ro.disconnect(); try { term.dispose(); } catch { /* */ }
    wrap.remove(); if (!document.querySelector(".sheet-wrap, .tm")) $("#app").removeAttribute("inert");
    removeEventListener("keydown", onKey, true); onClose && onClose(pty && pty.id, kill);
  }
  const onKey = (e) => { if (e.key === "Escape" && e.ctrlKey) close(false); };
  addEventListener("keydown", onKey, true);
  $("[data-x=back]", wrap).onclick = () => close(false);
  $("[data-x=kill]", wrap).onclick = async () => {
    if (!(await confirmSheet({ title: "Fermer ce terminal ?", text: "Le shell et ce qui tourne dedans sont arrêtés.", ok: "Fermer le terminal", danger: true }))) return;
    try { await cb.ptyClose(cwd, pty.id); } catch { /* déjà fermé */ }
    close(true);
  };
  return { id: pty.id, term };
}
