// Mémoire (2.22) : recherche tolérante (accents, pluriels), souvenirs proches et carte. Tout se calcule dans l'app,
// avec les mots des souvenirs : ce n'est pas une recherche « par le sens », qui demanderait un modèle à télécharger.
import { $, $$, el, esc } from "./ui.js";

const fold = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const STOP = new Set("le la les un une des de du au aux et ou en est sont pour par sur dans avec sans ne pas que qui ce cette ces il elle je tu nous vous son sa ses mon ma mes leur leurs plus moins tout toute tous toutes toujours jamais faire fait the of to and is".split(" "));
const stem = (w) => (w.length > 4 ? w.replace(/(ements?|ations?|ments?|euses?|eurs?|ives?|aux|ees?|es|er|ez|e|s|x)$/, "") : w);
export const words = (t) => (fold(t).match(/[a-z0-9]{2,}/g) || []).filter((w) => !STOP.has(w)).map(stem);

export function rank(items, query) {
  const raw = fold(query).trim(), qw = words(query);
  if (!raw) return items;
  return items.map((m) => {
    const w = words(m.text);
    let s = fold(m.text).includes(raw) ? 4 : 0, found = 0;
    for (const q of qw) {
      if (w.includes(q)) { s += 1; found++; } else if (w.some((x) => x.startsWith(q) || (x.length > 3 && q.startsWith(x)))) { s += 0.6; found++; }
    }
    return [s >= 4 || (qw.length && found * 2 >= qw.length) ? s : 0, m];
  }).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]).map(([, m]) => m);
}

// liens entre souvenirs : mots communs, les mots rares comptant davantage
export function links(items, min = 0.14, most = 3) {
  const docs = items.map((m) => words(m.text)), df = new Map();
  docs.forEach((d) => new Set(d).forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
  const vecs = docs.map((d) => {
    const v = new Map();
    d.forEach((w) => v.set(w, (v.get(w) || 0) + Math.log(1 + items.length / df.get(w))));
    const n = Math.hypot(...v.values()) || 1;
    v.forEach((x, k) => v.set(k, x / n));
    return v;
  });
  const near = items.map(() => []);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    let s = 0;
    vecs[i].forEach((x, k) => { const y = vecs[j].get(k); if (y) s += x * y; });
    if (s >= min) { near[i].push([j, s]); near[j].push([i, s]); }
  }
  return near.map((l) => l.sort((a, b) => b[1] - a[1]).slice(0, most));
}

const W = 360, H = 330, ANCHOR = [[95, 85], [265, 85], [95, 245], [265, 245]];

function layout(nodes, near) {
  nodes.forEach((n, i) => { const a = i * 2.39996, r = 14 + 4 * Math.sqrt(i); n.x = ANCHOR[n.c][0] + r * Math.cos(a); n.y = ANCHOR[n.c][1] + r * Math.sin(a); });
  for (let it = 0; it < 140; it++) {
    const heat = 1 - it / 150;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      let dx = (ANCHOR[a.c][0] - a.x) * 0.045, dy = (ANCHOR[a.c][1] - a.y) * 0.045;
      for (let j = 0; j < nodes.length; j++) {
        if (i === j) continue;
        const x = a.x - nodes[j].x, y = a.y - nodes[j].y, d2 = x * x + y * y + 0.5;
        if (d2 < 3600) { dx += (x / d2) * 34; dy += (y / d2) * 34; }
      }
      near[i].forEach(([j, s]) => { dx += (nodes[j].x - a.x) * 0.012 * s; dy += (nodes[j].y - a.y) * 0.012 * s; });
      a.x = Math.max(12, Math.min(W - 12, a.x + dx * heat));
      a.y = Math.max(26, Math.min(H - 12, a.y + dy * heat));
    }
  }
}

export function drawMap(host, all, scopes, onEdit) {
  const items = [...all].sort((a, b) => new Date(b.updated) - new Date(a.updated)).slice(0, 150);
  const near = links(items);
  const nodes = items.map((m) => ({ c: Math.max(0, scopes.indexOf(m.scope)) }));
  layout(nodes, near);
  const p = (n) => `${n.toFixed(1)}`;
  const edges = near.flatMap((l, i) => l.filter(([j]) => j > i || !near[j].some(([k]) => k === i)).map(([j]) =>
    `<line data-a="${i}" data-b="${j}" x1="${p(nodes[i].x)}" y1="${p(nodes[i].y)}" x2="${p(nodes[j].x)}" y2="${p(nodes[j].y)}"/>`)).join("");
  const dots = nodes.map((n, i) => `<g class="mm-node s-${n.c}" data-i="${i}" role="button" tabindex="0" aria-label="${esc(items[i].scope)} : ${esc(items[i].text.slice(0, 90))}"><circle class="hit" cx="${p(n.x)}" cy="${p(n.y)}" r="13"/><circle class="dot" cx="${p(n.x)}" cy="${p(n.y)}" r="${6 + near[i].length}"/></g>`).join("");
  host.innerHTML = `<div class="mm"><svg viewBox="0 0 ${W} ${H}" aria-label="Carte de la mémoire">
    ${scopes.map((s, c) => `<text class="mm-cat" x="${ANCHOR[c][0]}" y="${ANCHOR[c][1] - 52}" text-anchor="middle">${esc(s)}</text>`).join("")}<g class="mm-edges">${edges}</g>${dots}</svg>
    <div class="mm-card" aria-live="polite"><p class="note">${items.length < all.length ? "Les 150 souvenirs les plus récents. " : ""}Chaque point est un souvenir ; un trait relie ceux qui parlent de la même chose. Touchez un point.</p></div></div>`;
  const card = $(".mm-card", host);
  const open = (i) => {
    const mates = new Set(near[i].map(([j]) => j));
    $$(".mm-node", host).forEach((g) => { const k = +g.dataset.i; g.classList.toggle("on", k === i); g.classList.toggle("near", mates.has(k)); g.classList.toggle("off", k !== i && !mates.has(k)); });
    $$(".mm-edges line", host).forEach((l) => l.classList.toggle("on", +l.dataset.a === i || +l.dataset.b === i));
    card.innerHTML = "";
    const box = el(`<div class="mem card s-${nodes[i].c}"><span class="mem-scope">${esc(items[i].scope)}</span><p>${esc(items[i].text)}</p>
      ${near[i].length ? `<ul class="mm-near">${near[i].map(([j]) => `<li><button type="button" data-go="${j}">${esc(items[j].text)}</button></li>`).join("")}</ul>` : `<p class="note">Aucun souvenir proche.</p>`}
      <button type="button" class="btn small ghost" data-mm-edit>Modifier</button></div>`);
    card.append(box);
    card.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    $$("[data-go]", box).forEach((b) => (b.onclick = () => open(+b.dataset.go)));
    $("[data-mm-edit]", box).onclick = () => onEdit(items[i]);
  };
  $$(".mm-node", host).forEach((g) => {
    g.onclick = () => open(+g.dataset.i);
    g.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(+g.dataset.i); } };
  });
}
