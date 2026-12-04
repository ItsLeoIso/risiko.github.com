// Builds the SVG board for a map and updates it from game state.
import { hexCorners, neighbourCell, gridPos } from './mapgen.js';

const SIZE = 24; // pixel width of one hex
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
};
const f = (n) => Math.round(n * 10) / 10;

/** Unit-size marks, as on a military map: | company, || battalion, X brigade, XX division, XXX corps. */
export function echelon(n) {
  if (n >= 30) return 'XXX';
  if (n >= 18) return 'XX';
  if (n >= 10) return 'X';
  if (n >= 5) return '||';
  return '|';
}

export class Board {
  constructor(svg, map) {
    this.svg = svg;
    this.map = map;
    this.handlers = {};
    this.build();
  }

  on(evt, fn) { this.handlers[evt] = fn; }

  build() {
    const { map, svg } = this;
    const W = map.width, H = map.height;
    svg.innerHTML = '';
    const pw = (W + 0.5) * SIZE, ph = (H * 0.866 + 0.3) * SIZE;
    svg.setAttribute('viewBox', `0 0 ${f(pw)} ${f(ph)}`);
    this.width = f(pw); this.height = f(ph);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

    el('rect', { x: 0, y: 0, width: pw, height: ph, class: 'sea' }, svg);

    // sea lattice + land texture
    let sea = '', landGrid = '';
    const tOf = (c, r) => (c < 0 || r < 0 || c >= W || r >= H ? -1 : map.land[r * W + c]);
    const corners = [];
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const pts = hexCorners(c, r, SIZE);
      corners[r * W + c] = pts;
      const d = 'M' + pts.map((p) => `${f(p[0])},${f(p[1])}`).join('L') + 'Z';
      if (tOf(c, r) < 0) sea += d; else landGrid += d;
    }
    el('path', { d: sea, class: 'sea-grid' }, svg);

    // routes under the land
    const routes = el('g', { class: 'routes' }, svg);
    for (const rt of map.routes) {
      const line = (dx) => el('line', { x1: f((rt.x1 + dx) * SIZE), y1: f(rt.y1 * SIZE), x2: f((rt.x2 + dx) * SIZE), y2: f(rt.y2 * SIZE), class: 'route' }, routes);
      line(0);
      // a lane that crosses the map edge comes back in on the other side
      if (rt.wrap) line(rt.x2 > rt.x1 ? -W : W);
    }

    // territory fills, built from hex polygons
    const fills = el('g', { class: 'fills' }, svg);
    this.fill = map.territories.map((t) => {
      let d = '';
      for (const i of t.hexes) d += 'M' + corners[i].map((p) => `${f(p[0])},${f(p[1])}`).join('L') + 'Z';
      const p = el('path', { d, class: 'terr', 'data-t': t.id }, fills);
      return p;
    });
    el('path', { d: landGrid, class: 'land-grid' }, svg);

