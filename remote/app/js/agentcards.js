// 2.31 : agents que Claude lance pour avancer en parallèle (outil Agent) — une carte par agent, regroupées quand ils partent
// ensemble : « Agent en cours », puis « Agent exécuté · durée · outils ». Au toucher : ses étapes, son compte rendu, l'arrêter lui seul.
import { api } from "./api.js";
import { $, el, esc, sheet, toast, haptic } from "./ui.js";
import { icon } from "./icons.js";
import { md } from "./md.js";
import { item } from "./media.js";
import { shotStrip } from "./shots.js";
import { sessImgURL } from "./api.js";

export const AGENT_TOOLS = new Set(["Agent", "Task"]);
const STATE = { run: "Agent en cours", ok: "Agent exécuté", stop: "Agent arrêté", err: "Agent en échec", lost: "Agent interrompu" };
const ICON = { run: "agent", ok: "check", stop: "stop", err: "alert", lost: "alert" };
const TYPE = { "general-purpose": "", claude: "", agent: "", Explore: "Exploration", Plan: "Préparation", "web-fetch": "Lecture web" };
const ENDED = { completed: "ok", done: "ok", stopped: "stop", killed: "stop", cancelled: "stop", failed: "err", error: "err" };

export function duration(ms) {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60 ? (s % 60) + " s" : ""}`.trim() : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
const tools = (n) => (n ? `${n} outil${n > 1 ? "s" : ""}` : "");
const typeName = (t) => (t in TYPE ? TYPE[t] : String(t || "").split(":").pop());

/** host() : le tour affiché ; endGrp() : ferme le groupe d'outils ; verb(outil) : son nom lisible ; run()/sid() : tour et conversation en cours. */
export function agentDeck({ host, endGrp, verb, run, sid }) {
  const all = new Map();
  let box = null, timer = 0, open = null;

  const lastShown = (h) => { let x = h.lastElementChild; while (x && (x.hidden || x.matches(".workbar, .typing"))) x = x.previousElementSibling; return x; };
  function boxFor() {
    const h = host();
    if (box && box.isConnected && box.parentNode === h && lastShown(h) === box) return box;
    endGrp();
    box = el(`<section class="agx" aria-label="Agents lancés par Claude"><header class="agx-head" hidden>${icon("layers")}<b></b><small></small></header><div class="agx-list"></div></section>`);
    h.append(box); return box;
  }
  const line = (a) => {
    const seen = a.imgs.length ? `${a.imgs.length} image${a.imgs.length > 1 ? "s" : ""}` : "";
    if (a.state === "run") return [STATE.run, a.last || typeName(a.name)].filter(Boolean).join(" · ");
    return [STATE[a.state], a.ms ? duration(a.ms) : "", tools(a.tools), seen].filter(Boolean).join(" · ");
  };
  function paint(a) {
    const c = a.card; c.dataset.state = a.state;
    if (a.icon !== a.state) { a.icon = a.state; $(".agc-ic", c).innerHTML = icon(ICON[a.state]); }
    $("b", c).textContent = a.desc || "Agent"; $("small", c).textContent = line(a);
    $(".agc-t", c).textContent = a.state === "run" && a.at ? duration(Date.now() - a.at) : "";
    const bx = c.closest(".agx"), its = [...all.values()].filter((x) => x.card.closest(".agx") === bx), on = its.filter((x) => x.state === "run").length;
    const head = $(".agx-head", bx); head.hidden = its.length < 2;
    $("b", head).textContent = `${its.length} agents en parallèle`;
    $("small", head).textContent = on ? `${on} en cours` : "Tous terminés";
    if (open && open.a === a) open.paint();
    clock();
  }
  function clock() {
    const on = [...all.values()].some((x) => x.state === "run");
    if (on && !timer) timer = setInterval(() => {
      const live = [...all.values()].filter((x) => x.state === "run" && x.card.isConnected);
      if (!live.length) { clearInterval(timer); timer = 0; return; }
      live.forEach((a) => { if (a.at) $(".agc-t", a.card).textContent = duration(Date.now() - a.at); });
    }, 1000);
    if (!on && timer) { clearInterval(timer); timer = 0; }
  }
  function get(id, make = true) {
    let a = all.get(id);
    if (a && a.card.isConnected) return a;
    if (!make) return null;
    const card = el(`<button type="button" class="agc" data-state="run"><span class="agc-ic" aria-hidden="true"></span><span class="agc-txt"><b></b><small></small></span><span class="agc-t mono" aria-hidden="true"></span>${icon("chev")}</button>`);
    a = { id, card, state: "run", desc: "", name: "", prompt: "", steps: [], imgs: [], result: "", tools: 0, tokens: 0, ms: 0, at: 0, task: null, live: false, ...(a ? { steps: a.steps } : {}) };
    card.onclick = () => detail(a);
    all.set(id, a); $(".agx-list", boxFor()).append(card);
    return a;
  }
  /** Outil Agent vu dans le fil (en direct ou dans l'historique). */
  function add(id, input, { live = false, ts = null } = {}) {
    const i = typeof input === "string" ? (() => { try { return JSON.parse(input); } catch { return {}; } })() : input || {};
    const a = get(id); a.desc = i.description || a.desc; a.name = i.subagent_type || a.name; a.prompt = i.prompt || a.prompt;
    a.live = live; a.at = a.at || (live ? Date.now() : ts ? +new Date(ts) : 0); paint(a);
    return a;
  }
  const start = (ev) => { const a = get(ev.id); Object.assign(a, { task: ev.task, desc: ev.desc || a.desc, name: ev.name || a.name, prompt: ev.prompt || a.prompt, at: ev.at || a.at || Date.now(), live: true, depth: ev.depth || 1 }); paint(a); };
  const step = (ev) => {
    const a = get(ev.id, false); if (!a) return;
    a.steps.push({ tool: ev.tool, text: ev.text }); if (a.steps.length > 400) a.steps.shift();
    if (ev.tool) a.last = `${verb(ev.tool)} ${ev.text || ""}`.trim().slice(0, 90);
    paint(a);
  };
  /** Image que l'agent vient de regarder (2.33) : dans son détail, jamais mêlée au fil. */
  const img = (ev) => { const a = get(ev.id, false); if (!a) return; a.imgs.push(...(ev.imgs || [])); if (a.imgs.length > 40) a.imgs.splice(0, a.imgs.length - 40); paint(a); };
  const progress = (ev) => { const a = get(ev.id, false); if (!a) return; a.tools = ev.tools ?? a.tools; a.tokens = ev.tokens ?? a.tokens; a.ms = ev.ms ?? a.ms; paint(a); };
  function end(ev) {
    const a = get(ev.id, false); if (!a) return;
    a.state = ENDED[ev.status] || "ok"; a.result = ev.result || a.result;
    a.tools = ev.tools ?? a.tools; a.tokens = ev.tokens ?? a.tokens; a.ms = ev.ms || a.ms || (a.live && a.at ? Date.now() - a.at : 0); paint(a);
  }
  /** Résultat de l'outil : « lancé en arrière-plan » (la carte reste en cours) ou le travail déjà rendu. */
  function result(id, text, meta = {}) {
    const a = get(id, false); if (!a) return false;
    const launched = meta.agent === "launched" || (!meta.agent && /^Async agent launched/.test(text || ""));
    if (!launched && a.state === "run") end({ id, status: meta.agent === "failed" || /^(Refusé|Error|Erreur|error:|<tool_use_error>)/i.test(text || "") ? "failed" : "completed", result: text, tools: meta.tools, tokens: meta.tokens, ms: meta.ms });
    return true;
  }
  /** Plus aucun tour : un agent resté « en cours » ne travaille plus. */
  const settle = (state = "lost") => { for (const a of all.values()) if (a.state === "run" && a.card.isConnected) { a.state = state; if (a.live && a.at) a.ms = a.ms || Date.now() - a.at; paint(a); } };

  function detail(a) {
    haptic(6);
    const b = el(`<div class="agd2"><p class="agd2-st"></p><div class="agd2-act"></div><div class="md agd2-res" hidden></div>
      <section class="agd2-imgs" hidden><h3>Images regardées</h3></section>
      <section class="agd2-steps" hidden><h3>Étapes</h3><ol></ol></section>
      <details class="agd2-ask" hidden><summary>Consigne donnée par Claude</summary><p></p></details></div>`);
    const s = sheet({ title: a.desc || "Agent", sub: typeName(a.name), body: b, onClose: () => { open = null; } });
    let strip = null, shown = 0;
    const paintSheet = () => {
      if (a.imgs.length > shown) {
        if (!strip) { strip = shotStrip(); $(".agd2-imgs", b).append(strip.el); $(".agd2-imgs", b).hidden = false; }
        strip.add(a.imgs.slice(shown).map((x, k) => item({ url: sessImgURL(sid(), x.ref), name: `image-${shown + k + 1}.png`, dims: x.dims }))); shown = a.imgs.length;
      }
      $(".agd2-st", b).textContent = [line(a), a.tokens ? `${Math.round(a.tokens / 100) / 10} k jetons` : ""].filter(Boolean).join(" · ");
      const act = $(".agd2-act", b), can = a.state === "run" && a.live && a.task && run();
      if (can && !act.firstChild) {
        const st = el(`<button type="button" class="btn ghost danger-t">${icon("stop")}Arrêter cet agent</button>`);
        st.onclick = async () => {
          st.disabled = true; haptic(10);
          const r = await api.agentStop(run(), a.task).catch((e) => ({ ok: false, error: e.message }));
          toast(r.ok ? "Arrêt demandé : Claude et les autres agents continuent." : r.error || "Cet agent ne peut plus être arrêté.", r.ok ? {} : { kind: "err" }); if (!r.ok) st.disabled = false;
        };
        act.append(st);
      } else if (!can) act.textContent = "";
      const res = $(".agd2-res", b); res.hidden = !a.result || a.state === "run"; if (!res.hidden) res.innerHTML = md(a.result);
      const ol = $(".agd2-steps ol", b), steps = a.steps.slice(-200); $(".agd2-steps", b).hidden = !steps.length;
      ol.innerHTML = steps.map((x) => `<li${x.tool ? "" : ` class="said"`}>${x.tool ? `<b>${esc(verb(x.tool))}</b> <span class="mono">${esc(x.text || "")}</span>` : `<span class="md">${esc(x.text || "")}</span>`}</li>`).join("");
      const ask = $(".agd2-ask", b); ask.hidden = !a.prompt; $("p", ask).textContent = a.prompt || "";
    };
    open = { a, paint: paintSheet, sheet: s }; paintSheet();
    if (sid() && a.state !== "run") api.agentDetail(sid(), a.id).then((d) => {   // étapes complètes, lues dans le journal de l'agent
      if (!open || open.a !== a) return;
      if (d.steps?.length) a.steps = d.steps; if (d.imgs?.length > a.imgs.length) a.imgs = [...a.imgs, ...d.imgs.slice(a.imgs.length)]; if (d.prompt) a.prompt = d.prompt; if (!a.name && d.name) a.name = d.name; paintSheet();
    }).catch(() => {});
  }
  return { add, start, step, img, progress, end, result, settle, has: (id) => all.has(id), running: () => [...all.values()].filter((x) => x.state === "run" && x.card.isConnected).length, stop: () => { clearInterval(timer); timer = 0; } };
}

/** Ce que dit la barre de travail quand Claude a répondu mais que le travail continue derrière. */
export function idleText(tasks) {
  const ag = (tasks || []).filter((x) => x.agent).length;
  if (ag) return ag > 1 ? `${ag} agents au travail` : "1 agent au travail";
  return (tasks || []).length ? "Commande en arrière-plan" : "Claude termine";
}
