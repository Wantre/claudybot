// Images d'une conversation (2.33) : visibles sans rien ouvrir, comme dans l'app Claude. Leur place est réservée avant qu'elles arrivent,
// une image qui tarde est redemandée toute seule, et une image vraiment absente laisse une carte « Réessayer / Ouvrir », jamais un vide.
import { $, el, esc, haptic } from "./ui.js";
import { icon } from "./icons.js";
import { openViewer } from "./media.js";

const WAITS = [600, 1400, 3000, 6000, 12000, 20000];
const lost = new Set();   // images absentes, redemandées dès que le réseau revient ou que l'application revient devant
const again = () => { for (const x of [...lost]) { if (!x.box.isConnected) lost.delete(x); else x.retry(); } };
addEventListener("online", again);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") again(); });

/** Le fichier n'est-il vraiment plus là ? (réponse claire du PC, pas une panne de réseau) */
async function missing(url) {
  const stop = new AbortController();
  try { const r = await fetch(url, { headers: { "X-CBR": "1" }, signal: stop.signal }); stop.abort(); return r.status === 404 || r.status === 410; } catch { return false; }
}
/** Une image du fil. guess : chemin deviné dans un texte (le fichier n'existe peut-être pas) : elle s'efface sans bruit si elle manque.
 *  it.old : fichier envoyé dans un ancien message ; supprimé du PC depuis, il s'efface aussi (2.29 : pas de carte d'erreur dans les vieilles conversations). */
export function smartImg(it, { cls = "", label = "", guess = false, onOpen, onGone } = {}) {
  const box = el(`<div class="tpic ${cls}" data-st="wait"><button type="button" aria-label="${esc(label || `Voir ${it.name}`)}"><img alt="" loading="lazy" decoding="async"></button></div>`);
  const btn = $("button", box), img = $("img", box), [w, h] = it.dims || [];
  if (w && h) { box.style.setProperty("--ar", Math.min(4, Math.max(0.42, w / h)).toFixed(4)); box.style.setProperty("--iw", w + "px"); }
  let n = 0, timer = 0;
  const src = (k) => it.url + (k && /^(https?:|\/)/.test(it.url) ? (it.url.includes("?") ? "&" : "?") + "r=" + k : "");
  const me = { box, retry: () => { clearTimeout(timer); n = 0; it.dead = false; lost.delete(me); $(".tpic-bad", box)?.remove(); btn.hidden = false; box.dataset.st = "wait"; img.loading = "eager"; img.src = src(Date.now() % 1e6); } };
  img.onload = () => { box.dataset.st = "ok"; it.dead = false; lost.delete(me); if (!w && img.naturalWidth) { box.style.setProperty("--ar", Math.min(4, Math.max(0.42, img.naturalWidth / img.naturalHeight)).toFixed(4)); box.style.setProperty("--iw", img.naturalWidth + "px"); } };
  img.onerror = () => {
    const max = guess ? 2 : WAITS.length;
    const next = () => { if (box.isConnected) img.src = src(n); }, drop = () => { it.dead = true; box.remove(); onGone && onGone(); };
    if (n < max && /^(https?:|\/)/.test(it.url)) {
      const wait = WAITS[n++];
      if (it.old && n === 4) missing(it.url).then((no) => { if (no) drop(); else timer = setTimeout(next, wait); });
      else timer = setTimeout(next, wait);
      return;
    }
    if (guess) { drop(); return; }
    it.dead = true;
    box.dataset.st = "bad"; btn.hidden = true; lost.add(me);
    if ($(".tpic-bad", box)) return;
    const bad = el(`<div class="tpic-bad" role="status">${icon("image")}<span>Image pas encore là</span><div><button type="button" class="btn small" data-r>${icon("refresh")}<span>Réessayer</span></button><button type="button" class="btn small ghost" data-o>Ouvrir</button></div></div>`);
    $("[data-r]", bad).onclick = () => { haptic(8); me.retry(); };
    $("[data-o]", bad).onclick = () => (onOpen || (() => openViewer([it], 0)))();
    box.append(bad);
  };
  btn.onclick = () => (onOpen ? onOpen() : openViewer([it], 0));
  img.src = it.url;
  return box;
}

/** Bande d'images posée sous un groupe d'actions replié : une image = bel aperçu, plusieurs = rangée qui défile, la plus récente en vue. */
export function shotStrip() {
  const root = el(`<div class="shots" role="group" aria-label="Images vues par Claude" data-n="0"></div>`), its = [];
  let mine = false;   // Monsieur fait défiler la rangée : on ne la bouge plus
  root.addEventListener("pointerdown", () => { mine = true; }, { passive: true });
  const toEnd = () => { if (!mine) root.scrollLeft = root.scrollWidth; };
  return {
    el: root,
    get size() { return its.length; },
    add(list) {
      for (const it of list) {
        its.push(it);
        const box = smartImg(it, { label: `Voir l'image ${its.length}`, guess: !!it.guess, onOpen: () => { const live = its.filter((x) => !x.dead || x === it); openViewer(live, Math.max(0, live.indexOf(it))); },
          onGone: () => { its.splice(its.indexOf(it), 1); root.dataset.n = its.length > 1 ? "m" : String(its.length); if (!its.length) root.remove(); } });
        $("img", box).addEventListener("load", () => requestAnimationFrame(toEnd));
        root.append(box);
      }
      root.dataset.n = its.length > 1 ? "m" : String(its.length);
      requestAnimationFrame(toEnd);
    },
  };
}
