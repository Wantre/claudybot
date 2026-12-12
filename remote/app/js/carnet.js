// Carnet (2.33) : ce que les notes et les réunions partagent à l'écran. Une note s'ouvre en feuille, tout s'y modifie ;
// ce que Claude a ajouté de lui-même reste à part, à garder ou à retirer.
import { $, $$, el, esc, haptic, sheet, toast, when } from "./ui.js";
import { icon } from "./icons.js";
import { api, cfg } from "./api.js";
import { cb } from "./claudy/api.js";
import { locale, t } from "./i18n.js";
import { md } from "./md.js";

export const projName = (e) => e.project?.name || "";
export const day = (iso) => new Date(iso).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
export const hour = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

/** Le message qui lance le travail à partir d'une note. */
export function workText(n) {
  return [t("Réalise cette idée, notée à la dictée."), "", `**${n.title}**`, "", n.text || "", ...(n.added?.length ? ["", t("À prendre en compte aussi :"), ...n.added.map((a) => "- " + a)] : [])].join("\n").trim();
}
export function startWork(n) {
  const q = new URLSearchParams({ text: workText(n) });
  if (n.project?.cwd) { q.set("cwd", n.project.cwd); q.set("project", n.project.name); }
  if (n.pc && n.pc !== (cfg.pc || api.me?.pc)) q.set("pc", n.pc);
  location.hash = "#/chat/new?" + q;
}

/** Enregistre un document Markdown : partage Android s'il existe, sinon téléchargement. */
export async function exportDoc(id, pc, how = "copy") {
  const lang = locale().slice(0, 2);
  if (how === "file") {
    const url = cb.carnetURL(id, lang, pc), d = await cb.carnetExport(id, lang, pc);
    if (window.CBNative?.shareFile) return window.CBNative.shareFile(url, d.name);
    const a = el(`<a hidden></a>`); a.href = url; a.download = d.name; document.body.append(a); a.click(); a.remove(); return;
  }
  const d = await cb.carnetExport(id, lang, pc);
  if (how === "share" && window.CBNative?.share) return window.CBNative.share(d.title, d.markdown);
  if (how === "share" && navigator.share) return navigator.share({ title: d.title, text: d.markdown }).catch(() => {});
  try { await navigator.clipboard.writeText(d.markdown); toast("Copié."); } catch { toast("Copie impossible.", { kind: "err" }); }
}

export function removeEntry(e, after) {
  haptic(8);
  return cb.carnetAct(e.id, "delete", {}, e.pc).then(() => {
    toast(e.kind === "reunion" ? "Réunion supprimée." : "Note supprimée.", { ms: 8000, action: "Annuler", onAction: async () => { await cb.carnetAct(e.id, "undelete", {}, e.pc).catch((x) => toast(x.message, { kind: "err" })); after?.(); } });
    after?.();
  }, (x) => toast(x.message, { kind: "err" }));
}

/** Zone de texte qui prend la hauteur de son contenu. */
export function growing(ta) {
  const fit = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 2 + "px"; };
  ta.addEventListener("input", fit); requestAnimationFrame(() => requestAnimationFrame(fit)); return fit;
}

