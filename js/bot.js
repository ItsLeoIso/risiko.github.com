// Computer opponent. botAction(map, state, p) returns the next action for player p.
import { owned, bestSet, reachable } from './game.js';

function continentScores(map, s, p) {
  return map.continents.map((c) => {
    const mine = c.territories.filter((t) => s.owner[t] === p).length;
    const enemy = c.territories.filter((t) => s.owner[t] !== p).reduce((a, t) => a + s.armies[t], 0);
    const frac = mine / c.territories.length;
    // value holding it, how close we are, how hard the rest is
    return frac * 2.2 + (c.bonus / c.territories.length) * 0.8 - enemy / (8 + c.territories.length * 2) + (frac === 1 ? 0.6 : 0);
  });
}

const enemyNeighbours = (map, s, t) => map.territories[t].adj.filter((a) => s.owner[a] !== s.owner[t]);

function threat(map, s, t) {
  return enemyNeighbours(map, s, t).reduce((a, n) => a + s.armies[n], 0);
}

export function bestReinforce(map, s, p) {
  const cs = continentScores(map, s, p);
  const mine = owned(s, p);
  let best = mine[0], score = -Infinity;
  for (const t of mine) {
    const en = enemyNeighbours(map, s, t);
    if (!en.length) continue;
    let opp = -Infinity;
    for (const n of en) {
      const sameCont = map.territories[n].continent === map.territories[t].continent ? 0.4 : 0;
      opp = Math.max(opp, cs[map.territories[n].continent] * 2 + sameCont - s.armies[n] * 0.15);
    }
    // defend continents we already hold
    const holds = cs[map.territories[t].continent] >= 2.8 ? 0.8 : 0;
    const sc = opp + holds + threat(map, s, t) * 0.03 + s.armies[t] * 0.04;
    if (sc > score) { score = sc; best = t; }
  }
  return best;
}

export function bestAttack(map, s, p) {
  const cs = continentScores(map, s, p);
  const alive = s.players.filter((pl) => pl.alive).length;
  let best = null;
  for (const t of owned(s, p)) {
    const a = s.armies[t];
    if (a < 2) continue;
    for (const n of enemyNeighbours(map, s, t)) {
      const d = s.armies[n];
      const ratio = (a - 1) / d;
      const strong = s.settings.defenderDice >= 3 ? 1.35 : 1.15;
      if (!(a - 1 > d && ratio >= strong) && !(a >= 4 && d === 1)) continue;
      const cont = map.continents[map.territories[n].continent];
      const left = cont.territories.filter((x) => s.owner[x] !== p).length;
      const victim = s.owner[n];
      const victimLeft = s.owner.filter((o) => o === victim).length;
      let sc = cs[cont.id] * 2 + Math.min(ratio, 4) * 0.6;
      if (left === 1) sc += 2.5; // completes a continent
      if (victimLeft === 1) sc += 2 + s.players[victim].cards.length * 0.5;
      if (cont.territories.every((x) => s.owner[x] === victim)) sc += 1.5; // break their bonus
      if (alive === 2) sc += 0.5;
      if (!best || sc > best.sc) best = { from: t, to: n, sc };
    }
  }
  // once we've taken a territory this turn, only keep going on good odds
  if (best && s.conquered && best.sc < 1.2) return null;
  return best;
}

export function bestFortify(map, s, p) {
  const mine = owned(s, p);
  let best = null;
  for (const t of mine) {
    if (s.armies[t] < 2 || enemyNeighbours(map, s, t).length) continue;
    const dests = [...reachable(map, s, t)].filter((x) => s.settings.fortify !== 'adjacent' || map.territories[t].adj.includes(x));
    let dest = -1, dv = -1;
    for (const x of dests) {
      const th = threat(map, s, x);
      if (th > 0 && th - s.armies[x] * 0.5 > dv) { dv = th - s.armies[x] * 0.5; dest = x; }
    }
    if (dest >= 0 && (!best || s.armies[t] > best.n + 1)) best = { from: t, to: dest, n: s.armies[t] - 1 };
  }
  return best;
}

export function botAction(map, s, p) {
  const pl = s.players[p];
  switch (s.phase) {
    case 'setup': {
      const left = s.setupLeft[p];
      const n = left <= 4 ? left : Math.ceil(left / 3);
      return { type: 'place', player: p, t: bestReinforce(map, s, p), n };
    }
    case 'reinforce': {
      const set = pl.cards.length >= 3 ? bestSet(map, s, p) : null;
      if (set) return { type: 'trade', player: p, cards: set.idx };
      const n = s.reinforcements > 6 ? Math.ceil(s.reinforcements * 0.6) : s.reinforcements;
      return { type: 'place', player: p, t: bestReinforce(map, s, p), n };
    }
    case 'attack': {
      const a = bestAttack(map, s, p);
      if (a) return { type: 'attack', player: p, from: a.from, to: a.to, dice: 3 };
      const f = bestFortify(map, s, p);
      if (f) return { type: 'fortify', player: p, ...f };
      return { type: 'endTurn', player: p };
    }
    case 'occupy': {
      const { from, to, min, max } = s.pending;
      const fromThreat = map.territories[from].adj.filter((a) => a !== to && s.owner[a] !== p).reduce((x, n) => x + s.armies[n], 0);
      if (!fromThreat) return { type: 'occupy', player: p, n: max };
      const keep = Math.min(max - min, Math.ceil(fromThreat * 0.5));
      return { type: 'occupy', player: p, n: Math.max(min, max - keep) };
    }
    case 'fortify': {
      const f = bestFortify(map, s, p);
      if (f) return { type: 'fortify', player: p, ...f };
      return { type: 'endTurn', player: p };
    }
    default:
      return null;
  }
}
