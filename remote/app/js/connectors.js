// Connecteurs Claude (2.17.0) : le compte (claude.ai + Claude Code), le catalogue officiel et les icônes des applications,
// réutilisées dans le chat (lignes d'outils, autorisations).
import { locale } from "./i18n.js";
import { cb } from "./claudy/api.js";
import { $, $$, el, esc, sheet, toast, haptic, skeleton } from "./ui.js";
import { icon } from "./icons.js";

const ST = { connected: ["Connecté", "ok"], reauth: ["À reconnecter sur claude.ai", "warn"], auth: ["Connexion requise", "warn"], pending: ["En attente", "warn"], failed: ["En échec", "err"] };
let account = null, at = 0, loading = null;

export async function ensureConnectors(force = false) {
  if (!force && account && Date.now() - at < 120000) return account;
  loading = loading || cb.connectors().then((d) => { account = d; at = Date.now() - (d.refreshing ? 115000 : 0); return d; })   // liste incomplète : relue dans 5 s
    .catch(() => account || { connectors: [] }).finally(() => (loading = null));
  return loading;
}

/** Outil d'un connecteur (mcp__claude_ai_Gmail__search_threads) → { label, icon, edge, action } ; sinon null. */
export function connectorTool(name) {
  const n = String(name || "");
  if (!n.startsWith("mcp__") || n.startsWith("mcp__cbremote__")) return null;
  const c = (account?.connectors || []).filter((x) => n.startsWith(x.prefix + "__")).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  const rest = c ? n.slice(c.prefix.length + 2) : n.split("__").slice(2).join("__");
  const label = c ? c.label : n.split("__")[1].replace(/^claude_ai_|^plugin_/, "").replace(/_/g, " ");
  return { label, icon: c?.icon || "", edge: !!c?.edge, action: rest.replace(/[_-]+/g, " ") };
}

/** Icône d'application ; à défaut (ou si l'image ne vient pas), l'initiale sur une pastille. */
export const appIcon = (c, size = 36) => {
  const initial = esc(String(c.label || c.title || "?").trim().charAt(0).toUpperCase());
  return `<span class="appic" data-s="${size}" data-i="${initial}" aria-hidden="true">${c.icon
    ? `<img src="${esc(c.icon)}" alt="" loading="lazy" decoding="async">` : `<b>${initial}</b>`}</span>`;
};

/** Les logos arrivent de partout : marges, tailles et couleurs différentes. On mesure le dessin visible pour que tous
 *  occupent la même place ; une pastille à fond coloré remplit la case, un dessin clair passe sur fond sombre. */
