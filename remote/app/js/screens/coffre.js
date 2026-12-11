// 2.28 : le coffre — tout son contenu à l'écran, un « + » et des modèles (identifiant, carte, identité, IBAN, Wi-Fi, note, clé d'agent).
// Les entrées personnelles sont chiffrées sur le PC et jamais données à Claude. Relire un secret demande le PIN ou l'empreinte.
import { api, cfg } from "../api.js";
import { $, $$, el, esc, sheet, confirmSheet, toast, haptic, skeleton } from "../ui.js";
import { icon } from "../icons.js";
import { bioOn, bioProof } from "../bio.js";

const AGENT = { type: "agent", name: "Clé pour les agents", icon: "bolt" };
const PLURAL = { login: "Identifiants", card: "Cartes", identity: "Identités", bank: "Comptes", wifi: "Wi-Fi", note: "Notes", agent: "Agents" };
const HINTS = { login: "Par exemple : compte personnel de la boutique", card: "Par exemple : carte du quotidien", identity: "Par exemple : adresse de livraison", bank: "Par exemple : compte joint", wifi: "Par exemple : box du salon", note: "À quoi sert cette note" };
const AUTO = { username: "off", number: "off", holder: "off", firstname: "off", lastname: "off", email: "off", phone: "off" };

const spaced = (n) => String(n).replace(/\s+/g, "").replace(/(.{4})/g, "$1 ").trim();

async function copy(text, label, secret) {
  try {
    // Sur Android, une valeur secrète passe par l'application : son aperçu du presse-papiers reste masqué.
    if (secret && window.CBNative?.copySecret) window.CBNative.copySecret(text);
    else await navigator.clipboard.writeText(text);
  } catch {
    const t = el(`<textarea class="sr-only" readonly></textarea>`); t.value = text; document.body.append(t); t.select();
    const ok = document.execCommand("copy"); t.remove();
    if (!ok) return toast("Copie impossible sur cet appareil.", { kind: "err" });
  }
  haptic(8); toast(`${label} copié.`);
}

