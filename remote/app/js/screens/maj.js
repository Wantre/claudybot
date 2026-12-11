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
      ${s.waiting ? `<p class="note">Installation en attente : ${esc(s.waiting)}.</p>` : ""}
      ${s.can_apply && s.auto_install !== undefined ? `<label class="mj-auto"><input type="checkbox" data-auto ${s.auto_install ? "checked" : ""}><span><b>Mettre à jour automatiquement</b><small>Dès qu'une version sort et que rien ne tourne. Retour arrière automatique si elle ne démarre pas.</small></span></label>` : ""}
      <div class="seg small" role="radiogroup" aria-label="Canal de ${esc(p.name)}">${[["stable", "Stable"], ["beta", "Bêta"]].map(([v, n]) => `<button type="button" role="radio" aria-checked="${s.channel === v}" class="${s.channel === v ? "on" : ""}" data-ch="${v}">${n}</button>`).join("")}</div>
      <div class="art-acts">${s.available && s.can_apply ? `<button type="button" class="btn small primary" data-go>${icon("download")}Installer ${esc(s.available)}</button>` : ""}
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
      if (!(await confirmSheet({ title: text, text: `ClaudyBot redémarre sur ${p.name} (moins d'une minute). Si la version ne démarre pas, l'actuelle est remise toute seule.`, ok: "Continuer" }))) return;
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
    if (p.self) apk(s);
  }

  function apk(s) {
    const box = $("#apk", root), here = apkHere();
    if (!s.apk) { box.innerHTML = ""; return; }
    const need = !here || newer(s.apk, here);
    box.innerHTML = `<h2 class="group">Application Android</h2><section class="card mj-pc"><header><b>${here ? "Installée : " + esc(here) : "Publiée : " + esc(s.apk)}</b><span class="tag ${here && need ? "warn" : "ok"}">${here ? (need ? "Version " + esc(s.apk) + " prête" : "À jour") : "APK"}</span></header>
      ${need ? `<p class="note">Android vous demandera de confirmer l'installation. Ouvrez le fichier téléchargé.</p><div class="art-acts"><button type="button" class="btn small primary" data-apk>${icon("download")}Télécharger l'application ${esc(s.apk)}</button></div>` : ""}</section>`;
    const b = $("[data-apk]", box);
    if (b) b.onclick = () => {
      const url = new URL("/api/update/apk", location.origin).href;
      if (window.CBNative?.download) { window.CBNative.download(url, "ClaudyBot.apk"); toast("Téléchargement lancé."); } else location.href = url;
    };
  }
}
