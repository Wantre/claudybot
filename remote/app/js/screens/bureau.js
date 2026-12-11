// Contrôle du bureau (2.23) : prêter à Claude une fenêtre du PC, la suivre en direct, l'arrêter.
import { locale } from "../i18n.js";
import { cb } from "../claudy/api.js";
import { desktopShotURL } from "../api.js";
import { $, $$, esc, toast, haptic, skeleton, confirmSheet } from "../ui.js";
import { icon } from "../icons.js";
import { state } from "../state.js";

const MODES = [["demander", "Me demander chaque geste", "Une carte arrive sur votre téléphone avant chaque clic ou saisie."],
  ["libre", "Le laisser faire dans ces fenêtres", "Sans question, sauf quand une boîte de dialogue est ouverte."]];
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export async function render(root, { setBar }) {
  setBar({ title: "Bureau", eyebrow: state.me?.pc || "Ce PC", back: true, fab: false, tabbar: false });
  root.innerHTML = `<div class="scroll"><div class="bd"><header class="page-head" id="bd-intro"><h1 class="display">Prêter une fenêtre</h1>
    <p class="lede sub">Claude ne voit et ne touche que les fenêtres que vous choisissez, pendant le temps que vous donnez.</p></header>
    <div id="bd">${skeleton(3)}</div>
    <section class="bd-all"><button type="button" class="btn ghost" id="bd-all">${icon("stop")}Tout arrêter sur ce PC</button>
    <p class="note">Reprend les fenêtres, interrompt les tours de Claude en cours et ferme les navigateurs des agents. Vos programmes ne sont pas fermés.</p></section></div></div>`;
  let desk = null;
  $("#bd-all", root).onclick = async () => {
    haptic(20);
    if (!(await confirmSheet({ title: "Tout arrêter ?", text: "Les tours de Claude en cours sur ce PC sont interrompus.", ok: "Tout arrêter", danger: true }))) return;
    try {
      const r = await cb.stopAll();
      toast(`Arrêté. Tours : ${r.turns}, navigateurs : ${r.browsers}${r.desktop ? ", fenêtres reprises" : ""}.`);
      await desk?.reset();
    } catch (e) { toast(e.message, { kind: "err" }); }
  };
  desk = mountDesk($("#bd", root), { intro: $("#bd-intro", root) });
  await desk.ready;
  return { leave: desk.leave };
}

