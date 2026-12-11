// Avatars d'agents ClaudyBot : neuf formes douces (thème Claude), deux yeux, couleur stable par agent.
// Les formes sont dessinées ici (pas d'image tirée d'une autre app). Donnée serveur : { shape, color, emoji? }.
import { locale } from "./i18n.js";
import { esc } from "./ui.js";

const PATHS = {
  blob: "M50 8c22 0 40 14 40 37 0 25-17 47-42 47S8 73 8 49C8 26 27 8 50 8z",
  drop: "M18 22c18-12 50-16 66 2 16 18 6 48-18 60-22 11-52 4-58-20-5-17-4-31 10-42z",
  star: "M50 6c6 0 9 14 16 19s22-1 25 5-9 15-9 23 9 18 4 23-18-2-25 2-10 16-17 16-9-12-16-16-21 4-25-2 5-15 5-23-11-17-6-23 19 0 26-5 10-19 16-19z",
  round: "M50 8a42 42 0 1 1 0 84 42 42 0 0 1 0-84z",
  cloud: "M30 30c3-16 22-24 36-16 11-4 25 4 26 17 10 5 12 20 4 28 1 14-13 24-26 20-9 9-26 9-34 0-14 4-28-6-27-20-8-8-5-24 6-28 2-1 9-2 15-1z",
  leaf: "M14 78C8 46 26 14 62 10c14-2 26 2 28 6 4 32-14 66-48 72-12 2-24-2-28-10z",
  hex: "M50 6c4 0 8 1 11 3l23 13c7 4 10 10 10 17v24c0 7-3 13-10 17L61 93c-7 4-15 4-22 0L16 80c-7-4-10-10-10-17V39c0-7 3-13 10-17L39 9c3-2 7-3 11-3z",
  heart: "M50 88C30 74 8 58 8 36 8 21 19 11 32 11c8 0 14 4 18 10 4-6 10-10 18-10 13 0 24 10 24 25 0 22-22 38-42 52z",
  squircle: "M50 8c30 0 42 12 42 42S80 92 50 92 8 80 8 50 20 8 50 8z",
};
const EYES = { blob: [40, 60, 46], drop: [42, 62, 46], star: [42, 58, 46], round: [40, 60, 47], cloud: [42, 62, 50], leaf: [44, 62, 46], hex: [40, 60, 48], heart: [38, 62, 40], squircle: [40, 60, 47] };

export const AG_STATE = { thinking: "Réfléchit", working: "Travaille", waiting: "Attend votre réponse", blocked: "Bloqué" };
export function agentAvatar(av = {}, size = 48, { star = false, label = "", state = "" } = {}) {
  const shape = PATHS[av.shape] ? av.shape : "blob", col = /^#[0-9a-f]{3,8}$/i.test(av.color || "") ? av.color : "#D97757";
  const [x1, x2, y] = EYES[shape];
  const face = av.emoji
    ? `<text x="50" y="62" text-anchor="middle" font-size="40">${esc(av.emoji)}</text>`
    : `<g class="av-eyes" fill="#1b1713"><rect x="${x1 - 3.5}" y="${y - 7}" width="7" height="14" rx="3.5" transform="rotate(-14 ${x1} ${y})"/>` +
      `<rect x="${x2 - 3.5}" y="${y - 7}" width="7" height="14" rx="3.5" transform="rotate(-14 ${x2} ${y})"/></g>`;
  const st = AG_STATE[state] ? state : "";
  return `<span class="agav" ${st ? `data-st="${st}"` : ""} ${label ? `role="img" aria-label="${esc(label)}"` : `aria-hidden="true"`}>
    <svg viewBox="0 0 100 100" width="${size}" height="${size}" focusable="false"><path d="${PATHS[shape]}" fill="${col}"/>${face}</svg>
    ${st ? `<span class="agav-st" aria-hidden="true"></span>` : ""}
    ${star ? `<span class="agav-star" aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="m12 3 2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6-4.5-4.2 6.1-.7z"/></svg></span>` : ""}</span>`;
}

// Heure façon messagerie : 11:06 aujourd'hui, « Hier », « 1 déc. » cette année, sinon 01/12/25.
export function shortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso), now = new Date();
  if (isNaN(d)) return "";
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Hier";
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(locale(), { day: "numeric", month: "short" });
  return d.toLocaleDateString(locale(), { day: "2-digit", month: "2-digit", year: "2-digit" });
}
