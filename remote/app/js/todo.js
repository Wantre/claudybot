// Panneau « À faire » (2.33) : la liste des tâches de Claude, posée au-dessus du champ de message comme dans Cursor.
// Réduit : la tâche en cours, « 3/7 » et une barre. Agrandi : toutes les tâches, et « Ouvrir dans les artefacts ».
import { $, el, esc, haptic, toast } from "./ui.js";
import { icon } from "./icons.js";
import { cb } from "./claudy/api.js";
import { openArtefact } from "./artifacts.js";
import { locale, t } from "./i18n.js";

export const PLAN_TOOLS = new Set(["mcp__cbremote__plan_update", "mcp__ccd_turn__update_plan", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);
const KEY = "cbr.todo", PHASE = { work: "Travail", verify: "Vérification", improve: "Amélioration" };
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } };
const keep = (sid, v) => { const d = load(); delete d[sid]; d[sid] = { ...(d[sid] || {}), ...v }; const ks = Object.keys(d); ks.slice(0, Math.max(0, ks.length - 120)).forEach((k) => delete d[k]); try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* quota */ } };

/** sid() : conversation ; running() : un tour travaille ; since(ts) : messages de Monsieur écrits après cette date. */
export function todoPanel({ sid, running, since }) {
  const box = el(`<section class="todo" aria-label="À faire" hidden>
    <button type="button" class="todo-h" aria-expanded="false"><span class="todo-ic" aria-hidden="true"></span>
      <span class="todo-tx"><small></small><b data-nt></b></span><span class="todo-n mono"></span>${icon("down", "chev")}</button>
    <div class="todo-bar" role="progressbar" aria-label="Avancement" aria-valuemin="0"><i></i></div>
    <div class="todo-more" hidden><ol></ol><div class="todo-acts"><button type="button" class="btn small" data-page>${icon("layers")}<span>Ouvrir dans les artefacts</span></button>
      <button type="button" class="btn small ghost" data-hide>Masquer</button></div></div></section>`);
  let plan = null, mission = null, open = false, pref = null;
  const state = () => (sid() && load()[sid()]) || {};
  const sig = () => (plan ? `${plan.ts}|${plan.done}/${plan.total}` : "");
  const visible = () => {
    if (!plan || (!plan.total && !plan.written)) return false;
    if (state().hide === sig()) return false;
    const later = since(plan.ts), over = plan.total && plan.done >= plan.total;
    return running() ? true : over ? later < 1 : later < 3;   // finie et suivie d'une autre demande, ou oubliée depuis trois messages : elle s'efface
  };
  function paint() {
    box.hidden = !visible(); if (box.hidden) return;
    open = pref ?? !!state().open;
    const its = plan.items, cur = its.find((x) => x.st === "doing") || its.find((x) => x.st === "todo"), over = plan.total && plan.done >= plan.total, on = running();
    box.dataset.st = over ? "done" : on ? "run" : "wait"; box.classList.toggle("open", open);
    $(".todo-ic", box).innerHTML = icon(over ? "check" : plan.total ? "layers" : "file");
    $(".todo-tx small", box).textContent = mission ? `Mission · ${PHASE[mission.phase] || "Travail"}` : over ? "Terminé" : !plan.total ? "Plan rédigé" : on ? "En cours" : "En pause";
    $(".todo-tx b", box).textContent = t(over || !cur ? plan.title || (over ? "Toutes les tâches sont faites" : "Plan de travail") : (on && cur.now) || cur.text);
    $(".todo-n", box).textContent = plan.total ? `${plan.done}/${plan.total}` : "";
    const bar = $(".todo-bar", box); bar.hidden = !plan.total; bar.setAttribute("aria-valuemax", plan.total); bar.setAttribute("aria-valuenow", plan.done);
    $("i", bar).style.width = plan.total ? Math.max(3, Math.round((100 * plan.done) / plan.total)) + "%" : "0";
    const h = $(".todo-h", box); h.setAttribute("aria-expanded", String(open)); h.setAttribute("aria-label", open ? "Réduire la liste des tâches" : "Agrandir la liste des tâches");
    $(".todo-more", box).hidden = !open;
    if (!open) return;
    const ol = $("ol", box), top = ol.scrollTop;
    ol.innerHTML = its.map((x) => `<li data-st="${x.st}"${x === cur && !over ? ' aria-current="step"' : ""}><span class="todo-b" aria-hidden="true">${x.st === "done" ? icon("check") : x.st === "skip" ? icon("x") : ""}</span><span class="todo-t" data-nt>${esc(x.text)}</span><span class="sr-only">${{ done: "fait", doing: "en cours", todo: "à faire", skip: "abandonné" }[x.st]}</span></li>`).join("");
    ol.hidden = !its.length; ol.scrollTop = top;
    const c = $("[aria-current]", ol); if (c && sig() !== paint.last) ol.scrollTop = Math.max(0, c.offsetTop - ol.clientHeight / 2 + c.offsetHeight / 2);
    paint.last = sig();
  }
  $(".todo-h", box).onclick = () => { pref = !open; haptic(6); if (sid()) keep(sid(), { open: pref ? 1 : 0, hide: state().hide }); paint.last = ""; paint(); };
  $("[data-hide]", box).onclick = () => { haptic(6); if (sid()) keep(sid(), { open: 0, hide: sig() }); pref = false; paint(); };
  $("[data-page]", box).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true; haptic(8);
    try { openArtefact(await cb.planPage(sid(), locale().slice(0, 2))); } catch (err) { toast(err.message, { kind: "err" }); } finally { b.disabled = false; }
  };
  return {
    el: box, refresh: paint, get plan() { return plan; },
    set(p) { if (p === undefined) return; plan = p; paint(); },
    setMission(m) { mission = m && ["running", "paused"].includes(m.status) ? m : null; paint(); },
  };
}
