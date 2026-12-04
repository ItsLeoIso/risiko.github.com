// Hex-grid world generator. Pure functions, no DOM: runs in the browser and in Node tests.
// Grid uses pointy-top hexes in "odd-r" offset layout (odd rows shifted right by half a hex).

export const SQ3 = Math.sqrt(3);
export const ROW_H = 0.75 * 2 / SQ3; // vertical distance between rows in "grid units" (hex width = 1)

// Neighbour offsets, ordered to match hex edges: E, SE, SW, W, NW, NE.
// Edge i joins corner i and corner i+1, where corner i sits at angle 60*i - 30 degrees (y down).
const DIRS_EVEN = [[1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]];
const DIRS_ODD = [[1, 0], [1, 1], [0, 1], [-1, 0], [0, -1], [1, -1]];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function neighbourCell(c, r, d) {
  const o = (r & 1 ? DIRS_ODD : DIRS_EVEN)[d];
  return [c + o[0], r + o[1]];
}

// Centre of a hex in grid units (hex width = 1).
export function gridPos(c, r) {
  return [c + 0.5 * (r & 1) + 0.5, r * ROW_H + 0.5];
}

function makeNoise(rng) {
  const N = 64;
  const vals = Array.from({ length: N * N }, () => rng());
  const v = (x, y) => vals[(((y % N) + N) % N) * N + (((x % N) + N) % N)];
  const smooth = (t) => t * t * (3 - 2 * t);
  const one = (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = smooth(x - x0), fy = smooth(y - y0);
    const a = v(x0, y0) + (v(x0 + 1, y0) - v(x0, y0)) * fx;
    const b = v(x0, y0 + 1) + (v(x0 + 1, y0 + 1) - v(x0, y0 + 1)) * fx;
    return a + (b - a) * fy;
  };
  return (x, y) => (one(x, y) * 0.65 + one(x * 2.1 + 17, y * 2.1 + 31) * 0.35);
}

/**
 * Build a playable map from a spec.
 * spec = { width, height, seed, noise, continents: [{ name, bonus, territories: [names], blobs: [[cx, cy, rx, ry], ...] }],
 *          routes: [[contIndexA, contIndexB, count?], ...] }
 * Blob coordinates are in grid units (hex width = 1, rows are ROW_H apart).
 */
