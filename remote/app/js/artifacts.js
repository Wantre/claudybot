// Artefacts (2.20) : un bloc HTML, SVG ou Markdown d'une réponse s'ouvre en aperçu, et se garde comme une page avec ses versions.
// L'aperçu est servi par le PC dans un bac à sable (/page/<id>) : il ne voit ni l'application ni le réseau.
import { api } from "./api.js";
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
