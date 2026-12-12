// Mises à jour (2.21) : chaque PC et l'application Android, depuis les versions publiées sur GitHub.
import { api } from "../api.js";
import { $, $$, el, esc, skeleton, toast, haptic, when, confirmSheet } from "../ui.js";
import { icon } from "../icons.js";

const apkHere = () => { try { return window.CBNative?.version ? window.CBNative.version() : null; } catch { return null; } };
const newer = (a, b) => { const x = String(a || "").split(".").map(Number), y = String(b || "").split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

export async function render(root, { setBar }) {
  setBar({ title: "Mises à jour", eyebrow: "ClaudyBot", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll maj"><header class="page-head"><h1 class="display">Mises à jour</h1>
    <p class="sub">Les versions viennent de GitHub et sont signées. Avec l'installation automatique, le PC se met à jour et redémarre ClaudyBot tout seul, quand il est libre.</p></header>
    <div id="mj"></div><div id="apk"></div></div>`;
  const pcs = await api.pcs().catch(() => []);
  for (const p of pcs.length ? pcs : [{ name: "Ce PC", self: true, online: true }]) {
    const slot = el(`<div>${skeleton(1, "card")}</div>`);
    $("#mj", root).append(slot);
    card(slot, p);
  }

  async function card(slot, p) {
    const pc = p.self ? null : p.name;
    const fail = (text) => { slot.innerHTML = `<section class="card mj-pc"><header><b>${esc(p.name)}</b><span class="tag err">${esc(text)}</span></header></section>`; };
    if (p.online === false) return fail("éteint ou injoignable");
    let s;
    try { s = await api.sys.update(pc); } catch (e) { return fail(e.status === 404 ? "ClaudyBot pas à jour sur ce PC" : e.message); }
    if (!root.isConnected) return;
    const last = s.last && s.last.state !== "réussie" ? `<p class="note" role="alert">Dernière tentative ${esc(s.last.state)} : ${esc(s.last.detail || "")}</p>` : "";
    slot.innerHTML = `<section class="card mj-pc"><header><b>${esc(p.name)}</b><span class="tag ${s.available ? "warn" : "ok"}">${s.available ? "Version " + esc(s.available) + " prête" : "Version " + esc(s.current)}</span></header>
      <p class="note">${s.error ? esc(s.error) : s.checked ? "Vérifié " + esc(when(s.checked * 1000)) + "." : "Pas encore vérifié."} Installée : ${esc(s.current)}.</p>${last}
      ${s.available && s.notes ? `<details><summary>Ce qui change</summary><p class="mj-notes">${esc(s.notes)}</p></details>` : ""}
      ${s.program ? `<p class="note mj-prog">${s.program.current === true ? "Logiciel Windows : à jour." : s.program.current === false ? "Logiciel Windows : ancienne version, remplacée à la prochaine mise à jour." : "Logiciel Windows : version inconnue."}</p>` : ""}
      ${s.waiting ? `<p class="note">Installation en attente : ${esc(s.waiting)}.</p>` : ""}
      ${s.available && s.turns ? `<p class="note mj-turns">${s.turns === 1 ? "1 conversation en cours : l'installation attend sa fin. « Installer maintenant » la met de côté, installe, puis elle reprend toute seule." : `${s.turns} conversations en cours : l'installation attend leur fin. « Installer maintenant » les met de côté, installe, puis elles reprennent toutes seules.`}</p>` : ""}
      ${s.can_apply && s.auto_install !== undefined ? `<label class="mj-auto"><input type="checkbox" data-auto ${s.auto_install ? "checked" : ""}><span><b>Mettre à jour automatiquement</b><small>Dès qu'une version sort et que rien ne tourne. Retour arrière automatique si elle ne démarre pas.</small></span></label>` : ""}
      <div class="seg small" role="radiogroup" aria-label="Canal de ${esc(p.name)}">${[["stable", "Stable"], ["beta", "Bêta"]].map(([v, n]) => `<button type="button" role="radio" aria-checked="${s.channel === v}" class="${s.channel === v ? "on" : ""}" data-ch="${v}">${n}</button>`).join("")}</div>
      <div class="art-acts">${s.available && s.can_apply ? `<button type="button" class="btn small primary" data-go>${icon("download")}${s.turns ? "Installer maintenant" : "Installer " + esc(s.available)}</button>` : ""}
        <button type="button" class="btn small ghost" data-check>${icon("refresh")}Vérifier</button>
        ${s.rollback && s.can_apply ? `<button type="button" class="btn small ghost" data-back>${icon("back")}Revenir à ${esc(s.rollback.version)}</button>` : ""}</div></section>`;
    $("[data-check]", slot).onclick = async (e) => { e.currentTarget.disabled = true; haptic(6); try { await api.sys.updateAct("check", {}, pc); } catch (err) { toast(err.message, { kind: "err" }); } card(slot, p); };
    const auto = $("[data-auto]", slot);
    if (auto) auto.onchange = async () => {
      haptic(6);
      try { await api.sys.updateAct("settings", { auto_install: auto.checked }, pc); toast(auto.checked ? `${p.name} se mettra à jour tout seul.` : `${p.name} attendra votre geste.`); }
      catch (err) { auto.checked = !auto.checked; toast(err.message, { kind: "err" }); }
    };
    $$("[data-ch]", slot).forEach((b) => (b.onclick = async () => { haptic(4); try { await api.sys.updateAct("settings", { channel: b.dataset.ch }, pc); await api.sys.updateAct("check", {}, pc); } catch (err) { toast(err.message, { kind: "err" }); } card(slot, p); }));
    const run = async (act, body, target, text) => {
      const busy = !s.turns ? "" : s.turns === 1 ? "1 conversation en cours est mise de côté, puis reprend toute seule." : `${s.turns} conversations en cours sont mises de côté, puis reprennent toutes seules.`;
      const base = `ClaudyBot redémarre sur ${p.name} (moins d'une minute). Si la version ne démarre pas, l'actuelle est remise toute seule.`;
      if (!(await confirmSheet({ title: text, text: busy ? `${base} ${busy}` : base, ok: s.turns ? "Installer maintenant" : "Continuer" }))) return;
      if (s.turns) body = { ...body, force: true };
      try { await api.sys.updateAct(act, body, pc); } catch (err) { return toast(err.message, { kind: "err" }); }
      slot.innerHTML = `<section class="card mj-pc"><header><b>${esc(p.name)}</b><span class="tag warn">Redémarrage…</span></header>${skeleton(1, "line")}</section>`;
      for (let i = 0; i < 45 && root.isConnected; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const now = await api.sys.update(pc).catch(() => null);
        if (now && (now.current === target || (now.last && now.last.state !== "réussie" && now.last.to === target))) {
          toast(now.current === target ? `${p.name} est en version ${target}.` : "La version n'a pas démarré : l'ancienne est revenue.");
          break;
        }
      }
      card(slot, p);
    };
    const go = $("[data-go]", slot); if (go) go.onclick = () => run("apply", { version: s.available }, s.available, `Installer la version ${s.available} ?`);
    const back = $("[data-back]", slot); if (back) back.onclick = () => run("rollback", {}, s.rollback.version, `Revenir à la version ${s.rollback.version} ?`);
    if (p.self) apk(s, p);
  }

  function apk(s) {
    const box = $("#apk", root), here = apkHere();
    if (!s.apk) { box.innerHTML = ""; return; }
    const need = !here || newer(s.apk, here), inApp = !!(here && window.CBNative?.installApk && s.apk_sha256);
    const phones = (s.phones || []).map((t) => `<li><span>${esc(t.name)}</span><span class="tag ${newer(s.apk, t.apk) ? "warn" : "ok"}">${esc(t.apk)}${newer(s.apk, t.apk) ? " · " + esc(s.apk) + " disponible" : " · à jour"}</span></li>`).join("");
    box.innerHTML = `<h2 class="group">Application Android</h2><section class="card mj-pc"><header><b>${here ? "Installée : " + esc(here) : "Publiée : " + esc(s.apk)}</b><span class="tag ${here && need ? "warn" : "ok"}">${here ? (need ? "Version " + esc(s.apk) + " prête" : "À jour") : "APK"}</span></header>
      ${need ? `<p class="note" id="apk-st" role="status">${inApp ? "ClaudyBot télécharge la mise à jour, contrôle son empreinte, puis Android l'installe. Il peut demander une confirmation, surtout la première fois." : "Android vous demandera de confirmer l'installation. Ouvrez le fichier téléchargé."}</p><div class="art-acts"><button type="button" class="btn small primary" data-apk>${icon("download")}${inApp ? `Mettre à jour maintenant (${esc(s.apk)})` : `Télécharger l'application ${esc(s.apk)}`}</button></div>` : ""}
      ${phones ? `<details class="mj-phones" ${here ? "" : "open"}><summary>Téléphones vus par ce PC</summary><ul class="mj-list">${phones}</ul></details>` : ""}</section>`;
    const st = (t) => { const n = $("#apk-st", box); if (n) n.textContent = t; };
    window.__cbInstall = (o) => {
      if (!root.isConnected) { window.__cbInstall = null; return; }
      st(o.text || "");
      const b = $("[data-apk]", box);
      if (b) b.disabled = o.state !== "error" && o.state !== "ok" && o.state !== "permission";
      if (o.state === "error") toast(o.text, { kind: "err" });
      else if (o.state === "ok") toast(o.text);
    };
    const b = $("[data-apk]", box);
    if (b) b.onclick = () => {
      const url = new URL("/api/update/apk", location.origin).href;
      if (inApp) { b.disabled = true; st("Téléchargement…"); window.CBNative.installApk(url, s.apk_sha256, s.apk); return; }
      if (window.CBNative?.download) { window.CBNative.download(url, "ClaudyBot.apk"); toast("Téléchargement lancé."); } else location.href = url;
    };
  }
}
