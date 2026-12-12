import { api } from "../api.js";
import { state, set } from "../state.js";
import { $, $$, esc, when, settings, setSetting, toast, haptic, emptyState } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { previewTag } from "./common.js";
import { askCard } from "../asks.js";
import { cb } from "../claudy/api.js";
import { suggestCard } from "../team.js";

export async function render(root, { setBar }) {
  setBar({ title: "Notifications", eyebrow: "Boîte de réception", back: true, actions: false, tabbar: false });
  root.innerHTML = `<div class="scroll">
    <section class="sec" id="pend"></section><section class="sec" id="sugg" hidden></section><section class="sec"><div class="sec-head"><h2 class="sec-title">Récentes</h2>${previewTag(api.isPreview("inbox"))}<button type="button" class="link" id="readall">Tout marquer lu</button></div><ul class="inbox" id="ib"></ul></section></div>`;
  async function load() {
    const pending = await api.permissions().catch(() => state.pending); set({ pending });
    const perms = pending.filter((p) => !p.kind || p.kind === "perm"), asks = pending.filter((p) => p.kind === "ask" || p.kind === "secret");
    $("#pend", root).innerHTML = pending.length ? `<div class="sec-head"><h2 class="sec-title">À décider</h2></div><div class="ask-list"></div><ul class="inbox">${perms.map((p) => `<li class="ib perm-mini" data-id="${esc(p.id)}">
      <span class="ib-ic k-perm">${icon("shield")}</span><div class="ib-main"><b>${p.agent ? esc(p.agent) + " · " : ""}${esc(p.tool)}</b><small class="mono">${esc(String(p.input).slice(0, 90))}</small>
      ${p.red ? `<small class="perm-red">${icon("alert")}${esc(p.red)}</small>` : ""}${p.late ? `<small class="perm-late">${icon("clock")}Claude a continué sans. Si vous acceptez, il le fera.</small>` : ""}
      <div class="row-btns"><button type="button" class="btn small ghost" data-d="deny">Refuser</button>${p.always ? `<button type="button" class="btn small soft" data-d="always" title="${esc(p.always)}">Toujours</button>` : ""}<button type="button" class="btn small primary" data-d="allow">Autoriser</button></div></div></li>`).join("")}</ul>` : "";
    asks.forEach((p) => $("#pend .ask-list", root).append(askCard(p, { compact: true, onDone: () => setTimeout(load, 900) })));
    $$(".perm-mini [data-d]", root).forEach((b) => b.onclick = async () => { const li = b.closest("li"); haptic(12);
      const r = await api.decide(li.dataset.id, b.dataset.d).catch(() => ({ ok: false })); toast(r.ok ? ({ allow: "Autorisé.", always: "Toujours autorisé.", deny: "Refusé." }[b.dataset.d]) : "Déjà traité."); load(); });
    const sg = (await cb.suggestions().catch(() => ({}))).suggestions || [], box = $("#sugg", root);
    box.hidden = !sg.length;
    box.innerHTML = sg.length ? `<div class="sec-head"><h2 class="sec-title">Routines proposées</h2></div><div class="ask-list"></div>` : "";
    sg.forEach((x) => $(".ask-list", box).append(suggestCard(x)));
    const items = await api.inbox();
    const read = new Set(settings.readInbox);
    const ic = { perm: "shield", done: "check", fail: "alert" };
    $("#ib", root).innerHTML = items.length ? items.map((n) => `<li><a class="ib ${n.unread && !read.has(n.id) ? "unread" : ""}" href="${n.href}" data-id="${n.id}">
      <span class="ib-ic k-${n.kind}">${icon(ic[n.kind] || "bell")}</span><span class="ib-main"><b>${esc(n.title)}</b><small>${esc(n.body)}</small></span><time>${when(n.at)}</time></a></li>`).join("")
      : `<li>${emptyState({ art: mascotSVG({ size: 56, cls: "sleepy" }), title: "Tout est calme", text: "Aucune notification." })}</li>`;
    $$(".ib[data-id]", root).forEach((a) => a.addEventListener("click", () => { setSetting("readInbox", [...new Set([...settings.readInbox, a.dataset.id])]); }));
    set({ inboxUnread: items.filter((n) => n.unread && !new Set(settings.readInbox).has(n.id)).length });
  }
  $("#readall", root).onclick = async () => { const items = await api.inbox(); setSetting("readInbox", items.map((n) => n.id)); haptic(6); load(); };
  await load();
}
