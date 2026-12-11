// Mode Notes (2.26) : ce qui est dicté devient une carte au-dessus du champ de saisie. Chaque passage est remis au propre
// par un modèle rapide (le brut reste consultable), les captures se rattachent au passage en cours, et rien ne part
// vers Claude avant « Envoyer à Claude ». La carte reste sur l'appareil (IndexedDB) tant qu'elle n'est pas envoyée.
import { el, $, $$, esc, toast, haptic } from "./ui.js";
import { icon } from "./icons.js";
import { api } from "./api.js";
import { locale, t } from "./i18n.js";
import { saveDraft, loadDraft, dropDraft } from "./drafts.js";

const MAX_IMAGES = 10;
const hour = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
let uid = 0;

/** La note telle qu'elle part dans la conversation. */
export function markdown(entries) {
  if (!entries.length) return "";
  const day = new Date(entries[0].at).toLocaleDateString(locale(), { day: "numeric", month: "long" });
  const lines = [`**${t("Notes de l'appel")}** (${day}, ${hour(entries[0].at)})`, ""];
  let n = 0;
  for (const e of entries) {
    lines.push(`- ${hour(e.at)} · ${(e.text || e.raw || t("Capture")).replace(/\n/g, "\n  ")}`);
    for (const img of e.images) {
      n++;
      lines.push(`  - ${t("Image")} ${n} (${img.name})${img.legend.length ? " : " + img.legend.join(" ; ") : ""}`);
    }
  }
  return lines.join("\n");
}