export function buildMap(spec) {
  const W = spec.width, H = spec.height;
  const rng = mulberry32(spec.seed || 1);
  const noise = makeNoise(rng);
  const amp = spec.noise ?? 0.55;
  const idx = (c, r) => r * W + c;
  const inside = (c, r) => c >= 0 && r >= 0 && c < W && r < H;

  // 1. Land: strongest continent field wins.
  const cont = new Int16Array(W * H).fill(-1);
  const field = new Float32Array(W * H).fill(-9);
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const [x, y] = gridPos(c, r);
      let best = -9, bi = -1;
      spec.continents.forEach((ct, ci) => {
        let f = -9;
        for (const [cx, cy, rx, ry] of ct.blobs) {
          f = Math.max(f, 1 - ((x - cx) / rx) ** 2 - ((y - cy) / ry) ** 2);
        }
        f += (noise(x * 0.33 + ci * 11, y * 0.33 + ci * 7) - 0.5) * amp * 2;
        if (f > best) { best = f; bi = ci; }
      });
      // keep a ring of sea around the edge of the board
      if (best > 0 && c > 0 && r > 0 && c < W - 1 && r < H - 1) { cont[idx(c, r)] = bi; field[idx(c, r)] = best; }
    }
  }

  // 2. Continents must not touch: drop the weaker hex of any touching pair until none remain.
  let changed = true;
  while (changed) {
    changed = false;
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const i = idx(c, r);
      if (cont[i] < 0) continue;
      for (let d = 0; d < 6; d++) {
        const [nc, nr] = neighbourCell(c, r, d);
        if (!inside(nc, nr)) continue;
        const j = idx(nc, nr);
        if (cont[j] >= 0 && cont[j] !== cont[i]) {
          const k = field[i] < field[j] ? i : j;
          cont[k] = -1; changed = true;
          if (k === i) break;
        }
      }
    }
  }

  const neighbours = (i) => {
    const c = i % W, r = (i / W) | 0, out = [];
    for (let d = 0; d < 6; d++) {
      const [nc, nr] = neighbourCell(c, r, d);
      if (inside(nc, nr)) out.push(idx(nc, nr));
    }
    return out;
  };

  // 3. Fill enclosed lakes that touch exactly one continent.
  const seaReach = new Uint8Array(W * H);
  const q0 = [];
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    if ((r === 0 || c === 0 || r === H - 1 || c === W - 1) && cont[idx(c, r)] < 0) { seaReach[idx(c, r)] = 1; q0.push(idx(c, r)); }
  }
  while (q0.length) {
    const i = q0.pop();
    for (const j of neighbours(i)) if (!seaReach[j] && cont[j] < 0) { seaReach[j] = 1; q0.push(j); }
  }
  for (let i = 0; i < W * H; i++) {
    if (cont[i] >= 0 || seaReach[i]) continue;
    const touching = new Set(neighbours(i).map((j) => cont[j]).filter((x) => x >= 0));
    if (touching.size === 1) cont[i] = [...touching][0];
  }

  // 4. Keep only the largest connected piece of each continent.
  const continentHexes = spec.continents.map(() => []);
  const seen = new Uint8Array(W * H);
  const pieces = spec.continents.map(() => []);
  for (let i = 0; i < W * H; i++) {
    if (cont[i] < 0 || seen[i]) continue;
    const piece = [i]; seen[i] = 1;
    for (let k = 0; k < piece.length; k++) {
      for (const j of neighbours(piece[k])) if (!seen[j] && cont[j] === cont[i]) { seen[j] = 1; piece.push(j); }
    }
    pieces[cont[i]].push(piece);
  }
  pieces.forEach((list, ci) => {
    list.sort((a, b) => b.length - a.length);
    list.slice(1).forEach((p) => p.forEach((i) => (cont[i] = -1)));
    continentHexes[ci] = list[0] || [];
  });

  // 5. Split each continent into territories (multi-source BFS keeps every territory contiguous).
  const terr = new Int16Array(W * H).fill(-1);
  const territories = [];
  const pos = (i) => gridPos(i % W, (i / W) | 0);
  const dist2 = (a, b) => { const p = pos(a), q = pos(b); return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; };

  spec.continents.forEach((ct, ci) => {
    const hexes = continentHexes[ci];
    const k = Math.min(ct.territories.length, hexes.length);
    if (!k) throw new Error(`Continent ${ct.name} has no land`);
    const centroid = (list) => {
      let x = 0, y = 0;
      for (const i of list) { const p = pos(i); x += p[0]; y += p[1]; }
      return [x / list.length, y / list.length];
    };
    const nearest = (list, pt) => {
      let best = list[0], bd = Infinity;
      for (const i of list) { const p = pos(i); const d = (p[0] - pt[0]) ** 2 + (p[1] - pt[1]) ** 2; if (d < bd) { bd = d; best = i; } }
      return best;
    };
    // farthest-point seeding
    const seeds = [nearest(hexes, centroid(hexes))];
    while (seeds.length < k) {
      let best = -1, bd = -1;
      for (const i of hexes) {
        const d = Math.min(...seeds.map((s) => dist2(i, s)));
        if (d > bd) { bd = d; best = i; }
      }
      seeds.push(best);
    }
    const local = new Map(); // hex -> region index
    const assign = () => {
      local.clear();
      const q = [];
      seeds.forEach((s, si) => { local.set(s, si); q.push(s); });
      for (let h = 0; h < q.length; h++) {
        const i = q[h];
        for (const j of neighbours(i)) if (cont[j] === ci && !local.has(j)) { local.set(j, local.get(i)); q.push(j); }
      }
    };
    for (let it = 0; it < 10; it++) {
      assign();
      const groups = seeds.map(() => []);
      for (const [h, si] of local) groups[si].push(h);
      groups.forEach((g, si) => { if (g.length) seeds[si] = nearest(g, centroid(g)); });
    }
    assign();
    // order regions top-to-bottom, left-to-right so names land predictably
    const order = seeds.map((s, si) => si).sort((a, b) => {
      const pa = pos(seeds[a]), pb = pos(seeds[b]);
      return pa[1] - pb[1] || pa[0] - pb[0];
    });
    const base = territories.length;
    order.forEach((si, n) => {
      territories.push({ id: base + n, name: ct.territories[n], continent: ci, hexes: [], adj: [] });
    });
    const remap = new Map(order.map((si, n) => [si, base + n]));
    for (const [h, si] of local) terr[h] = remap.get(si);
  });

  for (let i = 0; i < W * H; i++) if (terr[i] >= 0) territories[terr[i]].hexes.push(i);

  // 6. Land adjacency.
  const adj = territories.map(() => new Set());
  for (let i = 0; i < W * H; i++) {
    if (terr[i] < 0) continue;
    for (const j of neighbours(i)) if (terr[j] >= 0 && terr[j] !== terr[i]) adj[terr[i]].add(terr[j]);
  }

  // 7. Sea routes between continents (closest coastal hexes).
  const coastal = (ci) => continentHexes[ci].filter((i) => neighbours(i).some((j) => cont[j] < 0));
  const routes = [];
  for (const [a, b, count = 1] of spec.routes) {
    const ca = coastal(a), cb = coastal(b);
    const pairs = [];
    for (const i of ca) for (const j of cb) pairs.push([dist2(i, j), i, j]);
    pairs.sort((x, y) => x[0] - y[0]);
    const made = [];
    for (const [, i, j] of pairs) {
      if (made.length >= count) break;
      const ok = made.every(([mi, mj]) => terr[mi] !== terr[i] && terr[mj] !== terr[j] && dist2(mi, i) > 36 && dist2(mj, j) > 36);
      if (!ok) continue;
      made.push([i, j]);
    }
    for (const [i, j] of made) {
      const ta = terr[i], tb = terr[j];
      adj[ta].add(tb); adj[tb].add(ta);
      const p = pos(i), q = pos(j);
      routes.push({ a: ta, b: tb, x1: p[0], y1: p[1], x2: q[0], y2: q[1] });
    }
  }
  territories.forEach((t, ti) => (t.adj = [...adj[ti]].sort((x, y) => x - y)));

  // 8. Label anchor: the hex deepest inside each territory.
  territories.forEach((t) => {
    const depth = new Map();
    const q = [];
    for (const i of t.hexes) {
      if (neighbours(i).length < 6 || neighbours(i).some((j) => terr[j] !== t.id)) { depth.set(i, 0); q.push(i); }
    }
    for (let h = 0; h < q.length; h++) {
      const i = q[h];
      for (const j of neighbours(i)) if (terr[j] === t.id && !depth.has(j)) { depth.set(j, depth.get(i) + 1); q.push(j); }
    }
    let cx = 0, cy = 0;
    for (const i of t.hexes) { const p = pos(i); cx += p[0]; cy += p[1]; }
    cx /= t.hexes.length; cy /= t.hexes.length;
    let best = t.hexes[0], score = -Infinity;
    for (const i of t.hexes) {
      const p = pos(i);
      const s = Math.min(depth.get(i) ?? 0, 2) * 10 - Math.hypot(p[0] - cx, p[1] - cy);
      if (s > score) { score = s; best = i; }
    }
    t.anchor = pos(best);
  });

  const continents = spec.continents.map((ct, ci) => {
    const ts = territories.filter((t) => t.continent === ci).map((t) => t.id);
    const hs = continentHexes[ci].map(pos);
    const minY = Math.min(...hs.map((p) => p[1]));
    const cx = hs.reduce((s, p) => s + p[0], 0) / hs.length;
    return { id: ci, name: ct.name, bonus: ct.bonus, territories: ts, labelPos: [cx, minY - 1.1] };
  });

  return {
    name: spec.name || 'World',
    seed: spec.seed,
    width: W,
    height: H,
    land: Array.from(terr), // per grid cell: territory id or -1
    territories,
    continents,
    routes,
  };
}