/** Le prêt de fenêtres, posé dans n'importe quel cadre : l'écran Bureau ou la feuille ouverte pendant un appel. */
export function mountDesk(box, { intro = null, onState = null } = {}) {
  let alive = true, st = null, list = null, built = "", frameTimer = 0, shown = null;
  const pick = new Set();
  let minutes = 15, mode = "demander";

  async function refresh(withList) {
    st = await cb.desktop();
    if (!st.active && (withList || !list)) list = (await cb.desktopWindows()).windows;
    paint();
  }

  function frame() {
    clearTimeout(frameTimer);
    const img = $("#bd-img", box);
    if (!alive || !img || !st?.active) return;
    if (document.hidden) { frameTimer = setTimeout(frame, 2000); return; }
    const next = new Image();
    next.onload = () => { if (!alive || !img.isConnected) return; img.src = next.src; $(".bd-view", box).classList.remove("empty"); frameTimer = setTimeout(frame, 1200); };
    next.onerror = () => { if (!alive || !img.isConnected) return; $(".bd-view", box).classList.add("empty"); frameTimer = setTimeout(frame, 4000); };
    next.src = desktopShotURL(shown);
  }

  function idle() {
    const ok = list.filter((w) => w.allowed), no = list.filter((w) => !w.allowed);
    for (const id of pick) if (!ok.some((w) => w.id === id)) pick.delete(id);
    box.innerHTML = `<section class="card bd-card"><header class="bd-head"><h2>Fenêtres ouvertes</h2><button type="button" class="btn small ghost" id="bd-again">${icon("refresh")}Actualiser</button></header>
      ${ok.length ? `<ul class="bd-list">${ok.map((w) => `<li><label><input type="checkbox" value="${w.id}" ${pick.has(w.id) ? "checked" : ""}><span><b>${esc(w.title || w.app)}</b><small>${esc(w.app)}</small></span></label></li>`).join("")}</ul>`
        : `<p class="note">Aucune fenêtre à prêter. Ouvrez le programme sur le PC (Bloc-notes, Word, Paint…), puis actualisez.</p>`}
      ${no.length ? `<details class="bd-no"><summary>${no.length} fenêtre${no.length > 1 ? "s" : ""} jamais prêtée${no.length > 1 ? "s" : ""}</summary><ul>${no.map((w) => `<li><b>${esc(w.app)}</b><span>${esc(w.why)}</span></li>`).join("")}</ul></details>` : ""}</section>
      <form class="card bd-card" id="bd-form">
        <fieldset><legend>Durée</legend><div class="seg" role="radiogroup">${[5, 15, 30, 60].map((m) => `<button type="button" role="radio" aria-checked="${m === minutes}" class="${m === minutes ? "on" : ""}" data-min="${m}">${m} min</button>`).join("")}</div></fieldset>
        <fieldset><legend>Autorisations</legend>${MODES.map(([v, n, d]) => `<label class="bd-mode"><input type="radio" name="mode" value="${v}" ${v === mode ? "checked" : ""}><span><b>${n}</b><small>${d}</small></span></label>`).join("")}</fieldset>
        <label class="bd-pin"><span>Votre PIN</span><input name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12" required></label>
        <button class="btn primary" id="bd-go">${icon("lock")}Prêter</button>
      </form>
      <p class="note">Jamais prêtés : navigateurs, terminaux, éditeurs de code, Explorateur, réglages Windows, mots de passe, jeux en plein écran, Claude et ClaudyBot. Pour un site web, Claude a son propre navigateur.</p>`;
    const go = $("#bd-go", box);
    const count = () => { go.disabled = !pick.size || pick.size > 3; go.innerHTML = `${icon("lock")}${pick.size > 1 ? `Prêter ${pick.size} fenêtres` : "Prêter la fenêtre"}`; };
    $$(".bd-list input", box).forEach((c) => (c.onchange = () => {
      c.checked ? pick.add(+c.value) : pick.delete(+c.value);
      if (pick.size > 3) { c.checked = false; pick.delete(+c.value); toast("Trois fenêtres au plus."); }
      count();
    }));
    $$("[data-min]", box).forEach((b) => (b.onclick = () => { minutes = +b.dataset.min; haptic(4); $$("[data-min]", box).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b); }); }));
    $$("[name=mode]", box).forEach((r) => (r.onchange = () => { mode = r.value; }));
    $("#bd-again", box).onclick = () => { haptic(6); built = ""; refresh(true).catch((e) => toast(e.message, { kind: "err" })); };
    $("#bd-form", box).onsubmit = async (e) => {
      e.preventDefault();
      const pin = e.target.elements.pin; go.disabled = true;
      try { st = await cb.desktopAct("start", { windows: [...pick], minutes, mode, pin: pin.value }); haptic(12); toast("Fenêtre prêtée.", { id: "bureau" }); shown = null; built = ""; paint(); }
      catch (err) { toast(err.message, { kind: "err", id: "bureau" }); pin.value = ""; count(); }
    };
    count();
  }

  function active() {
    if (!st.windows.some((w) => w.id === shown)) shown = st.windows[0]?.id ?? null;
    box.innerHTML = `<p class="bd-state" id="bd-left" role="status"></p><div id="bd-pause"></div>
      ${st.windows.length > 1 ? `<div class="bd-tabs" role="tablist">${st.windows.map((w) => `<button type="button" role="tab" class="chip" aria-selected="${w.id === shown}" data-w="${w.id}">${esc(w.app)}</button>`).join("")}</div>` : ""}
      <figure class="bd-view empty"><img id="bd-img" alt="Fenêtre prêtée, en direct"><figcaption>Image en attente…</figcaption></figure>
      <button type="button" class="btn danger bd-stop" id="bd-stop">${icon("stop")}Arrêter maintenant</button>
      <p class="note">Sur le PC, ${esc(st.hotkey)}${st.hotkey_ok === false ? " (pris par un autre programme)" : ""} ou le bandeau rouge arrêtent tout. Bouger la souris met en pause.</p>
      <p class="note">Demandez-lui dans une conversation, par exemple : « Dans la fenêtre prêtée, écris la liste des courses. »</p>
      <ul class="bd-log" id="bd-log"></ul>`;
    $$("[data-w]", box).forEach((b) => (b.onclick = () => { shown = +b.dataset.w; $$("[data-w]", box).forEach((x) => x.setAttribute("aria-selected", x === b)); frame(); }));
    $("#bd-stop", box).onclick = async () => {
      haptic(20);
      try { await cb.desktopAct("stop", {}); toast("Contrôle arrêté."); built = ""; list = null; await refresh(true); }
      catch (e) { toast(e.message, { kind: "err" }); }
    };
    frame();
  }

  function paint() {
    if (!alive) return;
    if (!st.supported) { box.innerHTML = `<p class="note">Le contrôle du bureau fonctionne sur les PC Windows seulement.</p>`; return; }
    const sig = st.active ? `on:${st.id}` : "off";
    if (intro) intro.hidden = st.active;   // pendant un prêt, l'image d'abord
    onState?.(st);
    if (built !== sig) { built = sig; st.active ? active() : idle(); }
    if (!st.active) return;
    $("#bd-left", box).textContent = `Prêt en cours, encore ${clock(st.left)}. ${st.mode === "libre" ? "Sans question." : "Chaque geste est demandé."}`;
    const pause = $("#bd-pause", box);
    if (!st.paused) pause.innerHTML = "";
    else if (!pause.firstChild) {
      pause.innerHTML = `<div class="card bd-paused" role="alert"><p>En pause : ${esc(st.paused)}</p><button type="button" class="btn small primary">Reprendre</button></div>`;
      $("button", pause).onclick = () => cb.desktopAct("resume", {}).then((s) => { st = s; paint(); }).catch((e) => toast(e.message, { kind: "err" }));
    }
    $("#bd-log", box).innerHTML = [...st.log].reverse().map((l) => `<li><time>${new Date(l.ts * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}</time><span>${esc(l.text)}</span></li>`).join("");
  }

  const ready = refresh(true).catch((e) => { box.innerHTML = `<p class="note" role="alert">${esc(e.status === 404 ? "ClaudyBot n'est pas à jour sur ce PC." : e.message)}</p>`; });
  const poll = setInterval(() => { if (alive && !document.hidden && st) refresh().catch(() => {}); }, 2000);
  return { ready, reset: () => { built = ""; list = null; return refresh(true); }, leave: () => { alive = false; clearTimeout(frameTimer); clearInterval(poll); } };
}