export function createNotes({ composer, key, send, capture }) {
  let entries = [], id = key(), folded = false;
  const card = el(`<section class="note-card" aria-label="Note de l'appel" hidden>
    <header><button type="button" class="note-fold" aria-expanded="true"><b>Note de l'appel</b><small></small>${icon("down")}</button></header>
    <ol></ol>
    <footer>
      <button type="button" class="btn small ghost" data-a="shot">${icon("camera")}Capture</button>
      <button type="button" class="btn small ghost" data-a="copy" aria-label="Copier la note" title="Copier la note">${icon("copy")}</button>
      <button type="button" class="btn small ghost" data-a="clear" aria-label="Effacer la note" title="Effacer la note">${icon("trash")}</button>
      <button type="button" class="btn small primary" data-a="send">${icon("send")}Envoyer à Claude</button>
    </footer></section>`);
  composer.prepend(card);
  const list = $("ol", card);
  const store = () => {
    const files = entries.flatMap((e) => e.images.map((i) => ({ name: i.id, kind: "image", size: i.file.size, file: i.file })));
    const text = entries.length ? JSON.stringify(entries.map((e) => ({ at: e.at, raw: e.raw, text: e.text, images: e.images.map((i) => ({ id: i.id, name: i.name, legend: i.legend })) }))) : "";
    saveDraft("note|" + id, { text, files });
  };
  const count = () => entries.reduce((a, e) => a + e.images.length, 0);
  const paint = () => {
    card.hidden = !entries.length;
    $(".note-fold small", card).textContent = `${entries.length} ${t(entries.length > 1 ? "passages" : "passage")}${count() ? ` · ${count()} ${t(count() > 1 ? "images" : "image")}` : ""}`;
    $(".note-fold", card).setAttribute("aria-expanded", String(!folded));
    card.classList.toggle("folded", folded);
    list.innerHTML = "";
    entries.forEach((e, i) => {
      const li = el(`<li class="${e.busy ? "busy" : ""}"><time>${esc(hour(e.at))}</time><div><p class="n-text" data-nt></p></div>
        <button type="button" class="icon-btn n-del" aria-label="Retirer ce passage">${icon("x")}</button></li>`);
      const p = $(".n-text", li), body = p.parentElement;
      p.textContent = e.text || e.raw; p.hidden = !p.textContent;
      if (!e.busy && e.raw) {   // corriger à la main, ou revoir ce qui a été dit
        p.contentEditable = "plaintext-only"; p.setAttribute("aria-label", "Passage de la note, modifiable");
        p.onblur = () => { const v = p.textContent.trim(); if (v && v !== e.text) { e.text = v; store(); } };
        if (e.text && e.text !== e.raw) {
          const b = el(`<button type="button" class="n-raw">Voir le texte dicté</button>`);
          b.onclick = () => { const raw = b.dataset.on !== "1"; b.dataset.on = raw ? "1" : ""; p.textContent = raw ? e.raw : e.text; p.contentEditable = raw ? "false" : "plaintext-only"; b.textContent = t(raw ? "Voir la version au propre" : "Voir le texte dicté"); };
          body.append(b);
        }
      }
      if (e.images.length) {
        const row = el(`<div class="n-imgs"></div>`);
        for (const img of e.images) {
          const b = el(`<button type="button" aria-label="Image jointe : retirer"><img alt="">${icon("x")}</button>`);
          $("img", b).src = img.url; $("img", b).alt = img.legend.join(" ; ") || img.name;
          b.onclick = () => { URL.revokeObjectURL(img.url); e.images.splice(e.images.indexOf(img), 1); if (!e.raw && !e.images.length) entries.splice(entries.indexOf(e), 1); store(); paint(); };
          row.append(b);
        }
        body.append(row);
      }
      $(".n-del", li).onclick = () => { e.images.forEach((m) => URL.revokeObjectURL(m.url)); entries.splice(i, 1); store(); paint(); };
      list.append(li);
    });
    list.scrollTop = list.scrollHeight;
  };
  const clear = () => { entries.forEach((e) => e.images.forEach((i) => URL.revokeObjectURL(i.url))); entries = []; dropDraft("note|" + id); paint(); };

  $(".note-fold", card).onclick = () => { folded = !folded; paint(); };
  $("[data-a=shot]", card).onclick = () => capture();
  $("[data-a=copy]", card).onclick = async () => { try { await navigator.clipboard.writeText(markdown(entries)); toast("Note copiée."); } catch { toast("Copie impossible.", { kind: "err" }); } };
  let armed = 0;
  $("[data-a=clear]", card).onclick = (ev) => {   // deux appuis : une note ne se perd pas d'un geste
    const b = ev.currentTarget;
    if (Date.now() - armed < 3000) { armed = 0; clear(); return; }
    armed = Date.now(); b.classList.add("danger"); toast("Appuyez encore pour effacer la note."); setTimeout(() => b.classList.remove("danger"), 3000);
  };
  $("[data-a=send]", card).onclick = async () => {
    if (entries.some((e) => e.busy)) { toast("Un passage est encore en cours de mise au propre."); return; }
    const files = entries.flatMap((e) => e.images.map((i) => new File([i.file], i.name, { type: i.file.type })));
    if (files.length > MAX_IMAGES) { toast("10 images au plus par message : retirez-en."); return; }
    haptic(12);
    if (await send(markdown(entries), files)) clear();
  };

  const api_ = {
    /** Un passage dicté : montré tout de suite, puis remis au propre. */
    add(raw) {
      const e = { n: ++uid, at: Date.now(), raw: raw.trim(), text: "", busy: true, images: [] };
      if (!e.raw) return;
      entries.push(e); folded = false; paint(); store();
      api.cleanNote(e.raw).then((r) => { e.text = r?.text || ""; if (r?.error) toast(r.error, { kind: "err" }); })
        .catch(() => {}).finally(() => { e.busy = false; if (entries.includes(e)) { paint(); store(); } });
    },
    /** Une capture : elle rejoint le dernier passage s'il est récent, sinon elle en ouvre un. */
    addImage(file, legend = []) {
      if (count() >= MAX_IMAGES) { toast("10 images au plus par note.", { kind: "err" }); return false; }
      let e = entries[entries.length - 1];
      if (!e || Date.now() - e.at > 120_000) { e = { n: ++uid, at: Date.now(), raw: "", text: "", busy: false, images: [] }; entries.push(e); }
      const ext = file.type === "image/jpeg" ? "jpg" : "png", n = count() + 1;
      e.images.push({ id: `i${Date.now()}-${n}`, name: `note-${n}.${ext}`, legend, file, url: URL.createObjectURL(file) });
      folded = false; paint(); store(); return true;
    },
    get size() { return entries.length; },
    show() { folded = false; paint(); },
    /** Le fil a obtenu son numéro (ou on en ouvre un autre) : la note suit ou se recharge. */
    async open() {
      const next = key();
      if (next === id && entries.length) return;
      if (entries.length) { dropDraft("note|" + id); id = next; store(); return; }
      id = next;
      const d = await loadDraft("note|" + id);
      if (!d || id !== next || entries.length) return;
      let saved = [];
      try { saved = JSON.parse(d.text || "[]"); } catch { saved = []; }
      entries = saved.map((e) => ({ n: ++uid, at: e.at, raw: e.raw, text: e.text, busy: false,
        images: (e.images || []).map((i) => { const f = (d.files || []).find((x) => x.name === i.id)?.file; return f ? { ...i, file: f, url: URL.createObjectURL(f) } : null; }).filter(Boolean) }));
      paint();
    },
  };
  return api_;
}
