// Missions autonomes (2.32) : toutes celles de ce PC, en cours puis terminées.
import { cb } from "../claudy/api.js";
import { $, el, skeleton, toast } from "../ui.js";
import { icon } from "../icons.js";
import { live, row, startSheet } from "../mission.js";

export async function render(root, { setBar }) {
  setBar({ title: "Missions", eyebrow: "Mode autonome", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll"><header class="page-head"><h1 class="display">Missions autonomes</h1>
    <p class="sub">Un objectif, une durée : Claude enchaîne les tours tout seul, vérifie son travail point par point, et peut continuer à améliorer jusqu'à la fin du temps (Workaholic).</p></header>
    <div class="art-acts"><button type="button" class="btn primary" id="msn-new">${icon("bolt")}Nouvelle mission</button></div>
    <h2 class="group" id="msn-h1" hidden>En cours</h2><ul class="set-list" id="msn-live"></ul>
    <h2 class="group" id="msn-h2" hidden>Terminées</h2><ul class="set-list" id="msn-old"></ul>
    <div id="msn-wait">${skeleton(2)}</div></div>`;
  $("#msn-new", root).onclick = () => location.hash = "#/chat/new?mission=1";
  async function load() {
    let d;
    try { d = await cb.missions(); } catch (e) { toast(e.message, { kind: "err" }); return; }
    if (!root.isConnected) return;
    $("#msn-wait", root)?.remove();
    const all = (d.missions || []).slice().reverse();
    for (const [id, h, list] of [["msn-live", "msn-h1", all.filter(live)], ["msn-old", "msn-h2", all.filter((m) => !live(m))]]) {
      const ul = $("#" + id, root); ul.textContent = ""; $("#" + h, root).hidden = !list.length;
      list.forEach((m) => ul.append(row(m, { onChange: load })));
    }
    if (!all.length) $("#msn-live", root).append(el(`<li class="note">Aucune mission pour l'instant.</li>`));
  }
  await load();
  const t = setInterval(() => { if (!root.isConnected) return clearInterval(t); if (document.visibilityState === "visible") load(); }, 8000);
}
