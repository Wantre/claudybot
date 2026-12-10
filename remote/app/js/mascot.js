// Marque « Orbite » (2.13) : anneau C ouvert à 280° + satellite dans l'ouverture (même dessin que l'icône de l'app).
// Remplace la mascotte pixel partout, avec la même API (mascotSVG). Couleurs par CSS : anneau = currentColor, satellite = braise.
// États (classe) : idle (immobile), busy (l'orbite tourne : Claude travaille), happy (un tour), sad (satellite tombé), sleepy (satellite éteint).
const C = 24, R_OUT = 13.13, R_IN = 7.69, AT = -45, HALF = 40, RS = 10.41, SR = 2.72;   // canevas 48 = icône 1024 ÷ 21,33
const pt = (r, a) => [C + r * Math.cos(a * Math.PI / 180), C + r * Math.sin(a * Math.PI / 180)];
const f = (n) => n.toFixed(2);
const [x0, y0] = pt(R_OUT, AT + HALF), [x1, y1] = pt(R_OUT, AT - HALF + 360), [x2, y2] = pt(R_IN, AT - HALF + 360), [x3, y3] = pt(R_IN, AT + HALF);
export const RING = `M${f(x0)} ${f(y0)}A${R_OUT} ${R_OUT} 0 1 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${R_IN} ${R_IN} 0 1 0 ${f(x3)} ${f(y3)}Z`;
const [sx, sy] = pt(RS, AT);

/** @param {{size?:number, cls?:string, label?:string}} o */
export function markSVG(o = {}) {
  const { size = 32, cls = "", label = "" } = o;
  const a11y = label ? `role="img" aria-label="${label}"` : `aria-hidden="true"`;
  return `<svg class="mark mascot ${cls}" viewBox="0 0 48 48" width="${size}" height="${size}" ${a11y} focusable="false">` +
    `<g class="mk-spin"><path class="mk-ring" d="${RING}"/><circle class="mk-sat" cx="${f(sx)}" cy="${f(sy)}" r="${SR}"/></g></svg>`;
}
export const mascotSVG = markSVG;
