// Journaux : serveur (par PC) et application (ce téléphone). Filtre, erreurs et alertes en évidence, copier, partager.
import { locale } from "../i18n.js";
import { api, cfg, appLogs, clearAppLogs } from "../api.js";
import { state } from "../state.js";
import { $, $$, el, esc, skeleton, toast, haptic, pullToRefresh } from "../ui.js";
import { icon } from "../icons.js";

const RANK = { debug: 0, info: 1, warn: 2, error: 3 };
const hms = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleTimeString(locale(), { hour12: false }) + " " + d.toLocaleDateString(locale(), { day: "2-digit", month: "2-digit" }); };
export function copyText(t) {
  try { if (window.CBNative && CBNative.copy) { CBNative.copy(t); return true; } } catch { /* ignore */ }
  try { const a = document.createElement("textarea"); a.value = t; a.setAttribute("readonly", ""); a.className = "sr-only"; document.body.append(a); a.select(); const ok = document.execCommand("copy"); a.remove(); return ok; } catch { return false; }
}
async function shareText(t) {
  try { if (window.CBNative && CBNative.share) { CBNative.share("Journal ClaudyBot", t); return; } } catch { /* ignore */ }
  if (navigator.share) { try { await navigator.share({ title: "Journal ClaudyBot", text: t }); return; } catch { /* annulé */ } }
  toast(copyText(t) ? "Copié (partage indisponible ici)." : "Copie impossible.");
}

export async function render(root, { setBar, query }) {
  setBar({ title: "Journaux", eyebrow: "Diagnostic", back: true, tabbar: false, fab: false });
  let src = query.get("src") === "app" ? "app" : "server", level = "", q = "", pc = query.get("pc") || cfg.pc || state.me?.pc || "", lines = [];
  const pcs = (state.pcs.length ? state.pcs : [{ name: state.me?.pc || "Ce PC" }]).map((p) => p.name);
  root.innerHTML = `<div class="scroll" id="log-scroll"><header class="page-head"><h1 class="display">Les <em>journaux</em></h1><p class="lede">Erreurs, alertes et connexions. Les secrets sont masqués.</p></header>
    <div class="seg big" role="tablist" aria-label="Source"><button type="button" role="tab" data-src="server">Serveur</button><button type="button" role="tab" data-src="app">Application</button></div>
    <div class="chips" id="log-pcs" aria-label="PC"></div>
    <div class="chips" id="log-lv"></div>
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Filtrer</span><input id="log-q" type="search" placeholder="Filtrer…" autocomplete="off"></label></div>
    <p class="log-sum" id="log-sum" role="status"></p><ol class="loglist" id="log-out" tabindex="0" aria-label="Lignes de journal">${skeleton(5)}</ol>
    <div class="log-acts"><button type="button" class="btn small ghost" id="log-copy">${icon("copy")}Copier</button><button type="button" class="btn small ghost" id="log-share">${icon("send")}Partager</button>
      <button type="button" class="btn small ghost" id="log-clear" hidden>${icon("trash")}Vider</button></div></div>`;
  const chips = () => {
    $$("[data-src]", root).forEach((b) => { const on = b.dataset.src === src; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
    $("#log-pcs", root).hidden = src !== "server";
    $("#log-pcs", root).innerHTML = pcs.map((n) => `<button type="button" class="chip ${n === pc ? "on" : ""}" aria-pressed="${n === pc}" data-pc="${esc(n)}">${icon("pc")}${esc(n)}</button>`).join("");
    $("#log-lv", root).innerHTML = [["", "Tout"], ["warn", "Alertes"], ["error", "Erreurs"]].map(([v, n]) => `<button type="button" class="chip ${level === v ? "on" : ""}" aria-pressed="${level === v}" data-lv="${v}">${n}</button>`).join("");
    $("#log-clear", root).hidden = src !== "app";
    $$("[data-pc]", root).forEach((b) => b.onclick = () => { pc = b.dataset.pc; chips(); load(); });
    $$("[data-lv]", root).forEach((b) => b.onclick = () => { level = b.dataset.lv; chips(); paint(); });
  };
  const visible = () => lines.filter((l) => (RANK[l.level] ?? 1) >= (RANK[level] ?? 0) && (!q || (l.msg + l.src).toLowerCase().includes(q)));
  const text = () => visible().map((l) => `${l.ts || ""} ${String(l.level).toUpperCase().padEnd(5)} [${l.src}] ${l.msg}`).join("\n");
  function paint() {
    const v = visible(), e = lines.filter((l) => l.level === "error").length, w = lines.filter((l) => l.level === "warn").length;
    $("#log-sum", root).innerHTML = `<span class="lv-e">${e} erreur${e > 1 ? "s" : ""}</span> · <span class="lv-w">${w} alerte${w > 1 ? "s" : ""}</span> · ${lines.length} ligne${lines.length > 1 ? "s" : ""}`;
    $("#log-out", root).innerHTML = v.length ? v.slice().reverse().map((l) => `<li class="ll l-${esc(l.level)}"><span class="ll-h"><b>${esc(String(l.level).toUpperCase())}</b><time>${esc(hms(l.ts))}</time><i>${esc(l.src)}</i></span><span class="ll-m mono">${esc(l.msg)}</span></li>`).join("")
      : `<li class="ll muted">Rien à afficher.</li>`;
  }
  async function load() {
    $("#log-out", root).innerHTML = skeleton(4);
    try {
      if (src === "app") lines = appLogs();
      else lines = (await api.serverLogs({ pc, n: 400 })).lines || [];
    } catch (e) { lines = [{ ts: new Date().toISOString(), level: "error", src: "app", msg: `Impossible de lire les journaux de ${pc} : ${e.message}` }]; }
    paint();
  }
  $$("[data-src]", root).forEach((b) => b.onclick = () => { src = b.dataset.src; chips(); load(); });
  $("#log-q", root).oninput = (e) => { q = e.target.value.trim().toLowerCase(); paint(); };
  $("#log-copy", root).onclick = () => { haptic(8); toast(copyText(text()) ? "Journal copié." : "Copie impossible."); };
  $("#log-share", root).onclick = () => shareText(text());
  $("#log-clear", root).onclick = () => { clearAppLogs(); toast("Journal de l'application vidé."); load(); };
  chips(); await load(); pullToRefresh($("#log-scroll", root), load);
}
