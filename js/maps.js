// Map definitions: the Earth board and a random-world generator.
import { buildMap, buildMaskMap, validateMap, mulberry32, ROW_H } from './mapgen.js';
import { EARTH } from './earth.js';

export const MAPS = [
  { id: 'earth', name: 'Earth', blurb: '72 territories across 8 theatres.' },
  { id: 'random', name: 'Random world', blurb: 'A new set of continents every game.' },
];

const SYL_A = ['Ar', 'Bel', 'Cor', 'Dra', 'El', 'Fen', 'Gal', 'Hal', 'Is', 'Jor', 'Kel', 'Lun', 'Mor', 'Nar', 'Ost', 'Pel', 'Quor', 'Ras', 'Sel', 'Tor', 'Ul', 'Var', 'Wen', 'Yr', 'Zan'];
const SYL_B = ['a', 'e', 'i', 'o', 'u', 'ae', 'ia', 'or', 'an', 'el'];
const SYL_C = ['dor', 'mar', 'vik', 'heim', 'tha', 'nos', 'ria', 'gard', 'stead', 'mere', 'wyn', 'lis', 'ka', 'ros', 'den', 'vale', 'fell', 'moor', 'reach', 'holt'];

function makeNamer(rng) {
  const used = new Set();
  return (short) => {
    for (let k = 0; k < 200; k++) {
      const pick = (a) => a[Math.floor(rng() * a.length)];
      let n = pick(SYL_A) + (short ? '' : pick(SYL_B)) + pick(SYL_C);
      n = n[0] + n.slice(1).toLowerCase();
      if (!used.has(n)) { used.add(n); return n; }
    }
    return 'Land ' + used.size;
  };
}

/** Random world: 5–7 continents scattered on a jittered grid, linked by a spanning tree of sea routes. */
export function randomWorldSpec(seed) {
  const rng = mulberry32(seed);
  const name = makeNamer(rng);
  const W = 48, H = 32;
  const gw = W, gh = H * ROW_H;
  const cols = 3, rows = 2;
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push([c, r]);
  const count = 5 + Math.floor(rng() * 2);
  // drop random cells until we have `count`
  while (cells.length > count) cells.splice(Math.floor(rng() * cells.length), 1);
  const continents = cells.map(([c, r]) => {
    const cw = gw / cols, ch = gh / rows;
    const cx = cw * (c + 0.5) + (rng() - 0.5) * cw * 0.25;
    const cy = ch * (r + 0.5) + (rng() - 0.5) * ch * 0.2;
    const rx = cw * (0.28 + rng() * 0.12), ry = ch * (0.27 + rng() * 0.1);
    const blobs = [[cx, cy, rx, ry]];
    const extra = 1 + Math.floor(rng() * 2);
    for (let i = 0; i < extra; i++) {
      const a = rng() * Math.PI * 2;
      blobs.push([cx + Math.cos(a) * rx * 0.7, cy + Math.sin(a) * ry * 0.7, rx * (0.4 + rng() * 0.2), ry * (0.4 + rng() * 0.2)]);
    }
    const n = 4 + Math.floor(rng() * 5);
    return { name: name(true), bonus: 0, territories: Array.from({ length: n }, () => name(false)), blobs, center: [cx, cy] };
  });
  // routes: minimum spanning tree over continent centres, plus a couple of extra short links
  const d = (a, b) => Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]);
  const inTree = new Set([0]);
  const routes = [];
  const key = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const have = new Set();
  while (inTree.size < continents.length) {
    let best = null;
    for (const a of inTree) continents.forEach((c, b) => {
      if (inTree.has(b)) return;
      const dd = d(continents[a], c);
      if (!best || dd < best[0]) best = [dd, a, b];
    });
    inTree.add(best[2]);
    routes.push([best[1], best[2]]);
    have.add(key(best[1], best[2]));
  }
  const extras = [];
  continents.forEach((a, i) => continents.forEach((b, j) => { if (i < j && !have.has(key(i, j))) extras.push([d(a, b), i, j]); }));
  extras.sort((x, y) => x[0] - y[0]);
  extras.slice(0, 2 + Math.floor(rng() * 2)).forEach(([, i, j]) => routes.push([i, j]));
  return { name: 'Random world', width: W, height: H, seed, noise: 0.55, continents, routes };
}

/** Continent bonus from size and how many territories border the outside. */
function autoBonuses(map) {
  for (const c of map.continents) {
    const set = new Set(c.territories);
    const borders = c.territories.filter((t) => map.territories[t].adj.some((a) => !set.has(a))).length;
    c.bonus = Math.max(1, Math.round(c.territories.length * 0.45 + borders * 0.55 - 1));
  }
}

const cache = new Map();

/** Get a map by id: 'earth' or 'random-<seed>'. Deterministic, so peers can rebuild it from the id. */
export function getMap(id) {
  if (cache.has(id)) return cache.get(id);
  let map;
  if (id === 'earth') {
    map = buildMaskMap(EARTH);
  } else if (id.startsWith('random-')) {
    let seed = parseInt(id.slice(7), 10) || 1;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        map = buildMap(randomWorldSpec(seed + attempt * 7919));
        if (!validateMap(map).length) break;
      } catch (e) { /* try the next seed */ }
      map = null;
    }
    if (!map) { map = buildMaskMap(EARTH); }
    else autoBonuses(map);
  } else {
    throw new Error('Unknown map ' + id);
  }
  map.id = id;
  cache.set(id, map);
  return map;
}
