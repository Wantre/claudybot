// 2.28 : messages « plus tard » — en file derrière une réponse, programmés, ou retenus par le quota.
// C'est le PC qui les envoie ; tant qu'ils ne sont pas partis, on peut les modifier ou les supprimer.
import { api } from "./api.js";
import { locale } from "./i18n.js";
import { $, $$, el, esc, sheet, toast, haptic } from "./ui.js";
import { icon } from "./icons.js";

export const dayHour = (iso) => new Date(iso).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const isOpen = (x) => x.status === "waiting" || x.status === "paused" || x.status === "failed";

/** Aujourd'hui : l'heure seule ; cette semaine : le jour et l'heure ; plus loin : la date. */
export function shortWhen(iso) {
  const d = new Date(iso), days = (d - new Date()) / 86400e3;
  const opts = d.toDateString() === new Date().toDateString() ? {} : days < 6 ? { weekday: "short" } : { day: "numeric", month: "short" };
  return d.toLocaleString(locale(), { ...opts, hour: "2-digit", minute: "2-digit" });
}

/** Quand ce message partira, en quelques mots. */
export function whenText(x) {
  if (x.status === "failed") return `Échec : ${x.error || "envoi refusé"}`;
  if (x.status === "paused") return `En pause : ${x.note || "à relancer"}`;
  if (x.when === "turn") return "Après ce tour";
  if (x.when === "quota") return `Quota atteint, repart : ${shortWhen(x.at)}`;
  return `Programmé : ${shortWhen(x.at)}`;
}

const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function presets() {
  const now = new Date(), at = (days, h) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d; };
  const list = [["Dans 1 h", new Date(now.getTime() + 3600e3)], ["Dans 3 h", new Date(now.getTime() + 3 * 3600e3)]];
  if (now.getHours() < 19) list.push(["Ce soir à 20 h", at(0, 20)]);
  list.push(["Demain à 8 h", at(1, 8)]);
  return list;
}

/** Appui long sur « Envoyer » : choisir quand le message partira. onPick({when, at}). */
export async function laterSheet({ running, onPick }) {
  const body = el(`<div class="later">
    <button type="button" class="later-opt" data-w="now" ${running ? "" : "hidden"}>${icon("bolt")}<span><b>Maintenant, sans arrêter Claude</b><small>Claude le reçoit tout de suite et continue ce qu'il fait</small></span></button>
    <button type="button" class="later-opt" data-w="turn" ${running ? "autofocus" : "disabled"}>${icon("clock")}<span><b>Après la réponse en cours</b><small>${running ? "Le message part dès que Claude a terminé" : "Aucune réponse en cours"}</small></span></button>
    <button type="button" class="later-opt" data-w="quota" hidden>${icon("gauge")}<span><b>À la réinitialisation du quota</b><small></small></span></button>
    <fieldset class="later-at"><legend>Programmer l'envoi</legend>
      <div class="later-quick">${presets().map(([label, d], i) => `<button type="button" class="chip" ${!i && !running ? "autofocus" : ""} data-at="${d.toISOString()}">${esc(label)}</button>`).join("")}</div>
      <form class="later-form"><label class="sr-only" for="later-when">Date et heure d'envoi</label>
        <input id="later-when" class="input" type="datetime-local" required min="${local(new Date())}" value="${local(new Date(Date.now() + 3600e3))}">
        <button type="submit" class="btn primary">Programmer</button></form>
    </fieldset>
    <p class="note"><span>Le PC envoie le message, même application fermée. Il doit rester allumé.</span></p></div>`);
  const sh = sheet({ title: "Envoyer plus tard", body });
  const pick = (when, at) => { haptic(10); sh.close(); onPick({ when, at }); };
  $("[data-w=now]", body).onclick = () => pick("now");
  $("[data-w=turn]", body).onclick = () => pick("turn");
  $$("[data-at]", body).forEach((b) => (b.onclick = () => pick("at", b.dataset.at)));
  $("form", body).onsubmit = (e) => {
    e.preventDefault();
    const d = new Date($("#later-when", body).value);
    if (!(d.getTime() > Date.now())) return toast("Choisissez une heure à venir.", { kind: "err" });
    pick("at", d.toISOString());
  };
  const q = await api.queue().catch(() => null);
  if (q?.next_reset) {
    const b = $("[data-w=quota]", body);
    b.hidden = false; $("small", b).textContent = `Vers ${dayHour(q.next_reset)}`;
    b.onclick = () => pick("quota", q.next_reset);
  }
}

