// Artefacts (2.20) : un bloc HTML, SVG ou Markdown d'une réponse s'ouvre en aperçu, et se garde comme une page avec ses versions.
// L'aperçu est servi par le PC dans un bac à sable (/page/<id>) : il ne voit ni l'application ni le réseau.
import { api, cfg } from "./api.js";
import { $, $$, el, esc, toast, haptic, sheet, confirmSheet, when } from "./ui.js";
import { icon } from "./icons.js";

const KIND = { html: "Page web", svg: "Dessin", md: "Document" };
export const pageLink = (p) => location.origin + p.url;

export async function openArtifact(kind, content, session) {
  try { viewPage(await api.lab.pageCreate({ kind, content, session })); } catch (e) { toast(e.message, { kind: "err" }); }
}

export async function openSaved(id, onChange) {
  try { viewPage(await api.lab.page(id), onChange); } catch (e) { toast(e.message, { kind: "err" }); }
}

export function viewPage(p, onChange) {
  const body = el(`<div class="art">
    <iframe title="Aperçu : ${esc(p.title)}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
    <div class="art-acts"></div><div class="art-extra"></div></div>`);
  const frame = $("iframe", body), acts = $(".art-acts", body), extra = $(".art-extra", body);
  const show = (v) => { frame.src = p.url + (v ? "?v=" + v : "?t=" + Date.now()); };
  const sh = sheet({ title: p.title, sub: KIND[p.kind] || "Page", body, cls: "art-sheet", onClose: () => onChange && onChange() });
  const paint = () => {
    acts.innerHTML = `${p.saved ? `<button type="button" class="btn small" data-x="link">${icon("copy")}Adresse</button>` : `<button type="button" class="btn small primary" data-x="keep">${icon("check")}Garder</button>`}
      <button type="button" class="btn small" data-x="edit">${icon("pencil")}Modifier</button>
      ${p.versions.length > 1 ? `<button type="button" class="btn small" data-x="versions">${icon("clock")}Versions (${p.versions.length})</button>` : ""}
      ${p.saved ? `<button type="button" class="btn small ghost" data-x="del">${icon("trash")}Supprimer</button>` : ""}`;
    $$("[data-x]", acts).forEach((b) => (b.onclick = () => act[b.dataset.x]().catch((e) => toast(e.message, { kind: "err" }))));
  };
  const act = {
    async keep() { p = { ...p, ...(await api.lab.pageAct(p.id, "keep")) }; haptic(10); toast("Page gardée : elle est dans « Pages »."); paint(); },
    async link() {
      const url = pageLink(p);
      try { await navigator.clipboard.writeText(url); } catch { const t = el("<textarea></textarea>"); t.value = url; body.append(t); t.select(); document.execCommand("copy"); t.remove(); }
      toast("Adresse copiée : elle s'ouvre sur vos appareils Tailscale.");
    },
    async edit() {
      const d = await api.lab.page(p.id);
      extra.innerHTML = `<form class="form"><textarea class="input mono" rows="10" spellcheck="false" aria-label="Contenu de la page"></textarea>
        <div class="sheet-acts"><button type="submit" class="btn primary">${icon("check")}Enregistrer la version</button></div></form>`;
      const ta = $("textarea", extra); ta.value = d.content; ta.focus();
      $("form", extra).onsubmit = async (ev) => {
        ev.preventDefault();
        try { p = await api.lab.pageAct(p.id, "update", { content: ta.value, why: "modifiée à la main" }); extra.innerHTML = ""; haptic(8); paint(); show(); }
        catch (e) { toast(e.message, { kind: "err" }); }
      };
    },
    async versions() {
      extra.innerHTML = `<ul class="set-list">${[...p.versions].reverse().map((v) => `<li class="set-row static"><span class="set-main"><b>Version ${v.n}${v.n === p.current ? " (affichée)" : ""}</b><small>${esc(when(v.ts))} · ${esc(v.why)}</small></span>
        <button type="button" class="btn small ghost" data-see="${v.n}">Voir</button>${v.n === p.current ? "" : `<button type="button" class="btn small" data-back="${v.n}">Revenir</button>`}</li>`).join("")}</ul>`;
      $$("[data-see]", extra).forEach((b) => (b.onclick = () => show(+b.dataset.see)));
      $$("[data-back]", extra).forEach((b) => (b.onclick = async () => {
        try { p = await api.lab.pageAct(p.id, "restore", { version: +b.dataset.back }); haptic(8); toast("Version rétablie."); extra.innerHTML = ""; paint(); show(); }
        catch (e) { toast(e.message, { kind: "err" }); }
      }));
    },
    async del() {
      if (!(await confirmSheet({ title: "Supprimer cette page ?", text: "Son adresse ne répondra plus. Vous pouvez annuler juste après.", ok: "Supprimer", danger: true }))) return;
      await api.lab.pageAct(p.id, "delete"); sh.close();
      toast("Page supprimée.", { ms: 8000, action: "Annuler", onAction: async () => { await api.lab.pageAct(p.id, "undelete"); onChange && onChange(); } });
    },
  };
  paint(); show();
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-art]"); if (!b) return;
  const code = b.closest("figure")?.querySelector("pre code")?.textContent || "";
  const m = location.hash.match(/^#\/chat\/([\w-]+)/);
  haptic(6); openArtifact(b.dataset.art, code, m && m[1] !== "new" ? m[1] : null);
});

