// Échanges entre agents (2.20) : qui a demandé quoi à qui, ce qui tourne encore, arrêter ou mettre en pause.
import { api } from "../api.js";
import { $, $$, esc, skeleton, toast, haptic, when } from "../ui.js";
import { icon } from "../icons.js";
import { md } from "../md.js";

const WHAT = { reply: "a demandé à", instructions: "a modifié les instructions de", create: "a créé" };

export async function render(root, { setBar }) {
  setBar({ title: "Échanges", eyebrow: "Entre agents", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll ex"><header class="page-head"><h1 class="display">Entre agents</h1>
    <p class="lede">Ce que vos agents se demandent entre eux, sur ce PC.</p></header><div id="ex">${skeleton(3, "card")}</div></div>`;
  let timer = 0, gone = false;
  const open = new Set();
  const paint = (d) => {
    const box = $("#ex", root);
    box.innerHTML = `<div class="set-card"><button type="button" class="set-row" role="switch" aria-checked="${d.paused}" data-pause><span class="set-ic">${icon("pause")}</span>
        <span class="set-main"><b>Mettre les échanges en pause</b><small>Les agents répondent seuls, sans en appeler d'autres</small></span><span class="switch ${d.paused ? "on" : ""}" aria-hidden="true"><i></i></span></button></div>
      ${d.running.length ? `<h2 class="group">En cours</h2><ul class="set-list">${d.running.map((r) => `<li class="set-row static"><span class="set-ic">${icon("route")}</span><span class="set-main"><b>${esc(r.from)} → ${esc(r.to)}</b><small>depuis ${r.secs} s</small></span>
        <button type="button" class="btn small danger" data-stop="${r.run}">Arrêter</button></li>`).join("")}</ul>` : ""}
      <h2 class="group">Historique</h2>${d.items.length ? `<ul class="ex-list">${d.items.map((x, i) => {
        const key = x.ts + i;
        return `<li class="card"><p class="ex-who"><b>${esc(x.from)}</b> ${WHAT[x.kind] || "→"} <b>${esc(x.to)}</b><small>${esc(when(x.ts))}${x.error ? " · en erreur" : ""}</small></p>
          ${x.asked ? `<p class="ex-asked">${esc(x.asked)}</p>` : ""}
          ${x.reply ? `<details data-k="${esc(key)}"${open.has(key) ? " open" : ""}><summary>Sa réponse</summary><div class="md">${md(x.reply)}</div></details>` : ""}
          ${x.session ? `<a class="ex-go" href="#/chat/${encodeURIComponent(x.session)}">Ouvrir la conversation</a>` : ""}</li>`;
      }).join("")}</ul>` : `<p class="note">Aucun échange pour l'instant. Écrivez @ dans une conversation pour faire appeler un agent.</p>`}`;
    $("[data-pause]", box).onclick = async () => { haptic(6); try { paint(await api.lab.exPause(!d.paused)); } catch (e) { toast(e.message, { kind: "err" }); } };
    $$("[data-stop]", box).forEach((b) => (b.onclick = async () => { haptic(10); try { paint(await api.lab.exStop(b.dataset.stop)); } catch (e) { toast(e.message, { kind: "err" }); } }));
    $$("details", box).forEach((x) => (x.ontoggle = () => (x.open ? open.add(x.dataset.k) : open.delete(x.dataset.k))));
  };
  const load = async () => {
    clearTimeout(timer);
    try {
      const d = await api.lab.exchanges();
      if (gone || !root.isConnected) return;
      paint(d);
      if (d.running.length) timer = setTimeout(load, 5000);
    } catch (e) { $("#ex", root).innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; }
  };
  await load();
  return { leave: () => { gone = true; clearTimeout(timer); } };
}
