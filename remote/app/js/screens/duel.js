// Duel de modèles (2.20) : la même question à deux modèles, côte à côte. Les deux sont en lecture seule.
import { api } from "../api.js";
import { $, $$, el, esc, toast, haptic, money } from "../ui.js";
import { icon } from "../icons.js";
import { md } from "../md.js";
import { MODEL_META } from "./common.js";

const MODELS = ["haiku", "sonnet", "opus", "fable"];

export async function render(root, { setBar }) {
  setBar({ title: "Duel", eyebrow: "Deux modèles", back: true, tabbar: false });
  const projects = await api.projects().catch(() => []);
  const options = (cur) => MODELS.map((m) => `<option value="${m}"${m === cur ? " selected" : ""}>${MODEL_META[m].name}</option>`).join("");
  root.innerHTML = `<div class="scroll du"><header class="page-head"><h1 class="display">Comparer deux réponses</h1>
    <p class="lede">Les deux modèles lisent mais ne modifient rien. La question compte deux fois sur votre forfait.</p></header>
    <form class="form card du-form">
      <textarea class="input" id="du-q" rows="3" maxlength="8000" required placeholder="Votre question" aria-label="Votre question"></textarea>
      <div class="du-pick"><label class="fld"><span>Premier</span><select class="input" id="du-a">${options("sonnet")}</select></label>
        <label class="fld"><span>Second</span><select class="input" id="du-b">${options("opus")}</select></label></div>
      <label class="fld"><span>Dossier qu'ils peuvent lire</span><select class="input" id="du-p"><option value="">Aucun : la question seule</option>
        ${projects.filter((p) => p.cwd).map((p) => `<option value="${esc(p.cwd)}">${esc(p.name || p.id)}</option>`).join("")}</select></label>
      <div class="sheet-acts"><button type="submit" class="btn primary">${icon("play")}Comparer</button></div></form>
    <div class="du-out" aria-live="polite"></div></div>`;
  let closers = [], runIds = [];
  const out = $(".du-out", root), form = $(".du-form", root);

  function pane(d, noProject) {
    const name = (MODEL_META[d.asked] || {}).name || d.asked;
    const box = el(`<section class="card du-pane"><header><span class="mdot ${(MODEL_META[d.asked] || {}).cls || ""}" aria-hidden="true"></span><b>${esc(name)}</b><small class="du-st">réfléchit…</small></header>
      <div class="md du-txt"></div><div class="du-perm"></div><footer></footer></section>`);
    const txt = $(".du-txt", box), st = $(".du-st", box);
    let done = [], live = "", raf = 0, sid = null;
    const paint = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; txt.innerHTML = md([...done, live].filter(Boolean).join("\n\n")); }); };
    closers.push(api.stream(d.run, (ev) => {
      if (ev.session_id) sid = ev.session_id;
      if (ev.t === "delta") { live += ev.text; st.textContent = "écrit…"; paint(); }
      else if (ev.t === "text") { done.push(ev.text); live = ""; paint(); }
      else if (ev.t === "tool") { if (live) { done.push(live); live = ""; } st.textContent = `lit (${ev.name})…`; }
      else if (ev.t === "perm") {
        const c = el(`<div class="du-ask"><p>${esc(name)} demande : ${esc(ev.tool)}</p><div class="row-btns"><button type="button" class="btn small ghost" data-d="deny">Refuser</button><button type="button" class="btn small primary" data-d="allow">Autoriser</button></div></div>`);
        $$("[data-d]", c).forEach((b) => (b.onclick = async () => { try { await api.decide(ev.id, b.dataset.d); c.remove(); } catch (e) { toast(e.message, { kind: "err" }); } }));
        $(".du-perm", box).append(c);
      } else if (ev.t === "error") done.push("**Erreur** : " + (ev.text || ""));
      else if (ev.t === "done") {
        if (live) { done.push(live); live = ""; }
        if (ev.is_error && ev.error && !done.length) done.push("**Erreur** : " + ev.error);
        if (!done.length && ev.result) done.push(ev.result);
        paint(); haptic(6);
        st.textContent = ev.cancelled ? "arrêté" : [ev.secs != null ? ev.secs + " s" : "", ev.cost != null ? money(ev.cost) : ""].filter(Boolean).join(" · ") || "terminé";
        if (sid) {
          const go = el(`<button type="button" class="btn small">${icon("chat")}Continuer avec ${esc(name)}</button>`);
          go.onclick = async () => { if (noProject) await api.ephKeep(sid).catch(() => {}); location.hash = "#/chat/" + encodeURIComponent(sid); };
          $("footer", box).append(go);
        }
      }
    }));
    return box;
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    const models = [$("#du-a", root).value, $("#du-b", root).value], message = $("#du-q", root).value.trim(), cwd = $("#du-p", root).value;
    if (!message) return;
    if (models[0] === models[1]) { toast("Choisissez deux modèles différents."); return; }
    const btn = $("button[type=submit]", form); btn.disabled = true;
    closers.forEach((c) => c()); closers = [];
    try {
      const r = await api.lab.duel({ message, models, cwd: cwd || undefined });
      runIds = r.duel.map((d) => d.run);
      out.replaceChildren(...r.duel.map((d) => pane(d, !cwd)));
      out.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (err) { toast(err.message, { kind: "err" }); }
    btn.disabled = false;
  };
  return { leave: () => closers.forEach((c) => c()) };
}