/** Boundary edges per territory etc. Computed client-side for rendering. */
export function hexCorners(c, r, size) {
  const [gx, gy] = gridPos(c, r);
  const cx = gx * size, cy = gy * size;
  const rad = size / SQ3; // circumradius when hex width == size
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    pts.push([cx + rad * Math.cos(a), cy + rad * Math.sin(a)]);
  }
  return pts;
}

/** Check a map is playable: territories contiguous and the whole graph connected. */
export function validateMap(map) {
  const n = map.territories.length;
  const seen = new Set([0]);
  const q = [0];
  while (q.length) for (const j of map.territories[q.pop()].adj) if (!seen.has(j)) { seen.add(j); q.push(j); }
  const problems = [];
  if (seen.size !== n) problems.push('territory graph is not connected');
  for (const t of map.territories) {
    if (t.hexes.length < 3) problems.push(`${t.name} is too small (${t.hexes.length})`);
    if (!t.adj.length) problems.push(`${t.name} has no neighbours`);
  }
  for (const c of map.continents) if (c.territories.length < 2) problems.push(`${c.name} has fewer than 2 territories`);
  return problems;
}

/**
 * Build a playable map from a land mask and named seed points (used for the Earth map).
 * spec = { name, mask: [rows of '#'/'.'], toGrid(lon, lat) -> [x, y], wrap: bool,
 *          continents: [{ name, bonus, label: [lon, lat] }],
 *          territories: [{ name, continent, at: [lon, lat] }],
 *          routes: [[nameA, nameB], ...] }
 * Every land hex goes to the territory whose seed reaches it first over land; islands with no seed
 * join the nearest territory. Sea routes link the closest hexes of two territories.
 */
