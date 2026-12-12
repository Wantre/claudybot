// Mode autonome (2.32) : lancer une mission (objectif, durée, Workaholic, budget), la suivre (bandeau dans la conversation,
// carte du Tableau, écran Missions), la mettre en pause, l'arrêter, lire le journal et le bilan.
import { cb } from "./claudy/api.js";
import { $, $$, el, esc, sheet, toast, haptic, confirmSheet } from "./ui.js";
import { icon } from "./icons.js";

const LIVE = new Set(["running", "paused"]);
export const live = (m) => !!m && LIVE.has(m.status);
const STATUS = { running: "En cours", paused: "En pause", done: "Terminée", stopped: "Arrêtée", limit: "Arrêtée : limite atteinte", failed: "Bloquée" };
const PHASE = { work: "Travail", verify: "Vérification", improve: "Amélioration" };
const KIND = { start: "bolt", turn: "chat", decision: "spark", phase: "layers", pause: "pause", resume: "play", stop: "stop", end: "check", quota: "clock", recover: "refresh", time: "clock" };
const money = (n) => (Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
const hm = (secs) => { const m = Math.max(0, Math.round(secs / 60)); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${m} min`; };
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 90 ? "à l'instant" : s < 5400 ? `il y a ${Math.round(s / 60)} min` : s < 129600 ? `il y a ${Math.round(s / 3600)} h` : new Date(iso).toLocaleDateString(); };

/** Une phrase pour dire où en est la mission. */
export function summary(m) {
  if (m.status === "running") return `${PHASE[m.phase] || "Travail"} · tour ${m.turns + 1}${m.left != null ? " · reste " + hm(m.left) : ""}${m.spent ? " · " + money(m.spent) : ""}`;
  if (m.status === "paused") return `En pause · ${m.turns} ${m.turns > 1 ? "tours faits" : "tour fait"}${m.left != null ? " · reste " + hm(m.left) : ""}`;
  return `${STATUS[m.status] || m.status}${m.note ? " : " + m.note : ""}`;
}

async function act(m, op, extra, onChange) {
  haptic(8);
  try { const r = await cb.missionDo(m.id, op, extra); onChange && onChange(r); return r; } catch (e) { toast(e.message, { kind: "err" }); return null; }
}

/** Feuille « Nouvelle mission ». goal : texte déjà écrit dans le champ de la conversation. */
export function startSheet({ cwd, session, goal = "", onStarted } = {}) {
  const proj = (cwd || "").split(/[\\/]/).filter(Boolean).pop() || "";
  const body = el(`<form class="form msn-form">
    <label class="fld"><span>Objectif</span><textarea name="goal" rows="5" maxlength="6000" required placeholder="Par exemple : refaire l'écran des réglages et vérifier qu'il marche sur téléphone"></textarea></label>
    <div class="fld"><span>Durée au plus</span><div class="seg small msn-hours" role="radiogroup" aria-label="Durée au plus">${[1, 2, 4, 8, 12, 24].map((h) => `<button type="button" role="radio" data-h="${h}" aria-checked="false">${h} h</button>`).join("")}</div></div>
    <label class="mj-auto"><input type="checkbox" name="workaholic"><span><b>Workaholic</b><small>Quand l'objectif est atteint et vérifié, Claude continue à améliorer (tests, solidité, vitesse, clarté…) jusqu'à la fin du temps choisi.</small></span></label>
    <label class="fld"><span>Budget en $ (facultatif)</span><input name="budget" inputmode="decimal" placeholder="Par exemple 5"></label>
    <p class="note">Claude enchaîne les tours tout seul, puis vérifie son travail point par point. Il tranche lui-même ses questions et note ses choix. Une autorisation restée sans réponse n'est pas faite : elle reste dans « À décider ». Vous pouvez mettre en pause ou arrêter à tout moment.</p>
    <button class="btn primary block" type="submit">${icon("bolt")}Lancer la mission</button></form>`);
  const g = $("[name=goal]", body); g.value = goal;
  let hours = 2;
  const mark = () => $$("[data-h]", body).forEach((b) => { const on = +b.dataset.h === hours; b.setAttribute("aria-checked", String(on)); b.classList.toggle("on", on); });
  $$("[data-h]", body).forEach((b) => (b.onclick = () => { hours = +b.dataset.h; haptic(6); mark(); }));
  $("[name=workaholic]", body).onchange = (e) => { if (e.target.checked && hours < 8) { hours = 8; mark(); } };
  mark();
  const sh = sheet({ title: "Mission autonome", sub: proj, body });
  body.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("button[type=submit]", body); btn.disabled = true;
    try {
      const m = await cb.missionStart({ goal: g.value.trim(), cwd, session, hours, workaholic: $("[name=workaholic]", body).checked, budget: $("[name=budget]", body).value.replace(",", ".").trim() || undefined });
      sh.close(); haptic([8, 30, 8]); toast("Mission lancée.");
      onStarted && onStarted(m);
    } catch (err) { toast(err.message, { kind: "err" }); btn.disabled = false; }
  };
  setTimeout(() => g.focus(), 80);
}

/** Feuille de suivi : état, commandes, bilan et journal. */
export async function detailSheet(id, { onChange } = {}) {
  let m;
  try { m = await cb.mission(id); } catch (e) { toast(e.message, { kind: "err" }); return; }
  const body = el(`<div class="msn-detail"></div>`);
  const sh = sheet({ title: m.title || "Mission", sub: summary(m), body });
  const paint = () => {
    const done = !live(m);
    body.innerHTML = `<p class="msn-goal">${esc(m.goal)}</p>
      <div class="msn-stats"><span class="tag ${m.status === "running" ? "ok" : m.status === "paused" ? "warn" : m.status === "done" ? "ok" : "err"}">${esc(STATUS[m.status] || m.status)}</span>
        <span class="tag">${esc(PHASE[m.phase] || "")}</span>${m.workaholic ? `<span class="tag">Workaholic</span>` : ""}
        <span class="tag">${m.turns} ${m.turns > 1 ? "tours" : "tour"}</span>${m.spent ? `<span class="tag">${esc(money(m.spent))}${m.budget ? " / " + esc(money(m.budget)) : ""}</span>` : ""}
        ${m.left != null && live(m) ? `<span class="tag">reste ${esc(hm(m.left))}</span>` : ""}</div>
      ${m.final ? `<section class="msn-final"><h3>Bilan</h3><div class="msn-final-t">${esc(m.final)}</div></section>` : ""}
      <div class="art-acts">
        ${m.status === "running" ? `<button type="button" class="btn small" data-op="pause">${icon("pause")}Mettre en pause</button>` : ""}
        ${m.status === "paused" ? `<button type="button" class="btn small primary" data-op="resume">${icon("play")}Reprendre</button>` : ""}
        ${live(m) ? `<button type="button" class="btn small danger" data-op="stop">${icon("stop")}Arrêter</button>` : ""}
        ${m.status === "done" || m.status === "limit" || live(m) ? `<button type="button" class="btn small ghost" data-op="more">${icon("clock")}1 h de plus</button>` : ""}
        ${m.session ? `<a class="btn small ghost" href="#/chat/${encodeURIComponent(m.session)}" data-go>${icon("chat")}Ouvrir la conversation</a>` : ""}
        ${done ? `<button type="button" class="btn small ghost" data-op="forget">${icon("trash")}Oublier</button>` : ""}</div>
      <h3 class="msn-h">Journal</h3>
      <ol class="msn-log">${(m.journal || []).slice().reverse().map((j) => `<li class="k-${esc(j.kind)}"><span class="msn-ic">${icon(KIND[j.kind] || "dots")}</span><span class="msn-tx">${esc(j.text)}<small>${esc(ago(j.ts))}${j.tools ? " · " + j.tools + (j.tools > 1 ? " outils" : " outil") : ""}</small></span></li>`).join("") || `<li class="note">Rien pour l'instant.</li>`}</ol>`;
    $$("[data-op]", body).forEach((b) => (b.onclick = async () => {
      const op = b.dataset.op;
      if (op === "stop" && !(await confirmSheet({ title: "Arrêter la mission ?", text: "Le tour en cours est interrompu et rien ne repart ensuite. Ce qui est déjà fait reste.", ok: "Arrêter", danger: true }))) return;
      const r = await act(m, op, op === "more" ? { hours: 1 } : undefined, onChange);
      if (!r) return;
      if (op === "forget") { sh.close(); return; }
      m = r; paint();
    }));
    $("[data-go]", body)?.addEventListener("click", () => sh.close());
  };
  paint();
}

/** Bandeau dans la conversation : suit la mission de cette conversation (sondage doux). Rend { refresh, stop, el }. */
export function missionBar(getSid, { onOpen, onChange } = {}) {
  const box = el(`<div class="msn-bar" role="status" aria-live="polite" hidden></div>`);
  const KEY = "cbr.msn.seen";
  let timer = 0, cur = null, off = false;
  const seen = () => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } };
  const paint = () => {
    onChange && onChange(cur);
    if (!cur || (!live(cur) && seen().includes(cur.id + ":" + cur.status))) { box.hidden = true; return; }
    box.hidden = false; box.dataset.st = cur.status;
    box.innerHTML = `<span class="msn-orb" aria-hidden="true">${icon(live(cur) ? "bolt" : cur.status === "done" ? "check" : "alert")}</span>
      <button type="button" class="msn-txt" data-open><b>${live(cur) ? "Mission autonome" : esc(STATUS[cur.status] || "Mission")}</b><small>${esc(summary(cur))}</small></button>
      ${cur.status === "running" ? `<button type="button" class="icon-btn" data-pause aria-label="Mettre en pause">${icon("pause")}</button>` : ""}
      ${cur.status === "paused" ? `<button type="button" class="icon-btn" data-resume aria-label="Reprendre">${icon("play")}</button>` : ""}
      ${live(cur) ? "" : `<button type="button" class="icon-btn" data-hide aria-label="Masquer">${icon("x")}</button>`}`;
    $("[data-open]", box).onclick = () => (onOpen ? onOpen(cur) : detailSheet(cur.id, { onChange: refresh }));
    const pz = $("[data-pause]", box); if (pz) pz.onclick = () => act(cur, "pause", undefined, (r) => { cur = r; paint(); });
    const rs = $("[data-resume]", box); if (rs) rs.onclick = () => act(cur, "resume", undefined, (r) => { cur = r; paint(); });
    const hd = $("[data-hide]", box); if (hd) hd.onclick = () => { localStorage.setItem(KEY, JSON.stringify([...seen().slice(-30), cur.id + ":" + cur.status])); paint(); };
  };
  async function refresh() {
    const sid = getSid();
    if (off || !sid) return;
    try {
      const d = await cb.missions(sid);
      const list = d.missions || [];
      cur = list.find(live) || list[list.length - 1] || null;
      if (cur && !live(cur) && Date.now() - Date.parse(cur.ended || cur.created) > 2 * 86400e3) cur = null;
      paint();
    } catch { /* hors ligne : on garde ce qu'on sait */ }
  }
  const loop = () => { clearTimeout(timer); if (off) return; timer = setTimeout(async () => { if (document.visibilityState === "visible") await refresh(); loop(); }, live(cur) ? 6000 : 20000); };
  refresh().then(loop);
  return { el: box, refresh, stop() { off = true; clearTimeout(timer); box.remove(); }, get current() { return cur; } };
}

/** Une ligne de mission pour le Tableau et l'écran Missions. */
export function row(m, { onChange } = {}) {
  const li = el(`<li><button type="button" class="msn-row" data-st="${esc(m.status)}"><span class="msn-ic">${icon(live(m) ? "bolt" : m.status === "done" ? "check" : "alert")}</span>
    <span class="msn-tx"><b></b><small></small></span>${icon("chev")}</button></li>`);
  $("b", li).textContent = m.title || m.goal.slice(0, 60);
  $("small", li).textContent = summary(m);
  $("button", li).onclick = () => detailSheet(m.id, { onChange });
  return li;
}

/** Après le lancement : la mission part dans la conversation ; on y va dès que le PC en connaît l'identifiant. */
export async function openStarted(m) {
  let cur = m;
  for (let i = 0; i < 20 && !cur.session; i++) { await new Promise((r) => setTimeout(r, 1500)); try { cur = await cb.mission(m.id); } catch { break; } }
  location.hash = cur.session ? "#/chat/" + encodeURIComponent(cur.session) : "#/missions";
}
