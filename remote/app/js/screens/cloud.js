// Cloud de Claude (2.24) : lancer une tâche chez Anthropic, lui écrire, la rouvrir sur claude.ai.
// Claude ne donne pas la liste du cloud aux applications : on montre celles créées ou ajoutées ici, et les conversations de vos PC
// que l'application Claude reflète sur claude.ai.
import { api, cfg } from "../api.js";
import { $, $$, el, esc, skeleton, when, toast, haptic, sheet } from "../ui.js";
import { icon } from "../icons.js";
import { openTerminal } from "../term.js";

export async function render(root, { setBar, query }) {
  setBar({ title: "Cloud Claude", eyebrow: "Chez Anthropic", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll"><header class="page-head"><h1 class="display">Cloud Claude</h1>
      <p class="lede">La tâche tourne chez Anthropic, sur le dépôt GitHub du projet : elle continue même PC éteint.</p></header>
    <form class="form cl-new" id="cl-new">
      <label class="fld"><span>Nouvelle tâche</span><textarea name="task" rows="3" maxlength="4000" placeholder="Ex. Ajoute des tests à la page de connexion" required></textarea></label>
      <label class="fld"><span>Projet</span><select class="input" name="cwd" required></select></label>
      <div class="sheet-acts"><button type="submit" class="btn primary">${icon("globe")}Lancer dans le cloud</button>
        <button type="button" class="btn ghost" data-add>${icon("plus")}Ajouter par un lien</button></div>
    </form>
    <div id="cl-list">${skeleton(3)}</div></div>`;
  const form = $("#cl-new", root), sel = form.elements.cwd;
  const projects = (await api.projects().catch(() => [])).filter((p) => p.cwd && !p.read_only);
  sel.innerHTML = projects.map((p) => `<option value="${esc(p.cwd)}">${esc(p.name || p.id)}</option>`).join("") || `<option value="">Aucun projet sur ce PC</option>`;
  if (query.get("cwd") && projects.some((p) => p.cwd === query.get("cwd"))) sel.value = query.get("cwd");
  if (query.get("task")) form.elements.task.value = query.get("task");

  const row = (x, mine) => `<li class="set-row static cl-row"><span class="set-ic">${icon(mine ? "globe" : "pc")}</span>
      <span class="set-main"><b>${esc(x.title)}</b><small>${esc([x.project, mine ? x.source : x.pc, x.updated ? when(typeof x.updated === "number" ? new Date(x.updated).toISOString() : x.updated) : ""].filter(Boolean).join(" · "))}</small></span>
      ${mine ? `<button type="button" class="icon-btn" data-say="${esc(x.id)}" aria-label="Écrire à cette conversation">${icon("send")}</button>
      <button type="button" class="icon-btn" data-del="${esc(x.id)}" data-pc="${esc(x.pc || "")}" aria-label="Retirer de la liste">${icon("x")}</button>` : ""}
      <a class="icon-btn" href="${esc(x.url)}" target="_blank" rel="noopener" aria-label="Ouvrir sur claude.ai">${icon("chev")}</a></li>`;
  let data = { sessions: [], mirrored: [] };
  async function load() {
    const box = $("#cl-list", root);
    try { data = await api.hub.cloud(); } catch (e) { box.innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; return; }
    if (!box.isConnected) return;
    box.innerHTML = `<h2 class="group">Dans le cloud</h2>${data.sessions.length ? `<ul class="set-list">${data.sessions.map((x) => row(x, true)).join("")}</ul>`
        : `<p class="note">Rien pour l'instant. Lancez une tâche ci-dessus, ou collez le lien d'une conversation de claude.ai.</p>`}
      ${data.mirrored.length ? `<h2 class="group">Vos PC, visibles sur claude.ai</h2><ul class="set-list">${data.mirrored.slice(0, 20).map((x) => row(x, false)).join("")}</ul>` : ""}
      <p class="hint">La liste complète est sur <a href="https://claude.ai/code" target="_blank" rel="noopener">claude.ai/code</a>.</p>`;
    $$("[data-say]", box).forEach((b) => (b.onclick = () => say(data.sessions.find((x) => x.id === b.dataset.say))));
    $$("[data-del]", box).forEach((b) => (b.onclick = async () => {
      const x = data.sessions.find((y) => y.id === b.dataset.del); haptic(8);
      try {
        await api.hub.cloudAct("remove", { id: x.id }, x.pc); load();
        toast("Retirée de la liste. Elle reste sur claude.ai.", { action: "Annuler", onAction: async () => { await api.hub.cloudAct("add", { link: x.url, title: x.title }, x.pc); load(); } });
      } catch (e) { toast(e.message, { kind: "err" }); }
    }));
  }
  function say(x) {
    const body = el(`<form class="form"><textarea class="input" rows="4" maxlength="20000" required aria-label="Message"></textarea>
      <p class="note">La réponse se lit sur claude.ai : le message est mis dans la file de la conversation.</p>
      <button class="btn primary block" type="submit">${icon("send")}Envoyer</button></form>`);
    const sh = sheet({ title: x.title, sub: "Écrire à la conversation cloud", body });
    body.onsubmit = async (e) => {
      e.preventDefault(); const btn = $("button", body); btn.disabled = true;
      try { await api.hub.cloudAct("send", { id: x.id, message: $("textarea", body).value.trim() }, x.pc); sh.close(); haptic(10); toast("Message envoyé.", { action: "Ouvrir", onAction: () => window.open(x.url, "_blank", "noopener") }); load(); }
      catch (err) { toast(err.message, { kind: "err" }); btn.disabled = false; }
    };
  }
  $("[data-add]", form).onclick = () => {
    const body = el(`<form class="form"><label class="fld"><span>Lien de la conversation</span><input name="link" placeholder="https://claude.ai/code/session_…" required></label>
      <label class="fld"><span>Nom (facultatif)</span><input name="title" maxlength="90"></label><button class="btn primary block" type="submit">${icon("check")}Ajouter</button></form>`);
    const sh = sheet({ title: "Ajouter une conversation cloud", body });
    body.onsubmit = async (e) => {
      e.preventDefault();
      try { await api.hub.cloudAct("add", { link: body.elements.link.value.trim(), title: body.elements.title.value.trim() }); sh.close(); haptic(8); toast("Ajoutée."); load(); }
      catch (err) { toast(err.message, { kind: "err" }); }
    };
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const cwd = sel.value, task = form.elements.task.value.trim(), btn = $("button[type=submit]", form);
    if (!cwd || !task) return;
    btn.disabled = true;
    try {
      // le terminal montre ce que Claude demande : c'est vous qui répondez (première configuration, confiance du dossier)
      const r = await api.hub.cloudAct("new", { cwd, task }, cfg.pc);   // même PC que le terminal qui suit
      haptic(10); form.elements.task.value = "";
      await openTerminal({ cwd, name: `Cloud · ${r.project}`, id: r.pty, onClose: () => load() });
      let n = 0; const t = setInterval(() => { load(); if (++n > 5 || !root.isConnected) clearInterval(t); }, 4000);
    } catch (err) { toast(err.message, { kind: "err" }); }
    btn.disabled = false;
  };
  await load();
}
