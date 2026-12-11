// Extensions : plugins (installés, catalogue des marketplaces, quarantaine), marketplaces Git, connecteurs MCP
// (état, ajout stdio / HTTP, OAuth depuis le téléphone, test réel d'un outil). Rien ne s'active sans analyse ;
// un plugin dont l'analyse n'est pas saine reste désactivé jusqu'à votre accord. Les secrets vont au coffre du PC.
import { $, $$, el, esc, toast, haptic, skeleton, sheet, confirmSheet } from "../ui.js";
import { icon } from "../icons.js";
import { cb } from "../claudy/api.js";
import { connectorsView } from "../connectors.js";

const LV = { ok: ["Rien de suspect", "ok"], low: ["Accès réseau ou code dynamique", "ok"], med: ["À relire", "warn"], high: ["Risque élevé", "err"], unknown: ["Analyse après téléchargement", "warn"] };
const ST = { connected: ["Connecté", "ok"], auth: ["Connexion requise", "warn"], pending: ["En attente", "warn"], failed: ["En échec", "err"], unknown: ["État inconnu", ""] };
const TABS = [["mcp", "Connecteurs"], ["plugins", "Plugins"], ["catalogue", "Catalogue de plugins"]];

function auditHTML(a) {
  if (!a) return "";
  const [l, c] = LV[a.level] || LV.unknown;
  return `<p class="sk-audit ${c}">${icon("shield")}Analyse : ${esc(l)}${a.files != null ? ` · ${a.files} fichier${a.files > 1 ? "s" : ""}` : ""}</p>
    ${a.summary ? `<p class="note">${esc(a.summary)}</p>` : ""}
    ${(a.findings || []).slice(0, 8).map((f) => `<p class="note mono ex-find ${f.level}">${esc(f.file)}${f.line ? ":" + f.line : ""} — ${esc(f.why)}</p>`).join("")}`;
}

