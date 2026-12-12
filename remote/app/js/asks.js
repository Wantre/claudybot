// Questions et demandes de secret posées par un agent (outils ask_user / secret_request, remote/server/agentlink.py).
// Utilisé dans le chat (événements « ask » / « secret ») et dans Notifications (liste « À décider »).
import { api } from "./api.js";
import { el, esc, toast, haptic } from "./ui.js";
import { icon } from "./icons.js";

const parse = (x) => { if (x && typeof x === "object") return x; try { return JSON.parse(x); } catch { return {}; } };

export function askCard(p, { onDone, compact } = {}) {
  const d = { ...parse(p.input), ...p };
  const who = d.agent ? esc(d.agent) : "Claude";
  if (d.kind === "secret") {
    const c = el(`<form class="perm ask ${compact ? "compact" : ""}" data-ask="${esc(d.id)}" autocomplete="off">
      <div class="perm-head"><span class="perm-ic">${icon("lock")}</span><div><p class="eyebrow">${who} demande un secret</p><h2>${esc(d.label || d.name)}</h2></div></div>
      ${d.description ? `<p class="ask-txt">${esc(d.description)}</p>` : ""}
      ${Array.isArray(d.fields) && d.fields.length ? `<div class="ask-field ask-form">${d.fields.map((f) => `<label class="lbl">${esc(f.label || f.name)}
        <input class="input${f.secret ? " mono" : ""}" type="${f.secret ? "password" : "text"}" name="${esc(f.name)}" maxlength="8000" autocomplete="off" spellcheck="false" autocapitalize="off"></label>`).join("")}</div>
      <p class="note">Rangé dans le coffre de Windows (${d.fields.map((f) => esc(f.name)).join(", ")}). L'agent ne voit jamais les valeurs ; il les reçoit comme variables dans ses prochains tours.</p>`
      : `<label class="ask-field"><span class="sr-only">${esc(d.label || d.name)}</span><input type="password" name="v" required maxlength="8000" placeholder="Coller la valeur" autocomplete="off" spellcheck="false"></label>
      <p class="note">Rangé dans le coffre de Windows sous ${esc(d.name)}. L'agent ne le voit jamais ; il le reçoit comme variable dans ses prochains tours.</p>`}
      <div class="perm-acts"><button type="button" class="btn ghost" data-skip>Ne pas fournir</button><button class="btn primary" type="submit">${icon("check")}Ranger au coffre</button></div>
      <p class="perm-done" hidden role="status"></p></form>`);
    const finish = (txt) => { c.classList.add("decided"); c.querySelector(".perm-acts").hidden = true; c.querySelector(".ask-field").hidden = true;
      const s = c.querySelector(".perm-done"); s.hidden = false; s.innerHTML = txt; onDone?.(); };
    c.onsubmit = async (e) => { e.preventDefault(); haptic(12);
      let v;
      if (Array.isArray(d.fields) && d.fields.length) {
        v = {}; c.querySelectorAll(".ask-form input").forEach((i) => { if (i.value) v[i.name] = i.value; i.value = ""; });
        if (!Object.keys(v).length) return toast("Remplissez au moins un champ.");
      } else { const inp = c.querySelector("input"); v = inp.value; inp.value = ""; }
      const r = await api.answerAsk(d.id, { value: v }).catch((x) => ({ ok: false, error: x.message }));
      r.ok ? finish(`${icon("check")}Rangé au coffre`) : toast(r.error || "Déjà traité ou délai dépassé.", { kind: "err" }); };
    c.querySelector("[data-skip]").onclick = () => finish(`${icon("x")}Non fourni`);
    return c;
  }
  if (Array.isArray(d.fields) && d.fields.length) return formCard(d, who, { onDone, compact });
  const opts = Array.isArray(d.options) ? d.options : [];
  const c = el(`<div class="perm ask ${compact ? "compact" : ""}" data-ask="${esc(d.id)}">
    <div class="perm-head"><span class="perm-ic">${icon("chat")}</span><div><p class="eyebrow">${who} vous demande</p><h2>${esc(d.question || "")}</h2></div></div>
    ${!d.detail ? "" : d.plain ? `<p class="ask-note">${esc(d.detail)}</p>` : `<pre class="ask-cmd" tabindex="0"><code>${esc(d.detail)}</code></pre>`}
    ${d.red ? `<p class="perm-red">${icon("alert")}<span>${esc(d.red)} : toujours demandé, même avec « Tout autoriser ».</span></p>` : ""}
    <div class="ask-opts" role="group">${opts.map((o, i) => `<button type="button" class="chip-opt" data-o="${i}" aria-pressed="false">${esc(o)}</button>`).join("")}</div>
    ${d.custom || !opts.length ? `<label class="ask-field"><span class="sr-only">Réponse libre</span><input name="free" maxlength="2000" placeholder="${opts.length ? "Ou répondre autrement…" : "Votre réponse"}"></label>` : ""}
    <div class="perm-acts">${d.multi || d.custom || !opts.length ? `<button type="button" class="btn primary" data-send>${icon("check")}Répondre</button>` : ""}</div>
    <p class="perm-done" hidden role="status"></p></div>`);
  const send = async (ans) => {
    c.querySelectorAll("button").forEach((b) => (b.disabled = true)); haptic(12);
    const r = await api.answerAsk(d.id, { answer: ans }).catch(() => ({ ok: false }));
    if (!r.ok) { toast("Déjà répondu ou délai dépassé."); c.querySelectorAll("button").forEach((b) => (b.disabled = false)); return; }
    c.classList.add("decided"); c.querySelector(".perm-acts").hidden = true; c.querySelector(".ask-field")?.setAttribute("hidden", "");
    const s = c.querySelector(".perm-done"); s.hidden = false; s.innerHTML = `${icon("check")}${esc(Array.isArray(ans) ? ans.join(", ") : ans)}`; onDone?.();
  };
  c.querySelectorAll("[data-o]").forEach((b) => (b.onclick = () => {
    if (!d.multi && !d.custom) return send(opts[+b.dataset.o]);
    if (!d.multi) c.querySelectorAll("[data-o]").forEach((x) => x.setAttribute("aria-pressed", "false"));
    b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true");
  }));
  c.querySelector("[data-send]")?.addEventListener("click", () => {
    const sel = [...c.querySelectorAll('[data-o][aria-pressed="true"]')].map((b) => opts[+b.dataset.o]);
    const free = c.querySelector("input[name=free]")?.value.trim();
    const ans = d.multi ? [...sel, ...(free ? [free] : [])] : (free || sel[0]);
    if (!ans || (Array.isArray(ans) && !ans.length)) return toast("Choisissez ou écrivez une réponse.");
    send(ans);
  });
  return c;
}

// Formulaire (ask_user avec fields, 2.14.0) : plusieurs champs typés, une seule réponse {nom: valeur}.
function formCard(d, who, { onDone, compact } = {}) {
  const star = (f) => (f.required ? ` <span class="err" aria-hidden="true">*</span>` : "");
  const field = (f) => {
    const nm = esc(f.name), lab = esc(f.label || f.name), ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : "", rq = f.required ? " required" : "";
    if (f.type === "bool") return `<label class="chk"><input type="checkbox" name="${nm}"> ${lab}</label>`;
    if (f.type === "long") return `<label class="fld"><span>${lab}${star(f)}</span><textarea class="input" name="${nm}" rows="3" maxlength="4000"${ph}${rq}></textarea></label>`;
    if (f.type === "choice") return `<label class="fld"><span>${lab}${star(f)}</span><select class="input" name="${nm}"${rq}><option value="">Choisir…</option>${f.options.map((o) => `<option>${esc(o)}</option>`).join("")}</select></label>`;
    if (f.type === "multi") return `<fieldset class="fld"><legend>${lab}${star(f)}</legend><div class="ask-opts">${f.options.map((o) => `<label class="chk"><input type="checkbox" data-multi="${nm}" value="${esc(o)}"> ${esc(o)}</label>`).join("")}</div></fieldset>`;
    const t = f.type === "number" ? "number" : f.type === "date" ? "date" : "text";
    return `<label class="fld"><span>${lab}${star(f)}</span><input class="input" type="${t}" name="${nm}"${t === "number" ? ' step="any" inputmode="decimal"' : ""} maxlength="4000"${ph}${rq}></label>`;
  };
  const c = el(`<form class="perm ask ${compact ? "compact" : ""}" data-ask="${esc(d.id)}" novalidate>
    <div class="perm-head"><span class="perm-ic">${icon("chat")}</span><div><p class="eyebrow">${who} vous demande</p><h2>${esc(d.question || "")}</h2></div></div>
    <div class="ask-field ask-form form">${d.fields.map(field).join("")}</div>
    <p class="note err-line" role="alert" hidden></p>
    <div class="perm-acts"><button class="btn primary" type="submit">${icon("check")}${esc(d.submit || "Envoyer")}</button></div>
    <p class="perm-done" hidden role="status"></p></form>`);
  c.onsubmit = async (e) => {
    e.preventDefault();
    const out = {}, miss = [];
    for (const f of d.fields) {
      let v;
      if (f.type === "bool") v = !!c.querySelector(`[name="${CSS.escape(f.name)}"]`).checked;
      else if (f.type === "multi") { v = [...c.querySelectorAll(`[data-multi="${CSS.escape(f.name)}"]:checked`)].map((i) => i.value); if (!v.length) v = null; }
      else { const raw = c.querySelector(`[name="${CSS.escape(f.name)}"]`).value.trim(); v = raw === "" ? null : f.type === "number" ? Number(raw.replace(",", ".")) : raw;
        if (f.type === "number" && v !== null && !Number.isFinite(v)) { miss.push((f.label || f.name) + " (nombre)"); continue; } }
      if (v === null) { if (f.required) miss.push(f.label || f.name); continue; }
      out[f.name] = v;
    }
    const er = c.querySelector(".err-line");
    if (miss.length) { er.textContent = "À remplir : " + miss.join(", ") + "."; er.hidden = false; return; }
    er.hidden = true; haptic(12); c.querySelectorAll("button,input,select,textarea").forEach((x) => (x.disabled = true));
    const r = await api.answerAsk(d.id, { answer: out }).catch(() => ({ ok: false }));
    if (!r.ok) { toast("Réponse refusée, déjà donnée ou délai dépassé.", { kind: "err" }); c.querySelectorAll("button,input,select,textarea").forEach((x) => (x.disabled = false)); return; }
    c.classList.add("decided"); c.querySelector(".perm-acts").hidden = true; c.querySelector(".ask-field").hidden = true;
    const s = c.querySelector(".perm-done"); s.hidden = false;
    s.innerHTML = `${icon("check")}` + d.fields.filter((f) => f.name in out).map((f) => `${esc(f.label || f.name)} : ${esc(Array.isArray(out[f.name]) ? out[f.name].join(", ") : typeof out[f.name] === "boolean" ? (out[f.name] ? "oui" : "non") : String(out[f.name]))}`).join(" · ");
    onDone?.();
  };
  return c;
}

export function resolveAsk(root, id, answered, late) {
  const c = root.querySelector(`[data-ask="${CSS.escape(id)}"]`); if (!c || c.classList.contains("decided")) return;
  c.classList.add("decided"); const a = c.querySelector(".perm-acts"); if (a) a.hidden = true; c.querySelector(".ask-field")?.setAttribute("hidden", "");
  const s = c.querySelector(".perm-done"); s.hidden = false;
  if (late) s.innerHTML = `${icon("clock")}<span>Claude continue sans attendre. <a href="#/notifications">Vous pouvez encore décider</a></span>`;
  else s.textContent = answered ? "Répondu" : "Sans réponse (délai dépassé)";
}
