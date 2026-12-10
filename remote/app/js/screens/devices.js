// Appareils du tailnet : détectés par le serveur (tailscale status --json), serveurs ClaudyBot repérés, un geste pour choisir le PC.
import { api, cfg, saveCfg, alog } from "../api.js";
import { state, set } from "../state.js";
import { $, $$, el, esc, when, skeleton, toast, haptic, pullToRefresh, emptyState, sheet } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";

const OS = { windows: "Windows", linux: "Linux", macos: "macOS", android: "Android", ios: "iOS" };
const osName = (o) => OS[(o || "").toLowerCase()] || o || "—";

export async function render(root, { setBar }) {
  setBar({ title: "Appareils", eyebrow: "Votre tailnet", back: true, tabbar: false, fab: false });
  root.innerHTML = `<div class="scroll" id="dev-scroll"><header class="page-head dev-head"><div><h1 class="display">Vos <em>appareils</em></h1>
    <p class="lede">Détectés automatiquement. Touchez un PC pour l'utiliser.</p></div>
    <div class="dev-acts"><button type="button" class="icon-btn soft" id="dev-refresh" aria-label="Actualiser">${icon("refresh")}</button>
    <a class="icon-btn soft" id="dev-logs" href="#/journaux" aria-label="Journaux">${icon("terminal")}</a></div></header>
    <div id="dev-sum"></div><div id="dev-list">${skeleton(3, "card")}</div>
    <details class="adv"><summary>Avancé</summary><form class="form" id="adv-form"><label class="lbl" for="adv-url">Adresse manuelle d'un serveur</label>
      <input id="adv-url" class="input mono" inputmode="url" placeholder="http://100.x.y.z:8791" autocomplete="off">
      <button class="btn ghost block" type="submit">Ouvrir cette adresse</button></form></details></div>`;

  const cur = () => cfg.pc || state.me?.pc;
  const card = (d) => {
    const srv = d.server, known = srv && state.pcs.some((p) => p.name === srv.pc), active = srv && srv.pc === cur();
    const link = d.direct ? "direct" : d.relay ? `relais ${esc(d.relay)}` : "";
    const meta = [osName(d.os), d.online ? link : d.last_seen ? "vu " + when(d.last_seen) : "hors ligne", d.latency != null && d.online && !d.self ? d.latency + " ms" : ""].filter(Boolean).join(" · ");
    let act = srv && d.online && srv.pc ? `<button type="button" class="btn small ghost" data-ctl="${esc(srv.pc)}">${icon("terminal")}Contrôler</button>` : "";
    if (srv && d.online && !active) act += known ? `<button type="button" class="btn small primary" data-use="${esc(srv.pc)}">${icon("check")}Utiliser</button>`
      : srv.url && !d.self ? `<button type="button" class="btn small ghost" data-open="${esc(srv.url)}">${icon("globe")}Ouvrir ici</button>` : "";
    const tags = (active ? `<span class="dev-badge use">${icon("check")}PC utilisé</span>` : "") + (d.self ? `<span class="dev-badge">Ce serveur</span>` : "");
    // nom donné au serveur : répété seulement s'il diffère de celui de l'appareil
    const alias = srv && srv.pc && srv.pc.toLowerCase() !== String(d.name).toLowerCase() ? " · " + esc(srv.pc) : "";
    return `<li class="dev card ${d.online ? "on" : "off"} ${active ? "active" : ""}">
      <div class="dev-top"><span class="dev-ic">${icon(["android", "ios"].includes((d.os || "").toLowerCase()) ? "mobile" : "pc")}<i class="pc-dot" aria-hidden="true"></i></span>
      <div class="dev-main"><b class="mono">${esc(d.name)}</b>${tags ? `<span class="dev-tags">${tags}</span>` : ""}
        <small>${meta}</small><small class="mono">${esc(d.ip4 || (d.ips || [])[0] || "")}</small>
        ${srv ? `<small class="dev-srv">${icon("bolt")}<span>ClaudyBot ${esc(srv.version || "")}${alias}${srv.port ? " · port " + srv.port : ""}</span></small>` : ""}</div></div>
      ${act ? `<div class="dev-act">${act}</div>` : ""}</li>`;
  };
  async function load() {
    $("#dev-refresh", root).classList.add("spin");
    try {
      const r = await api.devices();
      const ds = r.devices || [], srv = ds.filter((d) => d.server), rest = ds.filter((d) => !d.server && d.mine !== false), other = ds.filter((d) => d.mine === false);
      const bad = r.backend && r.backend !== "Running";
      $("#dev-sum", root).innerHTML = `<div class="dev-sum card ${bad ? "warn" : ""}"><span class="dev-sum-ic">${icon(bad ? "alert" : "shield")}</span><div><b>${bad ? "Tailscale : " + esc(r.backend) : "Tailscale connecté"}</b>
        <small>${ds.length} appareil${ds.length > 1 ? "s" : ""} · ${srv.length} serveur${srv.length > 1 ? "s" : ""} ClaudyBot${(r.health || []).length ? " · " + esc(r.health[0]) : ""}</small></div></div>`;
      $("#dev-list", root).innerHTML = (srv.length ? `<h2 class="group">Serveurs ClaudyBot <span class="count">${srv.length}</span></h2><ul class="devs">${srv.map(card).join("")}</ul>` : "")
        + (rest.length ? `<h2 class="group">Autres appareils <span class="count">${rest.length}</span></h2><ul class="devs">${rest.map(card).join("")}</ul>` : "")
        + (other.length ? `<h2 class="group">Partagés avec vous <span class="count">${other.length}</span></h2><ul class="devs">${other.map(card).join("")}</ul>` : "")
        + (!srv.length ? emptyState({ art: mascotSVG({ size: 60, cls: "sleepy" }), title: "Aucun serveur ClaudyBot trouvé", text: "Lancez le serveur sur un PC (install-remote) puis actualisez." }) : "");
      $$("[data-use]", root).forEach((b) => b.onclick = () => { haptic(10); saveCfg({ pc: b.dataset.use }); set({ pcs: state.pcs }); toast(`PC actif : ${b.dataset.use}`); location.hash = "#/"; });
      $$("[data-ctl]", root).forEach((b) => b.onclick = () => { haptic(6); controlSheet(b.dataset.ctl, srv.map((d) => d.server.pc).filter((x) => x && x !== b.dataset.ctl)); });
      $$("[data-open]", root).forEach((b) => b.onclick = () => { alog("info", "bascule vers " + b.dataset.open); location.href = b.dataset.open; });
    } catch (e) {
      $("#dev-sum", root).innerHTML = "";
      $("#dev-list", root).innerHTML = `<div class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}${e.body && e.body.detail ? " · " + esc(e.body.detail) : ""}</span></div>`;
    } finally { $("#dev-refresh", root).classList.remove("spin"); }
  }
  $("#dev-refresh", root).onclick = () => { haptic(6); load(); };
  $("#adv-form", root).onsubmit = (e) => { e.preventDefault(); let u = $("#adv-url", root).value.trim(); if (!u) return;
    if (!/^https?:\/\//.test(u)) u = "http://" + u; alog("info", "adresse manuelle " + u); location.href = u; };
  await load(); pullToRefresh($("#dev-scroll", root), async () => { await load(); });
}

// ---- Contrôler un PC depuis le téléphone (ou depuis l'autre PC) : état, terminal, apps, réparation par Claude sur l'autre PC
const GB = (x) => (x == null ? "—" : x + " Go");
function controlSheet(pc, others) {
  const body = el(`<div class="pcctl">
    <div class="pcctl-info card" id="pc-info"><p class="note">Lecture de l'état de ${esc(pc)}…</p></div>
    <h3 class="mini-title" id="pc-term-t">Terminal</h3>
    <form class="pcctl-term" id="pc-term" aria-labelledby="pc-term-t"><label class="sr-only" for="pc-cmd">Commande PowerShell</label>
      <input id="pc-cmd" class="input mono" placeholder="Get-Process | Select -First 5" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go">
      <button class="btn primary" type="submit">${icon("send")}<span class="sr-only">Exécuter</span></button></form>
    <pre class="pcctl-out mono" id="pc-out" aria-live="polite" hidden></pre>
    <h3 class="mini-title" id="pc-app-t">Ouvrir sur ${esc(pc)}</h3>
    <form class="pcctl-term" id="pc-app" aria-labelledby="pc-app-t"><label class="sr-only" for="pc-target">Application, fichier ou adresse</label>
      <input id="pc-target" class="input mono" placeholder="notepad, C:\\dossier, https://…" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button class="btn ghost" type="submit">${icon("play")}<span class="sr-only">Ouvrir</span></button></form>
    ${others.length ? `<h3 class="mini-title">Réparer ${esc(pc)} avec Claude</h3>
    <form class="form" id="pc-fix"><label class="lbl" for="pc-fix-msg">Le problème</label>
      <textarea id="pc-fix-msg" class="input" rows="3" placeholder="Ex. : le serveur ne démarre plus, Tailscale ne répond pas…"></textarea>
      <label class="lbl" for="pc-fix-from">Claude travaille depuis</label><select id="pc-fix-from" class="input">${others.map((o) => `<option>${esc(o)}</option>`).join("")}</select>
      <button class="btn primary block" type="submit">${icon("wand")}Lancer la réparation</button>
      <p class="note">Claude démarre sur l'autre PC et agit sur ${esc(pc)} avec les outils pc_* : les accords demandés s'affichent ici (réglage « Tout autoriser » : Réglages › Autorisations).</p></form>` : ""}
  </div>`);
  const out = $("#pc-out", body);
  const show = (t, err) => { out.hidden = false; out.classList.toggle("err", !!err); out.textContent = t; out.scrollTop = out.scrollHeight; };
  api.pcAct({ pc, act: "info" }).then((i) => {
    $("#pc-info", body).innerHTML = `<div class="pcctl-row"><span class="dev-ic">${icon("pc")}</span><div><b>${esc(i.pc || pc)}</b><small>${esc(i.os || "")} · ClaudyBot ${esc(i.version || "")}</small>
      <small>${i.interactive ? "Session Windows ouverte" : "Aucune session ouverte : les apps ne peuvent pas s'afficher"} · ${i.runs || 0} tour${(i.runs || 0) > 1 ? "s" : ""} en cours</small>
      ${i.ram_total_gb ? `<small>Mémoire libre ${GB(i.ram_free_gb)} / ${GB(i.ram_total_gb)}${i.boot ? " · démarré " + esc(when(i.boot)) : ""}</small>` : ""}
      ${(i.disks || []).length ? `<small class="mono">${i.disks.map((d) => `${esc(d.letter || "")} ${d.free_gb}/${d.total_gb} Go`).join(" · ")}</small>` : ""}</div></div>`;
  }).catch((e) => { $("#pc-info", body).innerHTML = `<p class="note err">${esc(e.message)}</p>`; });
  $("#pc-term", body).onsubmit = async (e) => {
    e.preventDefault(); const cmd = $("#pc-cmd", body).value.trim(); if (!cmd) return; haptic(6);
    show(`› ${cmd}\n…`);
    try { const r = await api.pcAct({ pc, act: "exec", cmd, timeout: 300 }); show(`› ${cmd}\n${r.output || ""}${r.note ? "\n— " + r.note : ""}\n— code ${r.rc ?? "?"}`, r.rc); }
    catch (er) { show(`› ${cmd}\n${er.message}`, true); }
  };
  $("#pc-app", body).onsubmit = async (e) => {
    e.preventDefault(); const t = $("#pc-target", body).value.trim(); if (!t) return; haptic(6);
    try { const r = await api.pcAct({ pc, act: "launch", target: t }, 40000); r.ok ? toast(`Ouvert sur ${pc}.`) : toast(r.error || "Échec", { kind: "err" }); }
    catch (er) { toast(er.message, { kind: "err" }); }
  };
  const fix = $("#pc-fix", body);
  if (fix) fix.onsubmit = async (e) => {
    e.preventDefault(); const m = $("#pc-fix-msg", body).value.trim(), from = $("#pc-fix-from", body).value; if (!m) return; haptic(10);
    const msg = `Monsieur demande de réparer le PC « ${pc} » depuis ce PC. Problème : ${m}\nUtilise les outils pc_list, pc_exec, pc_read, pc_write avec pc="${pc}" pour diagnostiquer puis corriger. Sauvegarde avant de modifier, explique chaque étape, vérifie le résultat.`;
    try { await api.pcAct({ pc: from, act: "claude", message: msg, wait: false }, 40000); toast(`Réparation lancée sur ${from}. Suivez-la dans Conversations.`); }
    catch (er) { toast(er.message, { kind: "err" }); }
  };
  sheet({ title: `Contrôler ${pc}`, sub: "Commandes, apps et réparation à distance", body });
}