export async function render(root, { setBar, query }) {
  let tab = query.get("tab") || "mcp";
  setBar({ title: "Extensions", eyebrow: "Plugins et connecteurs", back: true, fab: false, tabbar: false });
  root.innerHTML = `<div class="scroll"><div class="seg ex-tabs" role="tablist" aria-label="Extensions">${TABS.map(([k, n]) =>
    `<button type="button" role="tab" data-t="${k}" aria-selected="${k === tab}" class="${k === tab ? "on" : ""}">${n}</button>`).join("")}</div>
    <div id="ex-body"></div></div>`;
  const body = $("#ex-body", root);
  const go = (t) => { tab = t; history.replaceState(null, "", `#/extensions?tab=${t}`); $$("[data-t]", root).forEach((b) => { b.classList.toggle("on", b.dataset.t === t); b.setAttribute("aria-selected", String(b.dataset.t === t)); }); paint(); };
  $$("[data-t]", root).forEach((b) => (b.onclick = () => go(b.dataset.t)));
  const paint = () => ({ plugins, catalogue, mcp }[tab] || mcp)();

  // ------------------------------------------------------------ plugins installés
  async function plugins() {
    body.innerHTML = `<ul class="set-list">${skeleton(4)}</ul>`;
    let d; try { d = await cb.plugins(); } catch (e) { body.innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; return; }
    if (d.error) { body.innerHTML = `<p class="note" role="alert">Claude Code n'a pas répondu : ${esc(d.error)}</p>`; return; }
    const rev = d.installed.filter((p) => p.review);
    body.innerHTML = `${rev.length ? `<section class="ex-q"><h3>${icon("shield")}Quarantaine · ${rev.length}</h3><p class="note">Installés mais désactivés : l'analyse a trouvé des points à relire. Rien ne s'exécute tant que vous n'avez pas décidé.</p>
        <ul class="set-list">${rev.map((p) => row(p)).join("")}</ul></section>` : ""}
      <section><h3 class="ex-h">Installés · ${d.installed.length - rev.length}</h3>
      <ul class="set-list">${d.installed.filter((p) => !p.review).map((p) => row(p)).join("") || `<li class="note">Aucun plugin. Ouvrez le Catalogue pour en installer un.</li>`}</ul></section>
      <button type="button" class="btn block" id="ex-cat">${icon("search")}Parcourir le catalogue</button>`;
    $("#ex-cat", body).onclick = () => go("catalogue");
    $$("[data-pl]", body).forEach((b) => (b.onclick = () => pluginSheet(d.installed.find((p) => p.id === b.dataset.pl))));
    $$("[data-tg]", body).forEach((b) => (b.onclick = async () => {
      const p = d.installed.find((x) => x.id === b.dataset.tg), on = !p.enabled; b.disabled = true;
      await act(on ? "enable" : "disable", p.id); b.disabled = false;
    }));
  }
  const row = (p) => `<li class="set-row sk-it"><button type="button" class="sk-open" data-pl="${esc(p.id)}"><span class="set-ic">${icon(p.review ? "shield" : "puzzle")}</span>
      <span class="set-main"><b>${esc(p.id.split("@")[0])}</b><small>${esc(p.id.split("@")[1] || "")} · v${esc(p.version || "?")}${p.manageable ? "" : p.id.endsWith("@builtin") ? " · intégré à Claude Code" : " · synchronisé par claude.ai"}${p.review ? " · " + esc((LV[p.review.level] || LV.unknown)[0]) : ""}</small></span></button>
      ${p.manageable && !p.review ? `<button type="button" class="switch-btn" role="switch" aria-checked="${!!p.enabled}" aria-label="Activer ${esc(p.id)}" data-tg="${esc(p.id)}"><span class="switch ${p.enabled ? "on" : ""}" aria-hidden="true"><i></i></span></button>` : ""}</li>`;

  async function act(action, id, extra = {}) {
    try {
      const r = await cb.pluginAction(action, id, extra);
      if (r.needs_confirm) {
        const b = el(`<div>${auditHTML(r.audit)}${r.review ? `<p class="note">En quarantaine depuis ${esc(r.review.since?.slice(0, 16).replace("T", " ") || "")}.</p>` : ""}</div>`);
        if (!(await confirmSheet({ title: action === "install" ? "Installer malgré l'analyse ?" : "Activer malgré l'analyse ?", body: b, text: "Ce plugin pourra exécuter ce qui est signalé ci-dessus.", ok: action === "install" ? "Installer quand même" : "Activer quand même", danger: true }))) return null;
        return act(action, id, { ...extra, confirm_risk: true });
      }
      if (!r.ok) { toast(r.message || "Claude Code a refusé l'opération.", { kind: "err" }); return r; }
      haptic(8);
      toast(r.disabled_for_review ? "Installé puis mis en quarantaine : l'analyse demande votre relecture." : { install: "Installé et activé.", uninstall: "Retiré.", enable: "Activé.", disable: "Désactivé.", update: "Mis à jour." }[action]);
      paint(); return r;
    } catch (e) { toast(e.message, { kind: "err" }); return null; }
  }

  async function pluginSheet(p) {
    const b = el(`<div class="ex-detail"><p class="note">Chargement de l'analyse…</p></div>`);
    const sh = sheet({ title: p.id.split("@")[0], sub: `${p.id.split("@")[1] || ""} · v${p.version || "?"}`, body: b });
    let a = null; try { a = await cb.pluginAudit(p.id); } catch { /* analyse indisponible */ }
    b.innerHTML = `${p.review ? `<p class="sk-audit warn">${icon("shield")}En quarantaine : désactivé jusqu'à votre accord.</p>` : ""}${auditHTML(a || p.review)}
      ${p.manageable ? `<div class="ex-acts">
        ${p.review ? `<button type="button" class="btn danger" data-a="enable">${icon("check")}Activer quand même</button>` : `<button type="button" class="btn" data-a="${p.enabled ? "disable" : "enable"}">${icon(p.enabled ? "pause" : "play")}${p.enabled ? "Désactiver" : "Activer"}</button>`}
        <button type="button" class="btn" data-a="update">${icon("refresh")}Mettre à jour</button>
        <button type="button" class="btn danger" data-a="uninstall">${icon("trash")}Retirer</button></div>`
        : `<p class="note">${p.id.endsWith("@builtin") ? "Ce plugin fait partie de Claude Code : il ne se retire pas." : "Ce plugin est synchronisé depuis votre compte claude.ai : il se gère sur claude.ai."}</p>`}`;
    $$("[data-a]", b).forEach((x) => (x.onclick = async () => {
      const a2 = x.dataset.a;
      if (a2 === "uninstall" && !(await confirmSheet({ title: "Retirer ce plugin ?", text: `« ${p.id} » sera désinstallé. Vous pourrez le réinstaller depuis le catalogue.`, ok: "Retirer", danger: true }))) return;
      x.disabled = true; x.classList.add("busy");
      const r = await act(a2, p.id, a2 === "enable" && p.review ? {} : {});
      if (r && (r.ok || r.needs_confirm === undefined)) sh.close(); else x.disabled = false;
    }));
  }

  // ------------------------------------------------------------ catalogue + marketplaces
  let cq = "", cm = "", off = 0;
  async function catalogue() {
    body.innerHTML = `<input class="input" id="ex-q" type="search" placeholder="Chercher un plugin (nom, usage…)" aria-label="Chercher un plugin" value="${esc(cq)}">
      <div class="ex-mk" id="ex-mk" role="radiogroup" aria-label="Marketplace"></div><p class="note" id="ex-sum">Chargement du catalogue…</p>
      <ul class="set-list" id="ex-list">${skeleton(6)}</ul><button type="button" class="btn block" id="ex-more" hidden>Voir plus</button>
      <section class="ex-mks"><h3 class="ex-h">Marketplaces</h3><ul class="set-list" id="ex-mkl"></ul>
      <form class="ex-add card" id="ex-add" autocomplete="off"><b>Ajouter une marketplace</b><small class="note">Dépôt GitHub (auteur/dépôt) ou adresse Git https. Ses plugins seront analysés avant activation.</small>
        <input class="input mono" id="ex-src" required placeholder="auteur/depot ou https://…" spellcheck="false" aria-label="Source de la marketplace"><button class="btn primary" type="submit">${icon("plus")}Ajouter</button></form></section>`;
    const list = $("#ex-list", body);
    const load = async (more = false) => {
      if (!more) { off = 0; list.innerHTML = skeleton(6); }
      let d; try { d = await cb.pluginCatalog(cq, cm, off); } catch (e) { list.innerHTML = `<li class="note" role="alert">${esc(e.message)}</li>`; return; }
      if (!body.isConnected || tab !== "catalogue") return;
      if (d.error) { list.innerHTML = `<li class="note" role="alert">Claude Code n'a pas répondu : ${esc(d.error)}</li>`; return; }
      $("#ex-mk", body).innerHTML = [["", "Toutes"], ...d.marketplaces.map((m) => [m.name, `${m.name}${m.count ? " · " + m.count : ""}`])].map(([v, n]) =>
        `<button type="button" role="radio" class="chip ${v === cm ? "on" : ""}" aria-checked="${v === cm}" data-m="${esc(v)}">${esc(n)}</button>`).join("");
      $$("[data-m]", body).forEach((b) => (b.onclick = () => { cm = b.dataset.m; load(); }));
      $("#ex-mkl", body).innerHTML = d.marketplaces.map((m) => `<li class="set-row"><span class="set-ic">${icon("store")}</span><span class="set-main"><b>${esc(m.name)}</b><small>${esc(typeof m.source === "string" ? m.source : m.source?.repo || m.source?.url || "")}${m.count ? ` · ${m.count} plugins` : ""}</small></span>
        ${m.builtin ? "" : `<button type="button" class="icon-btn" data-up="${esc(m.name)}" aria-label="Mettre à jour ${esc(m.name)}">${icon("refresh")}</button><button type="button" class="icon-btn" data-rm="${esc(m.name)}" aria-label="Retirer ${esc(m.name)}">${icon("trash")}</button>`}</li>`).join("");
      $$("[data-up]", body).forEach((b) => (b.onclick = async () => { b.disabled = true; try { const r = await cb.marketplace("update", { name: b.dataset.up }); toast(r.ok ? "Marketplace à jour." : r.message, { kind: r.ok ? "" : "err" }); load(); } catch (e) { toast(e.message, { kind: "err" }); } b.disabled = false; }));
      $$("[data-rm]", body).forEach((b) => (b.onclick = async () => {
        if (!(await confirmSheet({ title: "Retirer cette marketplace ?", text: `« ${b.dataset.rm} » ne sera plus proposée. Les plugins déjà installés restent.`, ok: "Retirer", danger: true }))) return;
        try { const r = await cb.marketplace("remove", { name: b.dataset.rm }); toast(r.ok ? "Marketplace retirée." : r.message, { kind: r.ok ? "" : "err" }); if (cm === b.dataset.rm) cm = ""; load(); } catch (e) { toast(e.message, { kind: "err" }); }
      }));
      const items = d.available.map((p) => `<li class="set-row sk-it"><button type="button" class="sk-open" data-av="${esc(p.id)}"><span class="set-ic">${icon("puzzle")}</span>
        <span class="set-main"><b>${esc(p.name)}</b><small>${esc(p.description || "")}</small><small class="mono">${esc(p.marketplace)}${p.version ? " · v" + esc(p.version) : ""}</small></span></button>
        ${p.installed ? `<span class="pill ok">Installé</span>` : `<button type="button" class="btn small" data-in="${esc(p.id)}">Installer</button>`}</li>`).join("");
      if (more) list.insertAdjacentHTML("beforeend", items); else list.innerHTML = items || `<li class="note">Aucun plugin${cq ? ` pour « ${esc(cq)} »` : ""}.</li>`;
      off += d.available.length;
      $("#ex-sum", body).textContent = `${d.total} plugin${d.total > 1 ? "s" : ""}${cq ? ` pour « ${cq} »` : ""}${cm ? ` · ${cm}` : ""}`;
      $("#ex-more", body).hidden = off >= d.total;
      const all = d.available;
      $$("[data-in]", list).forEach((b) => (b.onclick = async () => { b.disabled = true; b.textContent = "Analyse…"; const r = await act("install", b.dataset.in); if (!r || !r.ok) { b.disabled = false; b.textContent = "Installer"; } }));
      $$("[data-av]", list).forEach((b) => (b.onclick = () => availSheet(all.find((x) => x.id === b.dataset.av) || { id: b.dataset.av, name: b.dataset.av })));
    };
    let t = 0;
    $("#ex-q", body).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { cq = e.target.value.trim(); load(); }, 300); };
    $("#ex-more", body).onclick = () => load(true);
    $("#ex-add", body).onsubmit = async (e) => {
      e.preventDefault(); const bt = $("#ex-add button", body); bt.disabled = true; bt.textContent = "Ajout…";
      try { const r = await cb.marketplace("add", { source: $("#ex-src", body).value.trim() }); toast(r.ok ? "Marketplace ajoutée." : r.message, { kind: r.ok ? "" : "err" }); if (r.ok) { $("#ex-src", body).value = ""; load(); } }
      catch (err) { toast(err.message, { kind: "err" }); }
      bt.disabled = false; bt.innerHTML = `${icon("plus")}Ajouter`;
    };
    load();
  }
  async function availSheet(p) {
    const b = el(`<div class="ex-detail"><p>${esc(p.description || "")}</p>${p.source ? `<p class="note mono">Source : ${esc(p.source)}</p>` : ""}<p class="note">Analyse…</p></div>`);
    const sh = sheet({ title: p.name, sub: p.marketplace || "", body: b });
    let a = null; try { a = await cb.pluginAudit(p.id); } catch { /* */ }
    $(".note:last-child", b).remove(); b.insertAdjacentHTML("beforeend", auditHTML(a) + (p.installed ? `<p class="pill ok">Déjà installé</p>` : `<button type="button" class="btn primary block" data-i>${icon("download")}Installer</button>
      <p class="note">S'il n'est pas sain une fois téléchargé, il reste désactivé (quarantaine) jusqu'à votre accord.</p>`));
    const bi = $("[data-i]", b); if (bi) bi.onclick = async () => { bi.disabled = true; bi.textContent = "Installation…"; const r = await act("install", p.id); if (r && r.ok) sh.close(); else { bi.disabled = false; bi.innerHTML = `${icon("download")}Installer`; } };
  }

  // ------------------------------------------------------------ connecteurs MCP
  function mcp() { return connectorsView(body, { local: mcpLocal, connectPc: (s) => oauthSheet(s) }); }
  async function mcpLocal(body) {
    body.innerHTML = `<ul class="set-list">${skeleton(2)}</ul>`;
    let d; try { d = await cb.mcpList(); } catch (e) { body.innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; return; }
    if (!body.isConnected) return;
    body.innerHTML = `<ul class="set-list" id="ex-mcp">${(d.servers || []).map((s) => { const [l, c] = ST[s.status] || ST.unknown;
        return `<li class="set-row sk-it"><button type="button" class="sk-open" data-s="${esc(s.name)}"><span class="set-ic">${icon(s.type === "stdio" ? "terminal" : "globe")}</span>
          <span class="set-main"><b>${esc(s.name)}</b><small class="mono">${esc(s.type)} · ${esc(s.url || s.command || "")}</small></span></button><span class="pill ${c}">${esc(l)}</span></li>`; }).join("")
        || `<li class="note">Aucun serveur ajouté à la main sur ce PC.</li>`}</ul>
      <div class="ex-acts"><button type="button" class="btn primary" id="ex-add-mcp">${icon("plus")}Ajouter</button><button type="button" class="btn" id="ex-oauth">${icon("lock")}Connexion OAuth</button></div>
      <p class="note">Les jetons et clés vont dans le coffre de ce PC ; la configuration de Claude Code n'en garde qu'une référence.</p>`;
    $$("[data-s]", body).forEach((b) => (b.onclick = () => mcpSheet(d.servers.find((s) => s.name === b.dataset.s))));
    $("#ex-add-mcp", body).onclick = addMcp;
    $("#ex-oauth", body).onclick = () => oauthSheet();
  }
  async function mcpSheet(s) {
    const [l, c] = ST[s.status] || ST.unknown;
    const b = el(`<div class="ex-detail"><p class="sk-audit ${c}">${icon("plug")}${esc(l)}${s.oauth ? " · connecté par OAuth" : ""} · portée ${esc(s.scope)}</p>
      <p class="note mono">${esc(s.type)} · ${esc(s.url || [s.command, ...(s.args || [])].join(" "))}</p>
      <h3 class="ex-h">Outils</h3><ul class="set-list" id="ex-tools"><li class="note">Connexion au serveur…</li></ul>
      <div class="ex-acts">${s.status === "auth" || (s.type !== "stdio" && s.url) ? `<button type="button" class="btn" data-o>${icon("lock")}${s.oauth ? "Reconnecter (OAuth)" : "Connecter (OAuth)"}</button>` : ""}
      ${["user", "local", "project"].includes(s.scope) ? `<button type="button" class="btn danger" data-rm>${icon("trash")}Retirer</button>` : ""}</div></div>`);
    const sh = sheet({ title: s.name, sub: "Connecteur MCP", body: b });
    const bo = $("[data-o]", b); if (bo) bo.onclick = () => { sh.close(); oauthSheet(s); };
    const br = $("[data-rm]", b); if (br) br.onclick = async () => {
      if (!(await confirmSheet({ title: "Retirer ce connecteur ?", text: `« ${s.name} » sera retiré de Claude Code, avec ses clés et jetons du coffre.`, ok: "Retirer", danger: true }))) return;
      try { const r = await cb.mcpRemove(s.name, s.scope); toast(r.ok ? "Connecteur retiré." : r.message, { kind: r.ok ? "" : "err" }); sh.close(); mcp(); } catch (e) { toast(e.message, { kind: "err" }); }
    };
    const ul = $("#ex-tools", b);
    let t; try { t = await cb.mcpTools(s.name); } catch (e) { t = { ok: false, error: e.message }; }
    if (!t.ok) { ul.innerHTML = `<li class="note" role="alert">${esc(t.error || "Impossible de joindre le serveur.")}</li>`; return; }
    ul.innerHTML = t.tools.map((x) => `<li class="set-row sk-it"><button type="button" class="sk-open" data-tool="${esc(x.name)}"><span class="set-ic">${icon(x.destructive ? "warn" : "bolt")}</span>
      <span class="set-main"><b>${esc(x.title || x.name)}</b><small>${esc(x.description.slice(0, 140))}</small></span></button><span class="pill">${x.read_only ? "lecture" : "Essayer"}</span></li>`).join("") || `<li class="note">Ce serveur n'expose aucun outil.</li>`;
    ul.insertAdjacentHTML("beforebegin", `<p class="note">${esc(t.server?.name || "")} ${esc(t.server?.version || "")} · ${t.tools.length} outil${t.tools.length > 1 ? "s" : ""}</p>`);
    $$("[data-tool]", ul).forEach((x) => (x.onclick = () => toolSheet(s, t.tools.find((y) => y.name === x.dataset.tool))));
  }
  function toolSheet(s, tool) {
    const props = Object.entries(tool.schema?.properties || {}), req = new Set(tool.schema?.required || []);
    const b = el(`<form class="form ex-tool">${tool.description ? `<p class="note">${esc(tool.description)}</p>` : ""}
      ${props.map(([k, v]) => `<label class="fld"><span>${esc(k)}${req.has(k) ? " *" : ""}${v.description ? ` <small>${esc(v.description)}</small>` : ""}</span>
        <input class="input" data-k="${esc(k)}" data-ty="${esc(v.type || "string")}" ${req.has(k) ? "required" : ""} ${v.type === "number" || v.type === "integer" ? 'inputmode="decimal"' : ""}></label>`).join("")}
      ${tool.destructive ? `<p class="sk-audit warn">${icon("warn")}Cet outil peut modifier ou supprimer des données.</p>` : ""}
      <button class="btn primary block" type="submit">${icon("play")}Lancer l'outil</button><div class="ex-out" aria-live="polite"></div></form>`);
    sheet({ title: tool.title || tool.name, sub: s.name, body: b });
    b.onsubmit = async (e) => {
      e.preventDefault();
      if (tool.destructive && !(await confirmSheet({ title: "Lancer cet outil ?", text: "Il est marqué comme pouvant modifier ou supprimer des données.", ok: "Lancer", danger: true }))) return;
      const args = {}; $$("[data-k]", b).forEach((i) => { if (i.value === "") return; const ty = i.dataset.ty; args[i.dataset.k] = ty === "number" || ty === "integer" ? Number(i.value.replace(",", ".")) : ty === "boolean" ? /^(1|true|oui|vrai)$/i.test(i.value) : ty === "object" || ty === "array" ? safeJSON(i.value) : i.value; });
      const out = $(".ex-out", b), bt = $("button[type=submit]", b); bt.disabled = true; out.innerHTML = `<p class="note">Appel en cours…</p>`;
      try {
        const r = await cb.mcpCall(s.name, tool.name, args);
        out.innerHTML = r.ok === false && r.error ? `<p class="sk-audit err">${esc(r.error)}</p>` : `<p class="sk-audit ${r.ok ? "ok" : "err"}">${icon(r.ok ? "check" : "warn")}${r.ok ? "Réussi" : "L'outil signale une erreur"} · ${r.ms} ms</p>` +
          r.content.map((x) => x.type === "text" ? `<pre class="ex-pre">${esc(x.text)}</pre>` : `<p class="note">${esc(x.type)}${x.mime ? " · " + esc(x.mime) : ""}</p>`).join("");
        haptic(6);
      } catch (err) { out.innerHTML = `<p class="sk-audit err">${esc(err.message)}</p>`; }
      bt.disabled = false;
    };
  }
  const safeJSON = (v) => { try { return JSON.parse(v); } catch { return v; } };

  function addMcp() {
    const b = el(`<form class="form" autocomplete="off">
      <div class="seg small" role="radiogroup" aria-label="Type">${[["stdio", "Programme (stdio)"], ["http", "Adresse web (HTTP)"]].map(([v, n], i) => `<button type="button" role="radio" data-k="${v}" aria-checked="${!i}" class="${!i ? "on" : ""}">${n}</button>`).join("")}</div>
      <label class="fld"><span>Nom</span><input class="input mono" name="name" required pattern="[a-z0-9][a-z0-9._-]{0,63}" placeholder="ex. github" spellcheck="false" autocapitalize="none"></label>
      <label class="fld" data-only="stdio"><span>Commande</span><input class="input mono" name="command" placeholder="npx" spellcheck="false" autocapitalize="none"></label>
      <label class="fld" data-only="stdio"><span>Arguments (un par ligne)</span><textarea class="input mono" name="args" rows="3" spellcheck="false" placeholder="-y&#10;@modelcontextprotocol/server-everything"></textarea></label>
      <label class="fld" data-only="http" hidden><span>URL</span><input class="input mono" name="url" type="url" placeholder="https://exemple.com/mcp" spellcheck="false"></label>
      <label class="fld"><span>Secrets (NOM=valeur, un par ligne)</span><textarea class="input mono" name="secrets" rows="2" spellcheck="false" placeholder="API_KEY=…" autocomplete="off"></textarea><small class="note" data-sn>Variables d'environnement, rangées au coffre du PC.</small></label>
      <label class="fld"><span>Portée</span><select class="input" name="scope"><option value="user">Tous les projets (utilisateur)</option><option value="local">Ce PC, projet courant</option></select></label>
      <button class="btn primary block" type="submit">${icon("shield")}Analyser et ajouter</button></form>`);
    const sh = sheet({ title: "Ajouter un connecteur", body: b }); let kind = "stdio";
    $$("[data-k]", b).forEach((x) => (x.onclick = () => { kind = x.dataset.k; $$("[data-k]", b).forEach((y) => { y.classList.toggle("on", y === x); y.setAttribute("aria-checked", String(y === x)); });
      $$("[data-only]", b).forEach((f) => (f.hidden = f.dataset.only !== kind)); $("[data-sn]", b).textContent = kind === "http" ? "En-têtes HTTP (ex. Authorization=Bearer …), rangés au coffre du PC." : "Variables d'environnement, rangées au coffre du PC."; }));
    b.onsubmit = async (e) => {
      e.preventDefault(); const f = new FormData(b), sec = {};
      String(f.get("secrets") || "").split(/\n/).map((l) => l.trim()).filter(Boolean).forEach((l) => { const i = l.indexOf("="); if (i > 0) sec[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
      const spec = { name: f.get("name"), type: kind, scope: f.get("scope"), ...(kind === "stdio" ? { command: f.get("command"), args: String(f.get("args") || "").split(/\n/).map((x) => x.trim()).filter(Boolean), env: sec } : { url: f.get("url"), headers: sec }) };
      const bt = $("button[type=submit]", b); bt.disabled = true;
      const send = async (extra = {}) => {
        const r = await cb.mcpAdd({ ...spec, ...extra });
        if (r.needs_confirm) {
          if (!(await confirmSheet({ title: "Ajouter malgré l'analyse ?", body: el(`<div>${auditHTML(r.audit)}</div>`), ok: "Ajouter quand même", danger: true }))) return null;
          return send({ confirm_risk: true });
        }
        return r;
      };
      try { const r = await send(); if (r) { toast(r.ok ? "Connecteur ajouté." : r.message, { kind: r.ok ? "" : "err" }); if (r.ok) { sh.close(); mcp(); } } } catch (err) { toast(err.message, { kind: "err" }); }
      bt.disabled = false;
    };
  }
  function oauthSheet(s = null) {
    const b = el(`<form class="form" autocomplete="off"><p class="note">La page de connexion du service s'ouvre ; une fois accepté, le jeton revient sur ce PC et va au coffre. Rien n'est tapé ni gardé dans l'app.</p>
      <label class="fld"><span>Nom</span><input class="input mono" name="name" required pattern="[a-z0-9][a-z0-9._-]{0,63}" spellcheck="false" autocapitalize="none"></label>
      <label class="fld"><span>URL du serveur MCP</span><input class="input mono" name="url" type="url" required placeholder="https://exemple.com/mcp" spellcheck="false"></label>
      <button class="btn primary block" type="submit">${icon("lock")}Ouvrir la page de connexion</button><p class="note" aria-live="polite" data-st></p></form>`);
    if (s) { b.elements.name.value = s.name; b.elements.url.value = s.url || ""; }
    const sh = sheet({ title: "Connecter un service", body: b });
    b.onsubmit = async (e) => {
      e.preventDefault(); const bt = $("button", b); bt.disabled = true; $("[data-st]", b).textContent = "Découverte du serveur d'autorisation…";
      try {
        const r = await cb.mcpOauthStart(b.elements.name.value.trim(), b.elements.url.value.trim(), s?.scope && s.scope !== "plugin/claude.ai" ? s.scope : "user");
        if (r.ok === false) { $("[data-st]", b).textContent = r.error; bt.disabled = false; return; }
        window.open(r.authorize_url, "_blank", "noopener");
        $("[data-st]", b).textContent = "Terminez la connexion dans la page ouverte, puis revenez ici.";
        const name = b.elements.name.value.trim(); let n = 0;
        const poll = setInterval(async () => {
          if (++n > 90 || !b.isConnected) return clearInterval(poll);
          try { const d = await cb.mcpList(); const x = d.servers.find((y) => y.name === name && y.oauth); if (x) { clearInterval(poll); haptic(10); toast(`« ${name} » connecté.`); sh.close(); if (tab === "mcp") mcp(); } } catch { /* réessai */ }
        }, 2000);
      } catch (err) { $("[data-st]", b).textContent = err.message; bt.disabled = false; }
    };
  }

  paint();
}