    // borders: between territories and along coasts
    let inner = '', coast = '';
    const outline = map.territories.map(() => '');
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const t = tOf(c, r);
      if (t < 0) continue;
      const pts = corners[r * W + c];
      for (let dI = 0; dI < 6; dI++) {
        const [nc, nr] = neighbourCell(c, r, dI);
        const u = tOf(nc, nr);
        if (u === t) continue;
        const a = pts[dI], b = pts[(dI + 1) % 6];
        const seg = `M${f(a[0])},${f(a[1])}L${f(b[0])},${f(b[1])}`;
        outline[t] += seg;
        if (u < 0) coast += seg;
        else if (u > t) inner += seg;
      }
    }
    el('path', { d: inner, class: 'border' }, svg);
    el('path', { d: coast, class: 'coast' }, svg);

    const hl = el('g', { class: 'highlights' }, svg);
    this.outline = outline.map((d, t) => el('path', { d, class: 'outline', 'data-t': t }, hl));

    // continent names in the sea
    const labels = el('g', { class: 'cont-labels' }, svg);
    this.contLabels = map.continents.map((ct) => {
      const x = Math.min(Math.max(ct.labelPos[0] * SIZE, 70), pw - 70);
      const y = Math.max(ct.labelPos[1] * SIZE, 16);
      const tx = el('text', { x: f(x), y: f(y), class: 'cont-label' }, labels);
      tx.textContent = `${ct.name.toUpperCase()} +${ct.bonus}`;
      return tx;
    });

    // tokens
    const tokens = el('g', { class: 'tokens' }, svg);
    this.token = map.territories.map((t) => {
      const [x, y] = t.anchor;
      const g = el('g', { class: 'token', transform: `translate(${f(x * SIZE)},${f(y * SIZE)})`, 'data-t': t.id }, tokens);
      el('rect', { x: -13, y: -8.5, width: 26, height: 17, rx: 2, class: 'token-disc' }, g);
      const echelon = el('text', { class: 'token-echelon', y: -11 }, g);
      const num = el('text', { class: 'token-num', y: 0.8 }, g);
      const name = el('text', { class: 'token-name', y: 19 }, g);
      name.textContent = t.name;
      return { g, num, echelon, x: f(x * SIZE), y: f(y * SIZE) };
    });

    // interactions (delegated)
    const hit = (e) => {
      const node = e.target.closest('[data-t]');
      return node ? +node.getAttribute('data-t') : -1;
    };
    svg.addEventListener('click', (e) => {
      const t = hit(e);
      if (t >= 0 && this.handlers.click) this.handlers.click(t, e);
    });
    svg.addEventListener('contextmenu', (e) => {
      const t = hit(e);
      if (t >= 0 && this.handlers.alt) { e.preventDefault(); this.handlers.alt(t, e); }
    });
    svg.addEventListener('pointermove', (e) => {
      const t = hit(e);
      if (t !== this.hovered) {
        this.hovered = t;
        this.handlers.hover && this.handlers.hover(t, e);
      } else if (t >= 0 && this.handlers.move) this.handlers.move(t, e);
    });
    svg.addEventListener('pointerleave', () => {
      this.hovered = -1;
      this.handlers.hover && this.handlers.hover(-1);
    });
  }

  /** colors: array of css colors per player index. */
  update(state, colors, marks = {}) {
    const { map } = this;
    map.territories.forEach((t) => {
      const o = state ? state.owner[t.id] : -1;
      const col = o >= 0 ? colors[o] : null;
      const fill = this.fill[t.id];
      if (col) { fill.style.fill = col; fill.style.stroke = col; } else { fill.style.fill = ''; fill.style.stroke = ''; }
      const tok = this.token[t.id];
      const n = state ? state.armies[t.id] : 0;
      tok.num.textContent = state ? n : '';
      tok.echelon.textContent = state ? echelon(n) : '';
      tok.g.style.setProperty('--owner', col || '#55606a');
      tok.g.classList.toggle('empty', !state);
      const cls = marks[t.id] || '';
      this.outline[t.id].setAttribute('class', 'outline ' + cls);
      fill.classList.toggle('dim', !!marks.dimOthers && !cls);
      tok.g.classList.toggle('pulse', cls.includes('changed'));
    });
  }

  /** Scale counters so they stay readable at any zoom (s = 1 means board size). */
  scaleTokens(s) {
    const k = f(s * 100) / 100;
    if (k === this.tokenScale) return;
    this.tokenScale = k;
    for (const tok of this.token) tok.g.setAttribute('transform', `translate(${tok.x},${tok.y}) scale(${k})`);
    for (const lb of this.contLabels) lb.style.fontSize = f(15 * Math.min(k, 2.2)) + 'px';
    if (this.hintIds) this.hint(this.hintIds);
  }

  /** Pulsing rings around territories the tutorial points at. */
  hint(tids = []) {
    if (!this.hintG) this.hintG = el('g', { class: 'hints' }, this.svg);
    else this.svg.appendChild(this.hintG); // stay on top
    this.hintIds = tids;
    this.hintG.innerHTML = '';
    const k = this.tokenScale || 1;
    for (const t of tids) {
      const tok = this.token[t];
      if (!tok) continue;
      const g = el('g', { transform: `translate(${tok.x},${tok.y}) scale(${k})` }, this.hintG);
      el('circle', { r: 21, class: 'hint-ring' }, g);
      el('circle', { r: 21, class: 'hint-ring late' }, g);
    }
  }

  /** Draw an arrow from one territory to another (attack or troop movement). kind: 'attack' | 'move'. */
  arrow(from, to, kind = 'attack') {
    if (!this.arrows) this.arrows = el('g', { class: 'arrows' }, this.svg);
    const T = this.map.territories;
    let [x1, y1] = T[from].anchor, [x2, y2] = T[to].anchor;
    if (this.map.wrap) {
      const W = this.map.width;
      if (x2 - x1 > W / 2) x2 -= W; else if (x1 - x2 > W / 2) x2 += W;
    }
    x1 *= SIZE; y1 *= SIZE; x2 *= SIZE; y2 *= SIZE;
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
    const k = this.tokenScale || 1;
    const sx = x1 + ux * 15 * k, sy = y1 + uy * 15 * k, ex = x2 - ux * 17 * k, ey = y2 - uy * 17 * k;
    // gentle curve
    const mx = (sx + ex) / 2 - uy * len * 0.18, my = (sy + ey) / 2 + ux * len * 0.18;
    const g = el('g', { class: 'arrow ' + kind }, this.arrows);
    el('path', { d: `M${f(sx)},${f(sy)}Q${f(mx)},${f(my)} ${f(ex)},${f(ey)}`, class: 'arrow-line' }, g);
    const ang = Math.atan2(ey - my, ex - mx);
    const hx = (a, r) => f(ex + Math.cos(ang + a) * r), hy = (a, r) => f(ey + Math.sin(ang + a) * r);
    el('path', { d: `M${f(ex + Math.cos(ang) * 4)},${f(ey + Math.sin(ang) * 4)}L${hx(2.5, 9)},${hy(2.5, 9)}L${hx(-2.5, 9)},${hy(-2.5, 9)}Z`, class: 'arrow-head' }, g);
    setTimeout(() => g.classList.add('fade'), 900);
    setTimeout(() => g.remove(), 1500);
  }

  /** Show a selection arrow that stays until cleared (attack target picked). */
  aim(from, to) {
    if (this.aimEl) { this.aimEl.remove(); this.aimEl = null; }
    if (from < 0 || to < 0) return;
    this.arrow(from, to, 'aim');
    this.aimEl = this.arrows.lastChild;
    clearTimeout(this.aimTimer);
    // keep it: cancel the fade timers by cloning
    const keep = this.aimEl.cloneNode(true);
    this.aimEl.replaceWith(keep);
    this.aimEl = keep;
  }

  boom(t) {
    const [x, y] = this.map.territories[t].anchor;
    if (!this.arrows) this.arrows = el('g', { class: 'arrows' }, this.svg);
    const g = el('g', { class: 'boom', transform: `translate(${f(x * SIZE)},${f(y * SIZE)})` }, this.arrows);
    el('circle', { r: 6, class: 'boom-ring' }, g);
    setTimeout(() => g.remove(), 700);
  }

  flash(tids) {
    for (const t of tids) {
      const g = this.token[t].g;
      g.classList.remove('flash');
      void g.getBBox();
      g.classList.add('flash');
    }
  }

  tokenScreenPos(t) {
    const r = this.token[t].g.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }
}

export { SIZE, gridPos };