// ---------------------------------------------------------------- artefacts publiés (2.24)
// Même principe que sur claude.ai : la page occupe l'écran. Son adresse est signée par le PC et sert aussi à ses images et ses sons.
export const artefactURL = (a) => (cfg.base || "").replace(/\/$/, "") + a.url;
export const SOURCE = { claude: "Claude", claudybot: "ClaudyBot", import: "Ajouté", page: "Aperçu gardé" };

export function openArtefact(a, onChange) {
  if (a.source === "page") return openSaved(a.id, onChange);
  const last = document.activeElement;
  const wrap = el(`<div class="av" role="dialog" aria-modal="true" aria-label="Artefact ${esc(a.title)}">
    <header class="av-h"><button type="button" class="icon-btn" data-x="close" aria-label="Fermer">${icon("back")}</button>
      <div class="av-t"><b></b><small></small></div>
      ${a.claude_url ? `<a class="icon-btn" href="${esc(a.claude_url)}" target="_blank" rel="noopener" aria-label="Ouvrir sur claude.ai">${icon("globe")}</a>` : ""}
      ${a.session ? `<a class="icon-btn" href="#/chat/${encodeURIComponent(a.session)}" data-x="conv" aria-label="Voir la conversation">${icon("chat")}</a>` : ""}
      ${a.viewable ? `<button type="button" class="icon-btn" data-x="pub" aria-label="Rendre publique">${icon("link")}</button>` : ""}
      <button type="button" class="icon-btn" data-x="del" aria-label="Retirer de la liste">${icon("trash")}</button></header>
    <div class="av-body"></div></div>`);
  $(".av-t b", wrap).textContent = a.title;
  $(".av-t small", wrap).textContent = [SOURCE[a.source], a.pc, a.versions > 1 ? `version ${a.versions}` : "", when(a.updated)].filter(Boolean).join(" · ");
  const body = $(".av-body", wrap);
  if (a.image) {
    const img = el(`<img class="av-img" alt="">`); img.src = a.image; img.alt = a.title; body.append(img);
  } else if (a.viewable) {
    const f = el(`<iframe sandbox="allow-scripts allow-popups" referrerpolicy="no-referrer" allow="autoplay; fullscreen"></iframe>`);
    f.title = a.title; f.src = artefactURL(a); body.append(f);
  } else {
    body.append(el(`<div class="av-none"><p>La page n'a pas pu être copiée sur ce PC : son fichier d'origine n'existe plus.</p>
      ${a.claude_url ? `<a class="btn primary" href="${esc(a.claude_url)}" target="_blank" rel="noopener">${icon("globe")}Ouvrir sur claude.ai</a>` : ""}</div>`));
  }
  const close = () => { if (!wrap.isConnected) return; wrap.remove(); $("#app").removeAttribute("inert"); removeEventListener("hashchange", close); removeEventListener("keydown", esc_); last && last.focus && last.focus(); };
  const esc_ = (e) => { if (e.key === "Escape") close(); };
  $("[data-x=close]", wrap).onclick = () => { haptic(6); close(); };
  const pub = $("[data-x=pub]", wrap);   // 2.33 : la mettre sur Internet, chez un hébergeur gratuit
  if (pub) pub.onclick = async () => { haptic(8); close(); (await import("./publier.js")).publishSheet(a, onChange); };
  $("[data-x=del]", wrap).onclick = async () => {
    haptic(8);
    try {
      await api.hub.artifactAct(a.id, "delete", a.pc); close(); onChange && onChange();
      toast("Retiré de la liste.", { ms: 8000, action: "Annuler", onAction: async () => { await api.hub.artifactAct(a.id, "undelete", a.pc); onChange && onChange(); } });
    } catch (e) { toast(e.message, { kind: "err" }); }
  };
  addEventListener("hashchange", close); addEventListener("keydown", esc_);
  document.body.append(wrap); $("#app").setAttribute("inert", "");
  $("[data-x=close]", wrap).focus();
}

/** Carte d'une conversation : on retrouve l'artefact par son identifiant, sinon par la conversation et le titre. */
export async function openArtefactBy({ id, session, title }) {
  try {
    const all = (await api.hub.artifacts()).artifacts;
    const a = all.find((x) => x.id === id) || all.find((x) => x.session === session && x.title === title) || all.find((x) => x.session === session);
    if (!a) return toast("Artefact pas encore enregistré : réessayez dans un instant.");
    openArtefact(a);
  } catch (e) { toast(e.message, { kind: "err" }); }
}