export function fitLogo(img) {
  const tile = img.parentElement, N = 64, nw = img.naturalWidth || N, nh = img.naturalHeight || N;
  const w = Math.max(1, Math.round(nw >= nh ? N : (N * nw) / nh)), h = Math.max(1, Math.round(nh >= nw ? N : (N * nh) / nw));
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const g = cv.getContext("2d", { willReadFrequently: true });
  let px;
  try { g.drawImage(img, 0, 0, w, h); px = g.getImageData(0, 0, w, h).data; } catch { return; }
  const at = (x, y) => { const i = (y * w + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
  const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  // le pourtour (sans les coins, souvent arrondis) : opaque et sans rupture de couleur = un fond
  const d = 2, lo = (n) => Math.round(n * 0.22), hi = (n) => Math.round(n * 0.78), sides = [[], [], [], []];
  for (let x = lo(w); x < hi(w); x++) { sides[0].push(at(x, d)); sides[1].push(at(x, h - 1 - d)); }
  for (let y = lo(h); y < hi(h); y++) { sides[2].push(at(d, y)); sides[3].push(at(w - 1 - d, y)); }
  const ring = sides.flat(), opaque = Math.abs(w - h) <= N / 12 && ring.every((c) => c[3] > 235);
  const white = opaque && ring.reduce((t, c) => t + lum(c), 0) / ring.length > 244;
  const jumps = sides.reduce((t, s) => t + s.filter((c, i) => i && Math.abs(c[0] - s[i - 1][0]) + Math.abs(c[1] - s[i - 1][1]) + Math.abs(c[2] - s[i - 1][2]) > 90).length, 0);
  // un fond continue vers l'intérieur : un simple liseré (contour d'un dessin) change de couleur juste après
  const mean = (list) => [0, 1, 2].map((k) => list.reduce((t, c) => t + c[k], 0) / list.length);
  const inner = (y) => { const l = []; for (let x = lo(w); x < hi(w); x++) l.push(at(x, y)); return l; };
  const deep = Math.max(d + 1, Math.round(h * 0.11));
  const rim = opaque && [[sides[0], inner(deep)], [sides[1], inner(h - 1 - deep)]].some(([a, b]) => mean(a).reduce((t, v, k) => t + Math.abs(v - mean(b)[k]), 0) > 200);
  if (opaque && !white && !rim && jumps <= 1) { tile.classList.add("full"); return; }
  let x0 = w, y0 = h, x1 = -1, y1 = -1, light = 0, n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = at(x, y);
      if (c[3] < 40 || (white && lum(c) > 244)) continue;          // sur fond blanc, le blanc n'est pas du dessin
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      n++; if (lum(c) > 225) light++;
    }
  }
  if (!n) return broken(img);
  if (light / n > 0.9) tile.classList.add("dark");
  // l'image occupe 64 % de la case : on agrandit les logos entourés de vide et on les recentre
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const k = Math.min(2.4, (N / Math.max(bw, bh)) * (bw > 2.4 * bh ? 1.3 : 1));   // un nom écrit en long a droit à plus de largeur
  const dx = ((x0 + x1 + 1) / 2 - w / 2) / N, dy = ((y0 + y1 + 1) / 2 - h / 2) / N;
  if (k > 1.04 || Math.abs(dx) > 0.03 || Math.abs(dy) > 0.03) img.style.transform = `scale(${k.toFixed(3)}) translate(${(-dx * 100).toFixed(1)}%, ${(-dy * 100).toFixed(1)}%)`;
}
function broken(img) {
  const tile = img.parentElement; if (!tile) return;
  const b = document.createElement("b"); b.textContent = tile.dataset.i || "?"; img.replaceWith(b);
}
// « load » et « error » ne remontent pas : on les prend à la descente (aucun gestionnaire en ligne, interdit par la CSP)
const isLogo = (e) => e.target?.tagName === "IMG" && e.target.parentElement?.classList.contains("appic");
document.addEventListener("load", (e) => { if (isLogo(e)) fitLogo(e.target); }, true);
document.addEventListener("error", (e) => { if (isLogo(e)) broken(e.target); }, true);