export function buildMaskMap(spec) {
  const H = spec.mask.length, W = spec.mask[0].length;
  const idx = (c, r) => r * W + c;
  const inside = (c, r) => c >= 0 && r >= 0 && c < W && r < H;
  const isLand = new Uint8Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) if (spec.mask[r][c] === '#') isLand[idx(c, r)] = 1;
  const neighbours = (i) => {
    const c = i % W, r = (i / W) | 0, out = [];
    for (let d = 0; d < 6; d++) {
      const [nc, nr] = neighbourCell(c, r, d);
      if (inside(nc, nr)) out.push(idx(nc, nr));
    }
    return out;
  };
  const pos = (i) => gridPos(i % W, (i / W) | 0);
  // distance between grid points, wrapping east-west if the map wraps
  const delta = (p, q) => {
    let dx = q[0] - p[0];
    if (spec.wrap) { if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W; }
    return [dx, q[1] - p[1]];
  };
  const dist2 = (a, b) => { const [dx, dy] = delta(pos(a), pos(b)); return dx * dx + dy * dy; };

  // 1. Seeds: the land hex nearest each territory's anchor point.
  const terr = new Int16Array(W * H).fill(-1);
  const q = [];
  spec.territories.forEach((t, ti) => {
    const g = spec.toGrid(t.at[0], t.at[1]);
    let best = -1, bd = Infinity;
    for (let i = 0; i < W * H; i++) {
      if (!isLand[i] || terr[i] >= 0) continue;
      const p = pos(i), d = (p[0] - g[0]) ** 2 + (p[1] - g[1]) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0 || bd > 9) throw new Error(`No land near ${t.name}`);
    terr[best] = ti; q.push(best);
  });

  // 2. Grow every territory over land at the same speed.
  for (let h = 0; h < q.length; h++) {
    const i = q[h];
    for (const j of neighbours(i)) if (isLand[j] && terr[j] < 0) { terr[j] = terr[i]; q.push(j); }
  }

  // 3. Islands without a seed join the territory of the nearest claimed hex (dropped if far out at sea).
  const seen = new Uint8Array(W * H);
  const claimed = [];
  for (let i = 0; i < W * H; i++) if (terr[i] >= 0) claimed.push(i);
  for (let i = 0; i < W * H; i++) {
    if (!isLand[i] || terr[i] >= 0 || seen[i]) continue;
    const piece = [i]; seen[i] = 1;
    for (let k = 0; k < piece.length; k++) for (const j of neighbours(piece[k])) if (isLand[j] && terr[j] < 0 && !seen[j]) { seen[j] = 1; piece.push(j); }
    let best = -1, bd = Infinity;
    for (const a of piece) for (const b of claimed) { const d = dist2(a, b); if (d < bd) { bd = d; best = b; } }
    if (best >= 0 && bd <= (spec.islandReach || 4) ** 2) piece.forEach((a) => (terr[a] = terr[best]));
  }

  const territories = spec.territories.map((t, ti) => ({ id: ti, name: t.name, continent: t.continent, hexes: [], adj: [] }));
  for (let i = 0; i < W * H; i++) if (terr[i] >= 0) territories[terr[i]].hexes.push(i);

  // 4. Land borders.
  const adj = territories.map(() => new Set());
  for (let i = 0; i < W * H; i++) {
    if (terr[i] < 0) continue;
    for (const j of neighbours(i)) if (terr[j] >= 0 && terr[j] !== terr[i]) adj[terr[i]].add(terr[j]);
  }

  // 5. Sea routes.
  const byName = new Map(territories.map((t) => [t.name, t.id]));
  const routes = [];
  for (const [na, nb] of spec.routes) {
    const ta = byName.get(na), tb = byName.get(nb);
    if (ta === undefined || tb === undefined) throw new Error(`Unknown territory in route ${na} - ${nb}`);
    adj[ta].add(tb); adj[tb].add(ta);
    let best = null;
    for (const i of territories[ta].hexes) for (const j of territories[tb].hexes) {
      const d = dist2(i, j);
      if (!best || d < best[0]) best = [d, i, j];
    }
    const p = pos(best[1]);
    const [dx, dy] = delta(p, pos(best[2]));
    routes.push({ a: ta, b: tb, x1: p[0], y1: p[1], x2: p[0] + dx, y2: p[1] + dy, wrap: Math.abs(dx - (pos(best[2])[0] - p[0])) > 1e-6 });
  }
  territories.forEach((t, ti) => (t.adj = [...adj[ti]].sort((x, y) => x - y)));

  // 6. Label anchors: deep inside the largest piece of each territory, near its centre.
  territories.forEach((t) => {
    const set = new Set(t.hexes);
    const depth = new Map();
    const dq = [];
    for (const i of t.hexes) if (neighbours(i).length < 6 || neighbours(i).some((j) => !set.has(j))) { depth.set(i, 0); dq.push(i); }
    for (let h = 0; h < dq.length; h++) for (const j of neighbours(dq[h])) if (set.has(j) && !depth.has(j)) { depth.set(j, depth.get(dq[h]) + 1); dq.push(j); }
    // largest connected piece
    const pieceOf = new Map();
    let biggest = null;
    for (const i of t.hexes) {
      if (pieceOf.has(i)) continue;
      const piece = [i]; pieceOf.set(i, piece);
      for (let k = 0; k < piece.length; k++) for (const j of neighbours(piece[k])) if (set.has(j) && !pieceOf.has(j)) { pieceOf.set(j, piece); piece.push(j); }
      if (!biggest || piece.length > biggest.length) biggest = piece;
    }
    let cx = 0, cy = 0;
    for (const i of biggest) { const p = pos(i); cx += p[0]; cy += p[1]; }
    cx /= biggest.length; cy /= biggest.length;
    let best = biggest[0], score = -Infinity;
    for (const i of biggest) {
      const p = pos(i);
      const s = Math.min(depth.get(i) ?? 0, 2) * 10 - Math.hypot(p[0] - cx, p[1] - cy);
      if (s > score) { score = s; best = i; }
    }
    t.anchor = pos(best);
  });

  const continents = spec.continents.map((ct, ci) => ({
    id: ci, name: ct.name, bonus: ct.bonus,
    territories: territories.filter((t) => t.continent === ci).map((t) => t.id),
    labelPos: spec.toGrid(ct.label[0], ct.label[1]),
  }));

  return { name: spec.name, width: W, height: H, land: Array.from(terr), territories, continents, routes, wrap: !!spec.wrap };
}