/** Ce que dit la pastille après « Envoyer maintenant » : dans le tour en cours, ou parti à la suite. */
const sentText = (r) => (r && r.injected ? "Envoyé dans le tour en cours." : "Envoi demandé.");

/** Modifier, envoyer tout de suite ou supprimer un message en attente. */
export function editSheet(item, { onChange, running = false }) {
  const resume = item.kind === "resume";
  const body = el(`<form class="form later-edit">
    <label class="lbl" for="later-text">Message</label>
    <textarea id="later-text" class="input" rows="5" ${resume ? "readonly" : ""}></textarea>
    ${item.files ? `<p class="note"><span>${item.files} pièce(s) jointe(s) partiront avec ce message.</span></p>` : ""}
    <label class="lbl" for="later-mode">Envoi</label>
    <select id="later-mode" class="input">
      <option value="">${esc(whenText(item))}</option>
      ${running ? `<option value="turn">Après la réponse en cours</option>` : ""}
      <option value="at">À une heure précise</option>
      <option value="quota">À la réinitialisation du quota</option></select>
    <input id="later-time" class="input" type="datetime-local" aria-label="Date et heure d'envoi" hidden>
    <button type="submit" class="btn primary block">Enregistrer</button>
    <div class="later-actions"><button type="button" class="btn ghost" data-a="now">Envoyer maintenant</button><button type="button" class="btn ghost" data-a="cancel">Supprimer</button></div></form>`);
  const text = $("#later-text", body), mode = $("#later-mode", body), time = $("#later-time", body);
  text.value = item.message || "";
  time.value = local(item.at && new Date(item.at) > new Date() ? new Date(item.at) : new Date(Date.now() + 3600e3));
  mode.onchange = () => { time.hidden = mode.value !== "at"; };
  const sh = sheet({ title: "Message en attente", sub: item.title || "", body });
  const act = async (b, done) => {
    try { const r = await api.queueAct(item.id, b); sh.close(); haptic(8); toast(typeof done === "function" ? done(r) : done); onChange?.(r.items); }
    catch (e) { toast(e.message, { kind: "err" }); onChange?.(); }
  };
  body.onsubmit = (e) => {
    e.preventDefault();
    const b = { action: "edit", message: resume ? undefined : text.value };
    if (mode.value) { b.when = mode.value; if (mode.value === "at") b.at = new Date(time.value).toISOString(); }
    act(b, "Message modifié.");
  };
  $("[data-a=now]", body).onclick = () => act({ action: "now" }, sentText);
  $("[data-a=cancel]", body).onclick = () => act({ action: "cancel" }, "Message supprimé.");
}

/** Une ligne de la file, au-dessus du champ de saisie. */
export function queueRow(item, { onChange, running }) {
  const row = el(`<div class="held-msg" data-id="${esc(item.id)}" data-status="${esc(item.status)}">
    <button type="button" class="held-open">${icon(item.status === "waiting" ? "clock" : "alert")}<span><small></small><span></span></span></button>
    ${item.status !== "waiting" ? `<button type="button" class="btn small ghost" data-a="now">Envoyer</button>` : item.when === "turn" && running() ? `<button type="button" class="btn small ghost" data-a="now">Maintenant</button>` : ""}
    <button type="button" class="icon-btn" data-a="cancel" aria-label="Supprimer ce message en attente">${icon("x")}</button></div>`);
  $(".held-open small", row).textContent = whenText(item);
  $(".held-open span span", row).textContent = item.message || "Pièce jointe";
  $(".held-open", row).setAttribute("aria-label", `Modifier le message en attente : ${(item.message || "").slice(0, 80)}`);
  $(".held-open", row).onclick = () => editSheet(item, { onChange, running: running() });
  $$("[data-a]", row).forEach((b) => (b.onclick = async () => {
    b.disabled = true; haptic(8);
    try { const r = await api.queueAct(item.id, { action: b.dataset.a }); toast(b.dataset.a === "now" ? sentText(r) : "Message supprimé."); onChange?.(r.items); }
    catch (e) { toast(e.message, { kind: "err" }); onChange?.(); }
  }));
  return row;
}