const statusPill = (s) => { const [l, c] = ST[s] || ["État inconnu", ""]; return `<span class="pill ${c}">${esc(l)}</span>`; };
const link = (href, text, cls = "btn", ic = "globe") => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${icon(ic)}${esc(text)}</a>`;

/** Onglet « Connecteurs ». local(box) affiche les serveurs ajoutés à la main ; connectPc(spec) ouvre la connexion OAuth. */
export async function connectorsView(root, { local, connectPc }) {
  root.innerHTML = `<section class="cx-sec"><div class="cx-h"><h2>Dans votre compte Claude</h2><button type="button" class="btn small ghost" data-refresh>${icon("refresh")}Actualiser</button></div>
      <ul class="cx-list" id="cx-mine">${skeleton(3)}</ul><p class="note" id="cx-mine-note"></p></section>
    <section class="cx-sec"><div class="cx-h"><h2>Catalogue officiel</h2><span class="note" id="cx-count"></span></div>
      <input class="input" id="cx-q" type="search" placeholder="Chercher une application" aria-label="Chercher dans le catalogue des connecteurs">
      <div class="cx-cats" id="cx-cats" role="group" aria-label="Catégories"></div>
      <ul class="cx-grid" id="cx-grid">${skeleton(4)}</ul>
      <button type="button" class="btn block ghost" id="cx-more" hidden>Voir plus</button></section>
    <section class="cx-sec"><div class="cx-h"><h2>Ajoutés à ce PC</h2></div><div id="cx-local"></div></section>`;
  const mine = $("#cx-mine", root), grid = $("#cx-grid", root), q = $("#cx-q", root), more = $("#cx-more", root), cats = $("#cx-cats", root);
  let cat = "", offset = 0, gen = 0;

  const paintMine = (d) => {
    mine.innerHTML = d.connectors.filter((c) => c.source === "claude.ai").map((c) => `<li class="cx-row${c.enabled ? "" : " off"}">
      <button type="button" class="cx-open" data-n="${esc(c.name)}">${appIcon(c, 40)}<span class="cx-main"><b>${esc(c.label)}</b>${statusPill(c.status)}</span></button>
      <button type="button" role="switch" class="switch${c.enabled ? " on" : ""}" aria-checked="${c.enabled}" data-sw="${esc(c.name)}" aria-label="Utiliser ${esc(c.label)} dans ClaudyBot"><i></i></button></li>`).join("")
      || `<li class="note">${d.refreshing || !d.fetched ? "Lecture de votre compte…" : "Aucun connecteur claude.ai sur ce compte."}</li>`;
    $("#cx-mine-note", root).textContent = d.error ? `Liste impossible à rafraîchir : ${d.error}` : "L'interrupteur décide si ClaudyBot peut se servir du connecteur. Ses actions vous sont demandées, sauf si « Tout autoriser sans demander » est activé (Réglages, Autorisations) : un envoi ou une suppression part alors sans question.";
    $$("[data-sw]", mine).forEach((b) => (b.onclick = async () => {
      const on = b.getAttribute("aria-checked") !== "true"; haptic(8); b.disabled = true;
      try { account = await cb.connectorToggle(b.dataset.sw, on); at = Date.now(); b.setAttribute("aria-checked", String(on)); b.classList.toggle("on", on); b.closest(".cx-row").classList.toggle("off", !on); toast(on ? "Connecteur utilisable dans ClaudyBot." : "Connecteur coupé pour ClaudyBot."); }
      catch (e) { toast(e.message, { kind: "err" }); }
      b.disabled = false;
    }));
    $$("[data-n]", mine).forEach((b) => (b.onclick = () => accountSheet(d.connectors.find((c) => c.name === b.dataset.n))));
  };
  const loadMine = async (fresh) => {
    try {
      const d = await cb.connectors(fresh); account = d; at = Date.now();
      if (!root.isConnected) return; paintMine(d);
      if (!d.fetched || d.refreshing) setTimeout(() => root.isConnected && $("#cx-mine", root) && loadMine(false), 4000);
    } catch (e) { mine.innerHTML = `<li class="note" role="alert">${esc(e.message)}</li>`; }
  };
  $("[data-refresh]", root).onclick = async (e) => { const b = e.currentTarget; b.disabled = true; toast("Lecture de votre compte…"); await loadMine(true); b.disabled = false; };

  const card = (x) => `<li><button type="button" class="cx-card" data-slug="${esc(x.slug)}">${appIcon({ ...x, label: x.title }, 44)}
    <span class="cx-main"><b>${esc(x.title)}${x.verified ? `<span class="cx-ok" title="Vérifié par Anthropic">${icon("check")}</span>` : ""}</b><small>${esc(x.line)}</small>${x.mine ? statusPill(x.mine.status) : ""}</span></button></li>`;
  const search = async (reset) => {
    const g = ++gen; if (reset) offset = 0;
    try {
      const d = await cb.connectorCatalog({ q: q.value.trim(), cat, offset, limit: 40 });
      if (g !== gen || !root.isConnected) return;
      if (reset) grid.innerHTML = "";
      grid.insertAdjacentHTML("beforeend", d.items.map(card).join(""));
      if (reset && !d.items.length) grid.innerHTML = `<li class="note">${d.catalog ? "Aucune application ne correspond." : "Catalogue indisponible : " + esc(d.error || "pas de réseau")}</li>`;
      offset += d.items.length; more.hidden = offset >= d.total;
      $("#cx-count", root).textContent = d.total === d.catalog ? `${d.catalog.toLocaleString(locale())} applications` : `${d.total.toLocaleString(locale())} sur ${d.catalog.toLocaleString(locale())}`;
      if (!cats.childElementCount) cats.innerHTML = [{ id: "", name: "Tout" }, ...d.categories.slice(0, 14)].map((c) => `<button type="button" class="chip" data-cat="${esc(c.id)}" aria-pressed="${c.id === cat}">${esc(c.name)}</button>`).join("");
      $$("[data-cat]", cats).forEach((b) => (b.onclick = () => { cat = b.dataset.cat; $$("[data-cat]", cats).forEach((x) => x.setAttribute("aria-pressed", String(x === b))); search(true); }));
      $$(".cx-card:not([data-b])", grid).forEach((b) => { b.dataset.b = "1"; b.onclick = () => catalogSheet(b.dataset.slug); });
    } catch (e) { if (g === gen) grid.innerHTML = `<li class="note" role="alert">${esc(e.message)}</li>`; }
  };
  let t = 0; q.oninput = () => { clearTimeout(t); t = setTimeout(() => search(true), 250); };
  more.onclick = () => search(false);

  async function catalogSheet(slug, acc = null) {
    const body = el(`<div class="cx-detail">${skeleton(3)}</div>`);
    const sh = sheet({ title: acc?.label || "Connecteur", sub: acc ? "Votre compte Claude" : "Catalogue officiel", body });
    let d; try { d = await cb.connectorDetail(slug); } catch (e) { body.innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; return; }
    $(".sheet-title", sh.el).textContent = d.title;
    const have = acc || d.mine;
    body.innerHTML = `<div class="cx-hero">${appIcon({ ...d, label: d.title }, 64)}<div><b>${esc(d.author || d.title)}</b><small>${esc(d.cats.join(", "))}</small>${have ? statusPill(have.status) : ""}</div></div>
      <p>${esc(d.description)}</p>
      <div class="cx-acts">${have ? link(d.manage, "Gérer sur claude.ai", "btn primary") : d.directory ? link(d.directory, "Ajouter dans Claude", "btn primary", "plus") : ""}
        ${!have && d.url && d.type === "remote" && d.code ? `<button type="button" class="btn" data-pc>${icon("lock")}Connecter sur ce PC seulement</button>` : ""}</div>
      ${d.type !== "remote" ? `<p class="note">Cette extension s'installe dans l'application Claude du PC, pas depuis le téléphone.</p>` : !have ? `<p class="note">« Ajouter dans Claude » ouvre claude.ai : connectez-vous là-bas, puis touchez « Actualiser » ici.</p>` : ""}
      ${d.tools.length ? `<h3 class="ex-h">${d.tools.length} outil${d.tools.length > 1 ? "s" : ""}</h3><ul class="cx-tools">${d.tools.map((x) => `<li>${esc(x.replace(/[_-]+/g, " "))}</li>`).join("")}</ul>` : ""}`;
    $("[data-pc]", body)?.addEventListener("click", () => { sh.close(); connectPc({ name: d.slug.replace(/[^\w.-]/g, "-"), url: d.url, scope: "user" }); });
  }
  function accountSheet(c) {
    if (c.slug) return catalogSheet(c.slug, c);
    const body = el(`<div class="cx-detail"><div class="cx-hero">${appIcon(c, 64)}<div><b>${esc(c.label)}</b><small>Fourni par Anthropic</small>${statusPill(c.status)}</div></div>
      <div class="cx-acts">${link(account.manage, "Gérer sur claude.ai", "btn primary")}</div></div>`);
    sheet({ title: c.label, sub: "Votre compte Claude", body });
  }

  loadMine(false); search(true); local($("#cx-local", root));
}
