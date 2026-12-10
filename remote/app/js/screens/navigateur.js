// Navigateur des agents : la page en direct, et « Prendre la main » (toucher, écrire, défiler) pour se connecter soi-même
// ou débloquer un agent. Chaque agent a son propre profil, séparé du navigateur de Monsieur.
import { cb } from "../claudy/api.js";
import { browserShotURL } from "../api.js";
import { $, $$, el, esc, toast, haptic, confirmSheet, skeleton } from "../ui.js";
import { icon } from "../icons.js";

export async function render(root, { setBar, query }) {
  setBar({ title: "Navigateur", eyebrow: "Celui des agents", back: true, fab: false, tabbar: false });
  root.innerHTML = `<div class="scroll"><div class="nv">${skeleton(3)}</div></div>`;
  const box = $(".nv", root);
  let key = query.get("k") || null, list = [], agents = [], size = { w: 1280, h: 800 }, alive = true, timer = 0, built = null;

  const cur = () => list.find((s) => s.key === key);
  async function refresh() {
    const d = await cb.browser(); list = d.sessions; size = { w: d.width, h: d.height };
    if (!cur()) key = list[0]?.key || null;
    paint();
  }
  const act = async (action, body = {}) => {
    try { await cb.browserAct(key, action, body); await refresh(); shot(true); }
    catch (e) { toast(e.message, { kind: "err" }); }
  };

  function shot(now) {
    clearTimeout(timer);
    const img = $("#nv-img", box);
    if (!alive || !img || !key) return;
    if (document.hidden && !now) { timer = setTimeout(shot, 2000); return; }
    const next = new Image();
    next.onload = () => { if (!alive || !img.isConnected) return; img.src = next.src; clearTimeout(timer); timer = setTimeout(shot, cur()?.held ? 700 : 1500); };
    next.onerror = () => { timer = setTimeout(() => refresh().then(() => shot()).catch(() => shot()), 3000); };
    next.src = browserShotURL(key);
  }

  const opener = () => `<form class="nv-open" id="nv-new">
      <label class="nv-f"><span>Navigateur de</span><select name="key"><option value="claude">Claude</option>${agents.map((a) => `<option value="${esc(a.slug)}">${esc(a.name)}</option>`).join("")}</select></label>
      <label class="nv-f"><span>Adresse</span><input name="url" type="url" inputmode="url" placeholder="https://…" required></label>
      <button class="btn primary">${icon("globe")}Ouvrir</button></form>`;

  function paint() {
    const s = cur();
    const sig = s ? `${key}|${list.map((x) => x.key).join(",")}` : "empty";
    if (built !== sig) {
      built = sig;
      box.innerHTML = !s ? `<p class="note">Aucune page ouverte. Un agent ouvre son navigateur quand il doit agir sur un site. Vous pouvez aussi l'ouvrir vous-même pour vous y connecter : la connexion reste pour lui.</p>${opener()}`
        : `<div class="nv-tabs" role="tablist">${list.map((x) => `<button type="button" role="tab" class="chip" aria-selected="${x.key === key}" data-k="${esc(x.key)}">${esc(x.name)}</button>`).join("")}</div>
          <form class="nv-bar" id="nv-url"><input name="url" inputmode="url" aria-label="Adresse de la page"><button class="btn small">Aller</button></form>
          <div class="nv-view"><img id="nv-img" alt="Page ouverte par l'agent" width="${size.w}" height="${size.h}"></div>
          <div class="nv-meta"><p class="nv-title" id="nv-title"></p><button type="button" class="btn small ghost" id="nv-zoom" aria-pressed="false">${icon("search")}Agrandir</button></div>
          <div class="nv-acts">
            <button type="button" class="btn primary" id="nv-hand"></button>
            <button type="button" class="btn ghost small" data-a="back" aria-label="Page précédente">${icon("back")}</button>
            <button type="button" class="btn ghost small" data-a="up" aria-label="Défiler vers le haut"><span class="nv-flip">${icon("down")}</span></button>
            <button type="button" class="btn ghost small" data-a="down" aria-label="Défiler vers le bas">${icon("down")}</button>
          </div>
          <form class="nv-type" id="nv-type" hidden><input name="text" aria-label="Texte à écrire dans le champ touché" placeholder="Touchez un champ sur la page, puis écrivez ici" autocomplete="off">
            <button class="btn small">Écrire</button><button type="button" class="btn small ghost" data-key="Enter">Entrée</button><button type="button" class="btn small ghost" data-key="Tab">Tab</button>
            <label class="nv-hide"><input type="checkbox" name="hide"> Masquer ma saisie</label>
            <p class="note">Ce que vous écrivez va directement au site. ClaudyBot ne le garde pas.</p></form>
          <div class="nv-end"><button type="button" class="btn small ghost" data-a="close">Fermer la page</button><button type="button" class="btn small danger" data-a="forget">Effacer ses connexions</button></div>
          <details class="nv-more"><summary>Ouvrir un autre navigateur</summary>${opener()}</details>`;
      wire();
      if (s) shot(true);
    }
    if (!s) return;
    const input = $("#nv-url input", box); if (document.activeElement !== input) input.value = s.url;
    $("#nv-title", box).textContent = s.title || "";
    const h = $("#nv-hand", box);
    h.innerHTML = s.held ? `${icon("check")}Rendre la main` : `${icon("pencil")}Prendre la main`;
    $("#nv-type", box).hidden = !s.held;
    $(".nv-view", box).classList.toggle("held", s.held);
  }

  function wire() {
    $$("#nv-new", box).forEach((f) => (f.onsubmit = async (e) => {
      e.preventDefault(); const k = f.elements.key.value; const b = $("button", f); b.disabled = true;
      try { await cb.browserAct(k, "open", { url: f.elements.url.value.trim() }); key = k; built = null; await refresh(); }
      catch (err) { toast(err.message, { kind: "err" }); }
      b.disabled = false;
    }));
    $$("[data-k]", box).forEach((b) => (b.onclick = () => { key = b.dataset.k; built = null; paint(); }));
    if (!cur()) return;
    $("#nv-url", box).onsubmit = (e) => { e.preventDefault(); act("open", { url: e.target.elements.url.value.trim() }); };
    $("#nv-hand", box).onclick = () => { haptic(10); act(cur().held ? "release" : "hold"); };
    $("#nv-zoom", box).onclick = (e) => { const on = $(".nv-view", box).classList.toggle("zoom"); e.currentTarget.setAttribute("aria-pressed", on); e.currentTarget.lastChild.textContent = on ? "Réduire" : "Agrandir"; };
    $("#nv-img", box).onclick = (e) => {
      if (!cur().held) return toast("Prenez la main pour agir sur la page.");
      const r = e.target.getBoundingClientRect(); haptic(6);
      act("click", { x: Math.round((e.clientX - r.left) / r.width * size.w), y: Math.round((e.clientY - r.top) / r.height * size.h) });
    };
    const type = $("#nv-type", box);
    type.elements.hide.onchange = () => { type.elements.text.type = type.elements.hide.checked ? "password" : "text"; };
    type.onsubmit = (e) => { e.preventDefault(); const t = type.elements.text.value; if (!t) return; type.elements.text.value = ""; act("type", { text: t }); };
    $$("[data-key]", type).forEach((b) => (b.onclick = () => act("key", { key: b.dataset.key })));
    $$("[data-a]", box).forEach((b) => (b.onclick = async () => {
      const a = b.dataset.a;
      if (a === "up" || a === "down" || a === "back") {
        if (!cur().held) return toast("Prenez la main pour agir sur la page.");
        return act(a === "back" ? "back" : "scroll", a === "back" ? {} : { direction: a });
      }
      if (a === "forget" && !(await confirmSheet({ title: "Effacer ses connexions ?", text: "Les cookies et les sessions de ce navigateur sont supprimés : il faudra vous reconnecter aux sites. Votre navigateur à vous n'est pas touché.", ok: "Effacer", danger: true }))) return;
      key && (await cb.browserAct(key, a, {}).catch((e) => toast(e.message, { kind: "err" })));
      built = null; await refresh();
    }));
  }

  cb.home().then((h) => {
    const all = [...(h?.hero ? [h.hero] : []), ...(h?.sections || []).flatMap((x) => x.agents)];
    agents = all.filter((a, i) => all.findIndex((y) => y.slug === a.slug) === i);
    if (alive && !cur()) { built = null; paint(); }
  }).catch(() => {});
  try { await refresh(); } catch (e) { box.innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; }
  const poll = setInterval(() => { if (alive && !document.hidden) refresh().catch(() => {}); }, 4000);
  return { leave: () => { alive = false; clearTimeout(timer); clearInterval(poll); const s = cur(); if (s?.held) cb.browserAct(s.key, "release", {}).catch(() => {}); } };
}