export async function render(root, { setBar }) {
  setBar({ title: "Coffre", eyebrow: "Privé", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll safe-scroll"><header class="page-head"><div><h1 class="display">Coffre</h1>
      <p class="lede" id="safe-lede">Chiffré sur votre PC. Jamais envoyé à Claude.</p></div></header>
    <input type="search" class="input" id="safe-q" placeholder="Chercher dans le coffre" aria-label="Chercher dans le coffre" autocomplete="off">
    <div class="safe-chips" id="safe-chips" role="radiogroup" aria-label="Type d'entrée"></div>
    <div id="safe-list">${skeleton(3, "card")}</div></div>
    <button type="button" class="safe-add" id="safe-add" aria-label="Ajouter au coffre">${icon("plus")}</button>`;
  let data = { types: [], items: [] }, agents = [], filter = "", alive = true;
  const list = $("#safe-list", root);
  const typeOf = (t) => (t === "agent" ? AGENT : data.types.find((x) => x.type === t) || { name: t, icon: "lock", fields: [] });

  const rows = () => [
    ...data.items.map((x) => ({ ...x })),
    ...agents.map((a) => ({ id: a.name, type: "agent", name: a.title || a.name, summary: a.env, hint: a.label && a.label !== (a.title || a.name) ? a.label : "", agent: a })),
  ];

  function paint() {
    const all = rows(), q = $("#safe-q", root).value.trim().toLowerCase();
    const kinds = [...data.types.map((t) => t.type), "agent"].filter((t) => all.some((x) => x.type === t));
    if (filter && !kinds.includes(filter)) filter = "";
    $("#safe-chips", root).innerHTML = all.length ? ["", ...kinds].map((k) => `<button type="button" class="chip ${filter === k ? "on" : ""}" role="radio" aria-checked="${filter === k}" data-k="${k}">${k ? PLURAL[k] : "Tout"}</button>`).join("") : "";
    $$("[data-k]", root).forEach((b) => (b.onclick = () => { filter = b.dataset.k; haptic(4); paint(); }));
    const shown = all.filter((x) => (!filter || x.type === filter) && (!q || `${x.name} ${x.summary} ${x.hint}`.toLowerCase().includes(q)));
    if (!all.length) {
      list.innerHTML = `<div class="safe-empty">${icon("lock")}<p><b>Le coffre est vide.</b></p><p>Rangez-y un identifiant, une carte, une adresse ou une note avec le bouton « + ».</p></div>`;
      return;
    }
    if (!shown.length) { list.innerHTML = `<p class="note">Rien ne correspond.</p>`; return; }
    list.innerHTML = [...data.types.map((t) => t.type), "agent"].map((k) => {
      const part = shown.filter((x) => x.type === k);
      const title = k === "agent" ? (cfg.pc && cfg.pc !== data.pc ? `Clés des agents de ${esc(cfg.pc)}` : "Clés des agents") : PLURAL[k];
      return part.length ? `<section class="sec"><div class="sec-head"><h2 class="sec-title">${title}</h2></div><ul class="safe-list">${part.map((x) => `<li>
        <button type="button" class="safe-row vault-it" data-id="${esc(x.id)}" data-type="${k}"><span class="safe-ic ${k}">${icon(typeOf(k).icon)}</span>
        <span class="set-main"><b>${esc(x.name)}</b><small>${esc([x.summary, x.hint].filter(Boolean).join(" · ") || typeOf(k).name)}</small></span>${icon("chev")}</button></li>`).join("")}</ul></section>` : "";
    }).join("");
    $$(".vault-it", list).forEach((b) => (b.onclick = () => {
      const x = rows().find((r) => r.id === b.dataset.id && r.type === b.dataset.type);
      if (x) (x.type === "agent" ? agentSheet(x) : itemSheet(x));
    }));
  }

  async function load() {
    try {
      const [d, a] = await Promise.all([api.safe(), api.vaultList().catch(() => [])]);
      if (!alive) return;
      data = d; agents = a;
      $("#safe-lede", root).textContent = `Chiffré sur ${d.pc || "votre PC"}. Jamais envoyé à Claude.`;
      paint();
    } catch (e) { if (alive) list.innerHTML = `<p class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}</span></p>`; }
  }

  // ---------- déverrouillage : empreinte si le téléphone l'a, sinon le PIN
  function askPin(why) {
    return new Promise((res) => {
      let done = false;
      const f = el(`<form class="form" autocomplete="off"><label class="lbl" for="safe-pin">Code PIN</label>
        <input id="safe-pin" class="input mono" type="password" inputmode="numeric" autocomplete="off" required autofocus>
        <button type="submit" class="btn primary block">Afficher</button></form>`);
      const sh = sheet({ title: "Confirmer que c'est vous", sub: why, body: f, onClose: () => { if (!done) res(null); } });
      f.onsubmit = (e) => { e.preventDefault(); const v = $("#safe-pin", f).value; done = true; sh.close(); res(v); };
    });
  }
  async function reveal(item) {
    const r = await api.safeReveal({ id: item.id });   // déjà ouvert depuis moins de deux minutes : pas de question
    if (!r.need) return r.fields;
    if (bioOn()) {
      try { return (await api.safeReveal({ id: item.id, bio: await bioProof() })).fields; }
      catch (e) { toast(e.message, { kind: "err" }); }   // empreinte refusée ou annulée : le PIN reste possible
    }
    const pin = await askPin(item.name);
    if (!pin) return null;
    return (await api.safeReveal({ id: item.id, pin })).fields;
  }

  // ---------- une entrée
  function itemSheet(item) {
    const t = typeOf(item.type);
    let values = null, hideT = 0;
    const body = el(`<div class="safe-item">
      ${item.type === "card" ? `<div class="safe-card" aria-hidden="true"><span class="safe-card-n mono"></span><span class="safe-card-h"></span><span class="safe-card-x mono"></span></div>` : ""}
      ${item.hint ? `<p class="note"><span>${esc(item.hint)}</span></p>` : ""}
      <dl class="safe-fields"></dl>
      ${t.fields.some((f) => f.secret && item.filled.includes(f.key)) ? `<button type="button" class="btn primary block" data-a="show">${icon("eye")}<span>Afficher</span></button>` : ""}
      <div class="later-actions"><button type="button" class="btn ghost" data-a="edit">Modifier</button><button type="button" class="btn ghost" data-a="del">Supprimer</button></div></div>`);
    const paintFields = () => {
      const val = (f) => (values ? values[f.key] : item.visible[f.key]) || "";
      $(".safe-fields", body).innerHTML = t.fields.filter((f) => item.filled.includes(f.key)).map((f) => {
        const hidden = f.secret && !values;
        const text = hidden ? "••••••••" : f.key === "number" || f.key === "iban" ? spaced(val(f)) : val(f);
        return `<div class="safe-f ${f.kind}"><dt>${esc(f.label)}</dt><dd><span class="${hidden || f.kind === "number" || f.kind === "password" ? "mono" : ""}">${esc(text)}</span>
          <button type="button" class="icon-btn soft" data-sfcopy="${f.key}" aria-label="Copier : ${esc(f.label)}">${icon("copy")}</button></dd></div>`;
      }).join("");
      if (item.type === "card") {
        $(".safe-card-n", body).textContent = values?.number ? spaced(values.number) : (item.summary.split(" · ")[0] || "••••");
        $(".safe-card-h", body).textContent = item.visible.holder || item.name;
        $(".safe-card-x", body).textContent = item.visible.expiry || "";
      }
      $$("[data-sfcopy]", body).forEach((b) => (b.onclick = async () => {
        const f = t.fields.find((x) => x.key === b.dataset.sfcopy);
        try {
          if (f.secret && !values && !(await show())) return;
          const v = (values || item.visible)[f.key] || "";
          await copy(f.key === "number" || f.key === "iban" ? v.replace(/\s+/g, "") : v, f.label, f.secret);
        } catch (e) { toast(e.message, { kind: "err" }); }
      }));
      const s = $("[data-a=show] span", body); if (s) s.textContent = values ? "Masquer" : "Afficher";
    };
    const hide = () => { clearTimeout(hideT); values = null; if (body.isConnected) paintFields(); };
    const show = async () => {
      const got = await reveal(item);
      if (!got || !body.isConnected) return false;
      values = got; paintFields(); clearTimeout(hideT); hideT = setTimeout(hide, 60_000);
      return true;
    };
    const sh = sheet({ title: item.name, sub: t.name, body, onClose: () => { clearTimeout(hideT); values = null; api.safeLock().catch(() => {}); } });
    const b = $("[data-a=show]", body);
    if (b) b.onclick = async () => { try { if (values) hide(); else await show(); } catch (e) { toast(e.message, { kind: "err" }); } };
    $("[data-a=edit]", body).onclick = () => { sh.close(); formSheet(item.type, item); };
    $("[data-a=del]", body).onclick = async () => {
      if (!(await confirmSheet({ title: `Supprimer « ${item.name} » ?`, text: "L'entrée est retirée du coffre de ce PC.", ok: "Supprimer", danger: true }))) return;
      try { await api.safeDelete(item.id); sh.close(); toast("Supprimé du coffre."); load(); } catch (e) { toast(e.message, { kind: "err" }); }
    };
    paintFields();
  }

  function agentSheet(x) {
    const body = el(`<div class="safe-item"><p class="note"><span>Les agents reçoivent la valeur comme variable d'environnement <code>${esc(x.agent.env)}</code>. Ni l'IA ni l'application ne peuvent la relire.</span></p>
      ${x.agent.present ? "" : `<p class="note err"><span>La valeur est absente de ce PC.</span></p>`}
      <div class="later-actions"><button type="button" class="btn ghost" data-a="edit">Remplacer la valeur</button><button type="button" class="btn ghost" data-a="del">Supprimer</button></div></div>`);
    const sh = sheet({ title: x.name, sub: AGENT.name, body });
    $("[data-a=edit]", body).onclick = () => { sh.close(); agentForm(x); };
    $("[data-a=del]", body).onclick = async () => {
      if (!(await confirmSheet({ title: `Supprimer « ${x.name} » ?`, text: "La valeur est effacée du coffre de Windows. Les agents qui l'utilisent ne l'auront plus.", ok: "Supprimer", danger: true }))) return;
      try { await api.vaultDel(x.agent.name); sh.close(); toast("Supprimé du coffre."); load(); } catch (e) { toast(e.message, { kind: "err" }); }
    };
  }

  // ---------- ajout et modification
  function formSheet(type, item = null) {
    const t = typeOf(type);
    const input = (f) => {
      const keep = item && f.secret && item.filled.includes(f.key) ? "Inchangé" : f.kind === "month" ? "MM/AA" : "";
      const common = `id="sf-${f.key}" data-key="${f.key}" class="input ${f.kind === "number" || f.kind === "password" ? "mono" : ""}" placeholder="${keep}" autocomplete="${f.kind === "password" ? "new-password" : AUTO[f.key] || "off"}" spellcheck="false"`;
      if (f.kind === "multiline") return `<textarea ${common} rows="6"></textarea>`;
      const kind = f.kind === "password" ? "password" : f.kind === "date" ? "date" : f.kind === "email" ? "email" : f.kind === "tel" ? "tel" : "text";
      return `<input type="${kind}" ${common} ${f.kind === "number" || f.kind === "month" ? `inputmode="numeric"` : ""} maxlength="2000">`;
    };
    const identities = type === "card" ? data.items.filter((x) => x.type === "identity" && x.visible.address) : [];
    const form = el(`<form class="form safe-form" autocomplete="off" novalidate>
      <label class="lbl" for="sf-name">Nom</label><input id="sf-name" class="input" maxlength="120" placeholder="Comme vous voulez" autocomplete="off" required>
      ${identities.length ? `<label class="lbl" for="sf-from">Reprendre une adresse</label><select id="sf-from" class="input"><option value="">Choisir…</option>${identities.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("")}</select>` : ""}
      ${t.fields.map((f) => `<label class="lbl" for="sf-${f.key}">${esc(f.label)}</label>${input(f)}`).join("")}
      <label class="lbl" for="sf-hint">Quand s'en servir (facultatif)</label><input id="sf-hint" class="input" maxlength="300" placeholder="${HINTS[type] || ""}">
      <button type="submit" class="btn primary block">${icon("lock")}Ranger au coffre</button></form>`);
    if (item) {
      $("#sf-name", form).value = item.name; $("#sf-hint", form).value = item.hint || "";
      $$("[data-key]", form).forEach((i) => { i.value = item.visible[i.dataset.key] || ""; });
    }
    const from = $("#sf-from", form);
    if (from) from.onchange = () => {
      const x = identities.find((i) => i.id === from.value); if (!x) return;
      for (const k of ["address", "address2", "zip", "city", "region", "country"]) $(`#sf-${k}`, form).value = x.visible[k] || "";
      const h = $("#sf-holder", form); if (!h.value) h.value = [x.visible.firstname, x.visible.lastname].filter(Boolean).join(" ");
    };
    const sh = sheet({ title: item ? "Modifier" : t.name, sub: item ? t.name : "Chiffré sur le PC, jamais envoyé à Claude", body: form });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fields = {}; $$("[data-key]", form).forEach((i) => { fields[i.dataset.key] = i.value; });
      try {
        await api.safeSave({ id: item?.id, type, name: $("#sf-name", form).value, hint: $("#sf-hint", form).value, fields });
        $$("[data-key]", form).forEach((i) => { i.value = ""; });
        sh.close(); haptic(12); toast("Rangé au coffre."); load();
      } catch (x) { toast(x.message, { kind: "err" }); }
    };
  }

  function agentForm(x = null) {
    const form = el(`<form class="form" id="v-form" autocomplete="off">
      <label class="lbl" for="v-name">Nom</label><input id="v-name" class="input" required maxlength="120" placeholder="Comme vous voulez" autocomplete="off">
      <label class="lbl" for="v-label">Quand s'en servir (facultatif)</label><input id="v-label" class="input" maxlength="120" placeholder="Jeton GitHub pour l'agent Dev">
      <label class="lbl" for="v-val">Valeur</label><input id="v-val" class="input mono" type="password" required maxlength="8000" autocomplete="new-password" spellcheck="false">
      <button class="btn primary block" type="submit">${icon("lock")}Ranger au coffre</button></form>`);
    if (x) { $("#v-name", form).value = x.name; $("#v-name", form).readOnly = true; $("#v-label", form).value = x.agent.label || ""; }
    const sh = sheet({ title: AGENT.name, sub: "Donnée aux agents comme variable d'environnement, jamais relue", body: form });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const v = $("#v-val", form);
      try { await api.vaultSet($("#v-name", form).value.trim(), v.value, $("#v-label", form).value.trim() || undefined); v.value = ""; sh.close(); haptic(12); toast("Rangé au coffre."); load(); }
      catch (er) { toast(er.message, { kind: "err" }); }
    };
  }

  $("#safe-add", root).onclick = () => {
    haptic(8);
    const body = el(`<div class="safe-models">${[...data.types, AGENT].map((t) => `<button type="button" class="later-opt" data-t="${t.type}"><span class="safe-ic ${t.type}">${icon(t.icon)}</span><span><b>${esc(t.name)}</b></span></button>`).join("")}</div>`);
    const sh = sheet({ title: "Ajouter au coffre", body });
    $$("[data-t]", body).forEach((b) => (b.onclick = () => { sh.close(); b.dataset.t === "agent" ? agentForm() : formSheet(b.dataset.t); }));
  };
  $("#safe-q", root).oninput = paint;
  await load();
  return { leave: () => { alive = false; api.safeLock().catch(() => {}); } };
}
