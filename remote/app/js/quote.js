// Revenir sur un moment de la conversation :
// sélectionner un passage (copier, citer, retenir, lire) ou répondre à un message (glisser vers la droite, ou bouton au survol).
// La citation part en tête du message, au format Markdown : Claude sait de quel moment on parle, et l'historique la redessine.
import { $, $$, el, esc, toast, haptic } from "./ui.js";
import { icon } from "./icons.js";

const MAX = 1200;
const short = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t);
const pad = (n) => String(n).padStart(2, "0");
export const stamp = (ts) => { const d = ts ? new Date(ts) : new Date(); return isNaN(d) ? "" : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** Bloc envoyé à Claude (et relu tel quel dans l'historique). q = { who: "claude" | "me", when, ask, text } */
export function quoteBlock(q) {
  const head = `↩ ${q.who === "me" ? "@moi" : "Claude"}${q.when ? " · " + q.when : ""}`;
  const ask = q.ask ? [`↳ « ${short(q.ask.replace(/\s+/g, " ").trim(), 160)} »`] : [];
  return [head, ...ask, ...short(q.text.trim(), MAX).split("\n")].map((l) => "> " + l).join("\n");
}

/** Sépare les citations placées en tête d'un message du texte écrit. */
export function splitQuotes(text) {
  const quotes = [];
  let rest = String(text || "");
  while (rest.startsWith("> ↩ ")) {
    const block = rest.match(/^(?:>.*(?:\n|$))+/)[0];
    const lines = block.replace(/\n$/, "").split("\n").map((l) => l.replace(/^> ?/, ""));
    const head = lines.shift().slice(2);
    const ask = lines[0]?.startsWith("↳ ") ? lines.shift().slice(2).replace(/^« | »$/g, "") : "";
    quotes.push({ me: head.startsWith("@moi"), when: head.split(" · ")[1] || "", ask, text: lines.join("\n") });
    rest = rest.slice(block.length).replace(/^\n+/, "");
  }
  return { quotes, rest };
}

const who = (q) => (q.me || q.who === "me" ? "Mon message" : "Claude");

/** Cartes affichées au-dessus de la bulle ; un appui ramène au passage d'origine. */
export function quoteCards(quotes, onOpen) {
  const box = el(`<div class="q-cards"></div>`);
  for (const q of quotes) {
    const c = el(`<button type="button" class="q-card">${icon("reply")}<span><b>${who(q)}</b><i></i></span></button>`);
    $("b", c).append(q.when ? " · " + q.when : "");
    $("i", c).textContent = short(q.text.replace(/\s+/g, " "), 160);
    c.onclick = () => onOpen(q);
    box.append(c);
  }
  return box;
}

/** Retrouve dans le fil le message cité. */
export function findQuoted(thread, q) {
  const key = (q.text.split("\n").find((l) => l.trim()) || "").replace(/…$/, "").trim().slice(0, 60);
  if (!key) return null;
  return $$(".msg.user .bubble, .msg.bot .turn .md", thread).find((x) => x.textContent.includes(key)) || null;
}

/** Ce qu'il faut savoir d'un passage : qui l'a écrit, quand, et à quelle demande il répondait. */
export function describe(node, text) {
  const msg = node.closest(".msg");
  if (!msg) return null;
  if (msg.classList.contains("user")) return { who: "me", when: msg.dataset.ts ? stamp(msg.dataset.ts) : "", text };
  let p = msg.previousElementSibling;
  while (p && !p.matches(".msg.user")) p = p.previousElementSibling;
  const at = node.closest(".md")?.dataset.ts || p?.dataset.ts;
  return { who: "claude", when: at ? stamp(at) : "", ask: p ? $(".bubble", p)?.textContent || "" : "", text };
}

const wholeText = (msg) => (msg.classList.contains("user")
  ? $(".bubble", msg)?.innerText || ""
  : $$(".turn > .md", msg).map((x) => x.innerText).join("\n\n")).trim();

async function copy(text) {
  try {
    if (window.CBNative?.copy) window.CBNative.copy(text);
    else await navigator.clipboard.writeText(text);
  } catch {   // adresse http : pas d'accès direct au presse-papiers
    const t = el("<textarea></textarea>"); t.value = text; document.body.append(t); t.select(); document.execCommand("copy"); t.remove();
  }
  toast("Copié.");
}

/**
 * Branche la sélection, le glissement et le bouton de réponse sur un fil.
 * onQuote(q) met la citation dans le champ ; onKeep(text) la range dans la mémoire ; onRead(text) la lit.
 * Retourne la fonction qui débranche tout.
 */
export function setupQuotes({ thread, scroller, onQuote, onKeep, onRead }) {
  const bar = el(`<div class="sel-bar" role="toolbar" aria-label="Passage sélectionné" hidden>
    <button type="button" data-a="copy">${icon("copy")}Copier</button>
    <button type="button" data-a="quote">${icon("reply")}Citer</button>
    <button type="button" data-a="keep">${icon("brain")}Retenir</button>
    <button type="button" data-a="read">${icon("wave")}Lire</button></div>`);
  document.body.append(bar);
  let picked = null, timer = 0, pressing = false;
  const hide = () => { bar.hidden = true; picked = null; };

  const look = () => {
    if (pressing) return;
    const sel = getSelection(), text = sel && !sel.isCollapsed ? sel.toString().trim() : "";
    const node = text && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    const host = node && thread.contains(node) ? node.closest(".msg.user .bubble, .msg.bot .turn") : null;
    if (!host) return hide();
    picked = { node, text };
    const r = sel.getRangeAt(0).getBoundingClientRect(), touch = matchMedia("(pointer: coarse)").matches;
    bar.hidden = false;
    const w = bar.offsetWidth, h = bar.offsetHeight;
    // au doigt, sous le passage : le menu d'Android se place au-dessus
    let top = touch ? r.bottom + 14 : r.top - h - 10;
    if (top < 8) top = r.bottom + 10;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 10);
    bar.style.top = `${top}px`;
    bar.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  };
  const onSelect = () => { clearTimeout(timer); timer = setTimeout(look, 180); };
  document.addEventListener("selectionchange", onSelect);
  scroller.addEventListener("scroll", () => { if (!bar.hidden) hide(); }, { passive: true });
  bar.addEventListener("pointerdown", (e) => { pressing = true; e.preventDefault(); });
  const release = () => setTimeout(() => { pressing = false; }, 50);
  bar.addEventListener("pointerup", release);
  bar.addEventListener("pointercancel", release);
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !picked) return;
    const { node, text } = picked;
    haptic(8);
    if (b.dataset.a === "copy") copy(text);
    else if (b.dataset.a === "quote") { const q = describe(node, text); if (q) onQuote(q); }
    else if (b.dataset.a === "keep") onKeep(text);
    else onRead(text);
    getSelection().removeAllRanges();
    pressing = false; hide();
  });

  const reply = (msg) => {
    const text = wholeText(msg);
    if (!text) return;
    haptic(14);
    onQuote(describe($(".bubble, .turn > .md", msg) || msg, text));
  };

  // au survol (souris) : un bouton « Répondre » sur le message
  const fab = el(`<button type="button" class="reply-btn" aria-label="Répondre à ce message" title="Répondre à ce message">${icon("reply")}</button>`);
  fab.onclick = () => reply(fab.parentElement);
  thread.addEventListener("pointerover", (e) => {
    if (e.pointerType !== "mouse") return;
    const msg = e.target.closest(".msg");
    if (msg && msg !== fab.parentElement && wholeText(msg)) msg.append(fab);
  });

  // au doigt : glisser le message vers la droite
  let drag = null;
  const scrollsSideways = (n, stop) => { for (; n && n !== stop; n = n.parentElement) if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true; return false; };
  thread.addEventListener("touchstart", (e) => {
    const msg = e.target.closest(".msg"), t = e.touches[0];
    drag = null;
    if (!msg || e.touches.length > 1 || t.clientX < 28 || !getSelection().isCollapsed) return;
    if (e.target.closest("input, textarea, .maplibregl-map") || scrollsSideways(e.target, msg)) return;
    drag = { msg, x: t.clientX, y: t.clientY, on: false, dx: 0 };
  }, { passive: true });
  thread.addEventListener("touchmove", (e) => {
    if (!drag) return;
    const dx = e.touches[0].clientX - drag.x, dy = e.touches[0].clientY - drag.y;
    if (!drag.on) {
      if (Math.abs(dy) > 10 || dx < -8) { drag = null; return; }
      if (dx < 14) return;
      drag.on = true; drag.msg.classList.add("swiping");
    }
    drag.dx = Math.max(0, Math.min(dx, 84));
    drag.msg.style.transform = `translateX(${drag.dx}px)`;
    drag.msg.classList.toggle("armed", drag.dx > 56);
  }, { passive: true });
  const drop = () => {
    if (!drag) return;
    const { msg, on, dx } = drag;
    drag = null;
    if (!on) return;
    msg.classList.remove("swiping", "armed"); msg.style.transform = "";
    if (dx > 56) reply(msg);
  };
  thread.addEventListener("touchend", drop, { passive: true });
  thread.addEventListener("touchcancel", drop, { passive: true });

  return () => { clearTimeout(timer); document.removeEventListener("selectionchange", onSelect); bar.remove(); };
}