/** Fiche d'une note : lecture, correction, rangement, et de quoi s'en servir. onWork : la conversation ouverte prend le travail. */
export function noteSheet(n, { onChange, onWork } = {}) {
  let projects = null, timer = 0, dirty = {};
  const body = el(`<div class="nt-sheet">
    <label class="sr-only" for="nt-title">Titre</label><input id="nt-title" class="nt-title" maxlength="140" autocomplete="off">
    <div class="nt-meta"><label class="nt-proj">${icon("folder")}<span class="sr-only">Projet</span><select></select></label><small></small></div>
    <label class="sr-only" for="nt-text">Texte de la note</label><textarea id="nt-text" class="nt-text" rows="3" placeholder="Votre idée…"></textarea>
    <section class="nt-add" hidden><h3>${icon("spark")}<span>Proposé par Claude</span></h3><ul></ul></section>
    <details class="nt-said" hidden><summary>Ce que vous avez dit</summary><p data-nt></p><button type="button" class="btn small ghost" data-a="all">Toute la dictée</button></details>
    <div class="nt-acts"><button type="button" class="btn primary" data-a="work">${icon("send")}<span>Lancer le travail</span></button>
      <button type="button" class="btn" data-a="task">${icon("tasks")}<span>En faire une tâche</span></button>
      <button type="button" class="btn" data-a="done">${icon("check")}<span>Marquer faite</span></button></div>
    <div class="nt-more"><button type="button" class="btn small ghost" data-a="copy">${icon("copy")}Copier</button><button type="button" class="btn small ghost" data-a="share">${icon("share")}Partager</button>
      <button type="button" class="btn small ghost danger" data-a="del">${icon("trash")}Supprimer</button></div></div>`);
  const title = $("#nt-title", body), text = $("#nt-text", body), sel = $("select", body);
  const flush = async () => {
    clearTimeout(timer); const d = dirty; dirty = {};
    if (!Object.keys(d).length) return;
    try { Object.assign(n, await cb.carnetAct(n.id, "edit", d, n.pc), { pc: n.pc }); onChange?.(n); } catch (e) { dirty = { ...d, ...dirty }; toast(e.message, { kind: "err" }); }
  };
  const change = (d, wait = 900) => { Object.assign(dirty, d); clearTimeout(timer); timer = setTimeout(flush, wait); };
  const paint = () => {
    $("[data-a=done] span", body).textContent = t(n.done ? "Rouvrir" : "Marquer faite");
    const tk = $("[data-a=task]", body); tk.classList.toggle("on", !!n.task); $("span", tk).textContent = n.task ? `${t("Tâche")} ${n.task}` : t("En faire une tâche");
    const box = $(".nt-add", body), ul = $("ul", box); box.hidden = !n.added?.length; ul.innerHTML = "";
    (n.added || []).forEach((a, i) => {
      const li = el(`<li><p data-nt></p><button type="button" class="btn small" data-k>${icon("plus")}Ajouter au texte</button><button type="button" class="icon-btn" data-x aria-label="Retirer cette proposition">${icon("x")}</button></li>`);
      $("p", li).textContent = a;
      const cut = () => { n.added = n.added.filter((_, j) => j !== i); paint(); };
      $("[data-k]", li).onclick = () => { haptic(8); text.value = text.value.replace(/\s*$/, "") + (/(^|\n)[-*] [^\n]*\s*$/.test(text.value) ? "\n- " : "\n\n- ") + a; text.dispatchEvent(new Event("input")); cut(); change({ added: n.added, text: text.value }, 0); };
      $("[data-x]", li).onclick = () => { haptic(5); cut(); change({ added: n.added }, 0); };
      ul.append(li);
    });
    $(".nt-meta small", body).textContent = `${day(n.created)} · ${hour(n.created)}${n.done ? " · " + t("faite") : ""}`;
  };
  title.value = n.title || ""; text.value = n.text || ""; growing(text);
  title.oninput = () => title.value.trim() && change({ title: title.value });
  text.oninput = () => change({ text: text.value });
  const opts = () => {
    const cur = n.project?.cwd || "", list = projects || [];
    sel.innerHTML = `<option value="">Sans projet</option>` + (cur && !list.some((p) => p.cwd === cur) ? `<option value="${esc(cur)}">${esc(n.project.name)}</option>` : "") + list.map((p) => `<option value="${esc(p.cwd)}">${esc(p.name || p.id)}</option>`).join("");
    sel.value = cur;
  };
  opts(); api.projects().then((ps) => { projects = ps.filter((p) => p.cwd); opts(); }).catch(() => {});
  sel.onchange = () => { haptic(6); n.project = sel.value ? { cwd: sel.value, name: sel.selectedOptions[0].textContent } : null; change({ cwd: sel.value }, 0); };
  const said = $(".nt-said", body);
  const full = (e) => { if (e.said) { said.hidden = false; $("p", said).textContent = e.said; $("[data-a=all]", said).hidden = !e.src; n.src = e.src; } };
  n.said ? full(n) : cb.carnetGet(n.id, n.pc).then((e) => { if (body.isConnected) full(e); }).catch(() => {});
  const sh = sheet({ title: "Note", body, cls: "nt-wrap", onClose: () => flush() });
  body.onclick = async (ev) => {
    const a = ev.target.closest("[data-a]")?.dataset.a; if (!a) return;
    haptic(8);
    try {
      if (a === "all") { const d = await cb.carnetGet(n.src, n.pc); $("p", said).textContent = d.segs.map((s) => s.text).join("\n"); ev.target.closest("button").hidden = true; return; }
      await flush();
      if (a === "work") { sh.close(); onWork ? onWork(n) : startWork(n); }
      if (a === "task") { if (n.task) { sh.close(); location.hash = "#/taches"; return; } const r = await cb.carnetAct(n.id, "task", {}, n.pc); n.task = r.task; paint(); toast(`Tâche ${r.task} créée.`, { action: "Voir", onAction: () => { location.hash = "#/taches"; } }); onChange?.(n); }
      if (a === "done") { n.done = !n.done; await cb.carnetAct(n.id, "edit", { done: n.done }, n.pc); paint(); onChange?.(n); toast(n.done ? "Note faite." : "Note rouverte."); }
      if (a === "copy" || a === "share") await exportDoc(n.id, n.pc, a);
      if (a === "del") { dirty = {}; sh.close(); await removeEntry({ ...n, kind: "note" }, () => onChange?.(null)); }
    } catch (e) { toast(e.message, { kind: "err" }); }
  };
  paint(); return sh;
}

/** Une note dans une liste. */
export function noteCard(n, { onOpen, proj = false } = {}) {
  const li = el(`<li class="nt-card${n.done ? " done" : ""}"><button type="button"><b data-nt></b><span class="nt-body" data-nt></span><small></small></button></li>`);
  $("b", li).textContent = n.title; $(".nt-body", li).innerHTML = md(String(n.hit || n.text || "").slice(0, 600));
  $$(".nt-body a, .nt-body button", li).forEach((x) => x.replaceWith(...x.childNodes));   // une carte est un seul bouton
  $("small", li).innerHTML = [proj && projName(n) ? `<span data-nt>${esc(projName(n))}</span>` : "", n.added?.length ? `<span class="nt-plus">${icon("spark")}${n.added.length}</span>` : "", n.task ? `<span>${esc(n.task)}</span>` : "", `<span>${esc(when(n.created))}</span>`].filter(Boolean).join("");
  $("button", li).onclick = () => { haptic(6); onOpen(n); };
  return li;
}
