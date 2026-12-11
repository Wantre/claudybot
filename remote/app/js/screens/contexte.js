// Fenêtre de contexte : jauge du fil, choix Auto / 200K / 400K / 1M (selon le modèle et l'abonnement), suggestion.
import { locale } from "../i18n.js";
import { $, $$, el, esc, toast, haptic, sheet } from "../ui.js";
import { icon } from "../icons.js";
import { cb, fmtTok } from "../claudy/api.js";

export function gauge(v) {
  const pct = Math.min(100, v.pct_compact || 0);
  return `<div class="cb-ctx-g"><div class="cb-ring" data-p="${pct}" aria-hidden="true"><svg viewBox="0 0 36 36"><circle class="bg" cx="18" cy="18" r="15.5"></circle><circle class="fg" cx="18" cy="18" r="15.5" pathLength="100" data-dash="${pct}"></circle></svg><b>${Math.round(pct)}%</b></div>
    <div><b>${fmtTok(v.tokens || 0)} / ${esc(v.effective_label || v.window_label)}</b><small>Compactage vers ${fmtTok(v.compacts_at || 0)} · fenêtre du modèle ${esc(v.window_label)}${v.compactions ? ` · ${v.compactions} compactage(s)` : ""}${v.exact ? " · exact (comme /context)" : ""}</small></div></div>
    ${v.categories ? `<ul class="cb-ctx-cats">${v.categories.filter((c) => c.kind !== "free" && c.tokens).map((c) => `<li><span>${esc(c.name)}</span><b>${fmtTok(c.tokens)}</b></li>`).join("")}</ul>` : ""}`;
}
export const paintGauge = (root) => $$("[data-dash]", root).forEach((c) => c.setAttribute("stroke-dasharray", `${c.dataset.dash} 100`));

const hm = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
const dshort = (iso) => new Date(iso).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** Forfait Claude (exact, comme /usage) : session 5 h et semaine. */
export function usageBlock(L) {
  if (!L) return "";
  const s = L.session || {}, w = L.week || {};
  const line = (t, p, sub) => `<div class="use-row"><div class="use-top"><b>${t}</b><span class="use-pct">${p != null ? Math.round(p) + " %" : "—"}</span></div>
    <div class="meterbar ${p == null ? "" : p >= 90 ? "hi" : p >= 70 ? "mid" : "lo"}"><i data-w="${p == null ? 0 : Math.max(2, Math.min(100, p))}"></i></div><small>${sub}</small></div>`;
  return `<section class="use-block" aria-label="Utilisation du forfait">
    ${line("Session 5 h", s.pct, s.end ? "Réinitialisation à " + hm(s.end) : L.exact_error ? esc(L.exact_error) : "Démarre au prochain message")}
    ${line("Semaine", w.pct, w.resets_at ? "Jusqu'au " + dshort(w.resets_at) : "")}
    ${L.opus_week && L.opus_week.pct != null ? line("Semaine · Opus", L.opus_week.pct, L.opus_week.resets_at ? "Jusqu'au " + dshort(L.opus_week.resets_at) : "") : ""}
    <a class="link use-more" href="#/limites">Toutes les limites</a></section>`;
}

export async function openContextSheet({ session, model, onChange, usage } = {}) {
  let v; try { v = await cb.context(session, model, undefined, !!session); } catch (e) { toast(e.message, { kind: "err" }); return; }
  const body = el(`<div class="cb-ctx">${usage ? usageBlock(usage) + `<h3 class="use-h">Fenêtre de contexte de ce fil</h3>` : ""}${session ? gauge(v) : `<p class="note">Réglage par défaut pour les nouvelles conversations.</p>`}
    <div class="cb-ctx-opts" role="radiogroup" aria-label="Taille de la fenêtre">${v.options.map((o) => `<button type="button" role="radio" class="cb-ctx-o ${String(v.setting) === String(o.value) ? "on" : ""}" aria-checked="${String(v.setting) === String(o.value)}" data-v="${esc(o.value)}"><b>${esc(o.label)}</b><small>${esc(o.desc || (o.compacts_at ? "compacte vers " + fmtTok(o.compacts_at) : ""))}</small></button>`).join("")}</div>
    ${v.suggestion ? `<div class="cb-sugg card">${icon("wand")}<div><b>Suggestion : ${esc(v.suggestion.label)}</b><small>${esc(v.suggestion.why)}</small></div><button class="btn small" data-v="${esc(v.suggestion.value)}">Appliquer</button></div>` : ""}
    ${v.one_m_variant ? `<p class="note">${esc(v.one_m_variant.model)} : ${v.one_m_variant.included ? "inclus dans votre abonnement" : "payé en crédits d'usage sur votre abonnement"}.</p>` : ""}
    ${session ? `<button class="btn ghost wide" id="cb-compact">${icon("layers")}<span>Compacter maintenant (/compact)</span></button>` : ""}
    <p class="note">${v.exact ? "Chiffres exacts lus par Claude Code pour ce fil." : v.exact_error ? "Valeurs exactes indisponibles (" + esc(v.exact_error) + ") : jauge calculée sur l'historique local." : "Auto = réglage par défaut de Claude Code pour ce modèle."} Plus grand garde plus de détails mais consomme plus de votre limite.</p></div>`);
  paintGauge(body); $$("[data-w]", body).forEach((e) => { e.style.width = e.dataset.w + "%"; });
  const sh = sheet({ title: usage ? "Forfait et contexte" : "Fenêtre de contexte", sub: v.how ? `Modèle : ${v.how}` : "", body });
  const lm = body.querySelector(".use-more"); if (lm) lm.addEventListener("click", () => sh.close());
  body.querySelectorAll("[data-v]").forEach((b) => (b.onclick = async () => {
    try { const r = await cb.setContext(session || null, b.dataset.v, model); haptic(8); toast(`Contexte : ${r.label}`); sh.close(); onChange && onChange(r); } catch (e) { toast(e.message, { kind: "err" }); }
  }));
  const c = $("#cb-compact", body); if (c) c.onclick = () => { sh.close(); onChange && onChange({ compact: true }); };
}

export async function render(root, { setBar }) {
  setBar({ title: "Contexte", eyebrow: "ClaudyBot", back: true, actions: false, tabbar: false });
  root.innerHTML = `<div class="scroll cb-page"><header class="cb-hero"><div class="cb-geo" aria-hidden="true"><i class="c1"></i><i class="c2"></i><i class="c3"></i></div>
    <p class="eyebrow">Comme dans Claude</p><h1 class="display">Fenêtre de contexte</h1><p class="lede">Choisissez combien de conversation Claude garde avant de résumer. Par fil depuis la conversation, ou par défaut ici.</p></header>
    <button class="btn primary wide" id="cb-def">${icon("sliders")}<span>Régler le défaut</span></button></div>`;
  $("#cb-def", root).onclick = () => openContextSheet({ model: "sonnet" });
}
