// Rules engine. Pure: applyAction(map, state, action, rng) returns a new state or throws GameError.
// The host is the only one that runs it; guests just receive states.

export class GameError extends Error {}

export const CARD = { INFANTRY: 0, ARMOR: 1, AIR: 2, WILD: 3 };
export const CARD_NAMES = ['Infantry', 'Armour', 'Air Force', 'Special Ops'];

export const COLORS = [
  { id: 'crimson', name: 'Crimson', hex: '#c8323c' },
  { id: 'cobalt', name: 'Cobalt', hex: '#2f6fd0' },
  { id: 'saffron', name: 'Saffron', hex: '#dea024' },
  { id: 'jade', name: 'Jade', hex: '#2b9a66' },
  { id: 'violet', name: 'Violet', hex: '#8455c4' },
  { id: 'graphite', name: 'Graphite', hex: '#56606b' },
];

export const DEFAULT_SETTINGS = {
  defenderDice: 3, // 3 = defender may roll three dice, 2 = defender rolls at most two
  placement: 'manual', // 'manual' | 'auto'
  fortify: 'connected', // 'connected' | 'adjacent'
};

const START_ARMIES = { 2: 40, 3: 35, 4: 30, 5: 25, 6: 20 };

const fail = (msg) => { throw new GameError(msg); };

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function owned(state, p) {
  const out = [];
  state.owner.forEach((o, t) => { if (o === p) out.push(t); });
  return out;
}

export function continentBonus(map, state, p) {
  let bonus = 0;
  const held = [];
  for (const c of map.continents) {
    if (c.territories.every((t) => state.owner[t] === p)) { bonus += c.bonus; held.push(c.id); }
  }
  return { bonus, held };
}

export function reinforcementsFor(map, state, p) {
  const n = owned(state, p).length;
  return Math.max(3, Math.floor(n / 3)) + continentBonus(map, state, p).bonus;
}

/** Value of a set of three cards, or 0 if it is not a valid set. Fixed values (no escalation). */
export function setValue(kinds) {
  if (kinds.length !== 3) return 0;
  const wild = kinds.filter((k) => k === CARD.WILD).length;
  const rest = kinds.filter((k) => k !== CARD.WILD);
  if (wild === 0) {
    if (rest[0] === rest[1] && rest[1] === rest[2]) return [6, 8, 4][rest[0]]; // infantry 6, armor 8, air force 4
    if (new Set(rest).size === 3) return 10;
    return 0;
  }
  if (wild === 1 && rest[0] === rest[1]) return 12;
  return 0;
}

/** Best tradeable set in a hand: { idx: [i,j,k], value } or null. */
export function bestSet(map, state, p) {
  const hand = state.players[p].cards;
  let best = null;
  for (let i = 0; i < hand.length; i++) for (let j = i + 1; j < hand.length; j++) for (let k = j + 1; k < hand.length; k++) {
    const v = setValue([hand[i].kind, hand[j].kind, hand[k].kind]);
    if (!v) continue;
    const extra = [hand[i], hand[j], hand[k]].filter((c) => c.t >= 0 && state.owner[c.t] === p).length * 2;
    if (!best || v + extra > best.value) best = { idx: [i, j, k], value: v + extra };
  }
  return best;
}

/** Territories reachable from `from` through territories owned by the same player. */
export function reachable(map, state, from) {
  const p = state.owner[from];
  const seen = new Set([from]);
  const q = [from];
  while (q.length) {
    const t = q.pop();
    for (const n of map.territories[t].adj) if (!seen.has(n) && state.owner[n] === p) { seen.add(n); q.push(n); }
  }
  seen.delete(from);
  return seen;
}

export function canFortify(map, state, from, to) {
  if (state.owner[from] !== state.owner[to] || from === to) return false;
  if (state.settings.fortify === 'adjacent') return map.territories[from].adj.includes(to);
  return reachable(map, state, from).has(to);
}

/**
 * players: [{ name, color (index into COLORS), bot: bool, clientId? }]
 */
export function createGame(map, players, settings = {}, rng = Math.random) {
  if (players.length < 2 || players.length > 6) fail('A game needs 2 to 6 players.');
  const s = {
    v: 1,
    mapId: map.id,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    players: players.map((pl) => ({ name: pl.name, color: pl.color, bot: !!pl.bot, clientId: pl.clientId || null, alive: true, cards: [] })),
    owner: new Array(map.territories.length).fill(-1),
    armies: new Array(map.territories.length).fill(0),
    phase: 'setup',
    turn: 0,
    first: 0,
    round: 0,
    setupLeft: [],
    reinforcements: 0,
    conquered: false,
    pending: null,
    battle: null,
    deck: [],
    discard: [],
    log: [],
    seq: 0,
    winner: -1,
    stats: players.map(() => ({ conquered: 0, lost: 0, armiesKilled: 0 })),
  };
  const n = players.length;
  const order = shuffle(map.territories.map((t) => t.id), rng);
  s.first = Math.floor(rng() * n);
  order.forEach((t, i) => { s.owner[t] = (s.first + i) % n; s.armies[t] = 1; });

  const scale = map.territories.length / 42;
  const base = Math.round(START_ARMIES[n] * scale);
  s.setupLeft = s.players.map((pl, p) => Math.max(base - owned(s, p).length, 3));

  // deck: one card per territory, kinds rotating, plus two wilds
  s.deck = shuffle([
    ...map.territories.map((t, i) => ({ t: t.id, kind: i % 3 })),
    { t: -1, kind: CARD.WILD }, { t: -1, kind: CARD.WILD },
  ], rng);

  s.turn = s.first;
  log(s, `Territories dealt. ${s.players[s.first].name} goes first.`);
  if (s.settings.placement === 'auto') {
    s.players.forEach((pl, p) => autoPlace(map, s, p, s.setupLeft[p], rng));
    s.setupLeft = s.setupLeft.map(() => 0);
    startTurn(map, s, s.first);
    s.round = 1;
  }
  return s;
}

function log(s, text, p = -1) {
  s.log.push({ text, p, seq: s.seq });
  if (s.log.length > 120) s.log.splice(0, s.log.length - 120);
}

function autoPlace(map, s, p, n, rng) {
  const mine = owned(s, p);
  if (!mine.length) return;
  const borders = mine.filter((t) => map.territories[t].adj.some((a) => s.owner[a] !== p));
  const pool = borders.length ? borders : mine;
  for (let i = 0; i < n; i++) s.armies[pool[Math.floor(rng() * pool.length)]]++;
}

function startTurn(map, s, p) {
  s.turn = p;
  s.phase = 'reinforce';
  s.conquered = false;
  s.pending = null;
  s.fortifyFrom = -1;
  const n = owned(s, p).length;
  const base = Math.max(3, Math.floor(n / 3));
  const { bonus } = continentBonus(map, s, p);
  s.reinforcements = base + bonus;
  log(s, `${s.players[p].name}'s turn: ${s.reinforcements} reinforcements${bonus ? ` (${bonus} from continents)` : ''}.`, p);
}

function nextAlive(s, p) {
  const n = s.players.length;
  for (let k = 1; k <= n; k++) {
    const q = (p + k) % n;
    if (s.players[q].alive) return q;
  }
  return p;
}

function roll(n, rng) {
  return Array.from({ length: n }, () => 1 + Math.floor(rng() * 6)).sort((a, b) => b - a);
}

function draw(s, rng) {
  if (!s.deck.length) {
    s.deck = shuffle(s.discard, rng);
    s.discard = [];
  }
  return s.deck.pop() || null;
}

function eliminate(map, s, victim, by) {
  const v = s.players[victim];
  v.alive = false;
  log(s, `${v.name} has been eliminated by ${s.players[by].name}.`, by);
  if (v.cards.length) {
    s.players[by].cards.push(...v.cards);
    log(s, `${s.players[by].name} takes ${v.cards.length} card${v.cards.length > 1 ? 's' : ''}.`, by);
    v.cards = [];
  }
}

function checkWin(map, s, p) {
  if (s.owner.every((o) => o === p)) {
    s.phase = 'gameover';
    s.winner = p;
    log(s, `${s.players[p].name} controls the whole world and wins!`, p);
    return true;
  }
  return false;
}

/** One dice exchange. Mutates s. Returns { att, def, attLoss, defLoss, conquered }. */
function battleRound(map, s, from, to, dice, rng) {
  const p = s.turn;
  const d = Math.min(s.settings.defenderDice, s.armies[to]);
  const att = roll(dice, rng), def = roll(d, rng);
  let attLoss = 0, defLoss = 0;
  for (let i = 0; i < Math.min(att.length, def.length); i++) {
    if (att[i] > def[i]) defLoss++; else attLoss++;
  }
  s.armies[from] -= attLoss;
  s.armies[to] -= defLoss;
  const victim = s.owner[to];
  s.stats[p].armiesKilled += defLoss;
  s.stats[victim].armiesKilled += attLoss;
  return { att, def, attLoss, defLoss, conquered: s.armies[to] === 0 };
}

function conquer(map, s, from, to, dice) {
  const p = s.turn;
  const victim = s.owner[to];
  s.owner[to] = p;
  s.conquered = true;
  s.stats[p].conquered++;
  s.stats[victim].lost++;
  log(s, `${s.players[p].name} conquers ${map.territories[to].name}.`, p);
  if (!s.owner.includes(victim)) eliminate(map, s, victim, p);
  const max = s.armies[from] - 1;
  const min = Math.min(dice, max);
  if (checkWin(map, s, p)) {
    s.armies[from] -= max; s.armies[to] = max;
    return;
  }
  if (min === max) {
    s.armies[from] -= max; s.armies[to] = max;
    s.phase = 'attack';
  } else {
    s.pending = { from, to, min, max };
    s.phase = 'occupy';
  }
}

export function applyAction(map, state, action, rng = Math.random) {
  if (state.phase === 'gameover') fail('The game is over.');
  const s = structuredClone(state);
  const p = action.player;
  if (p !== s.turn) fail("It's not your turn.");
  const T = map.territories;
  const check = (t) => { if (!(t >= 0 && t < T.length)) fail('Unknown territory.'); return t; };
  s.battle = null;
  s.changed = [];

  switch (action.type) {
    case 'place': {
      const t = check(action.t);
      const n = Math.floor(action.n || 1);
      if (s.owner[t] !== p) fail('You can only reinforce your own territories.');
      if (n < 1) fail('Place at least one army.');
      if (s.phase === 'setup') {
        if (n > s.setupLeft[p]) fail(`You only have ${s.setupLeft[p]} armies left to place.`);
        s.armies[t] += n; s.setupLeft[p] -= n;
        s.changed = [t];
        if (s.setupLeft[p] === 0) advanceSetup(map, s);
      } else if (s.phase === 'reinforce') {
        if (s.players[p].cards.length >= 5) fail('You hold 5 cards: trade a set before placing armies.');
        if (n > s.reinforcements) fail(`You only have ${s.reinforcements} armies left to place.`);
        s.armies[t] += n; s.reinforcements -= n;
        s.changed = [t];
        if (s.reinforcements === 0) { s.phase = 'attack'; }
      } else fail('You cannot place armies now.');
      break;
    }
    case 'autoPlace': {
      if (s.phase === 'setup') {
        autoPlace(map, s, p, s.setupLeft[p], rng);
        s.setupLeft[p] = 0;
        log(s, `${s.players[p].name} placed their starting armies.`, p);
        advanceSetup(map, s);
      } else if (s.phase === 'reinforce') {
        if (s.players[p].cards.length >= 5) fail('You hold 5 cards: trade a set before placing armies.');
        autoPlace(map, s, p, s.reinforcements, rng);
        s.reinforcements = 0;
        s.phase = 'attack';
      } else fail('Nothing to place.');
      break;
    }
    case 'trade': {
      if (s.phase !== 'reinforce') fail('Cards can only be traded at the start of your turn.');
      const hand = s.players[p].cards;
      const idx = [...new Set(action.cards || [])].sort((a, b) => b - a);
      if (idx.length !== 3 || idx.some((i) => !(i >= 0 && i < hand.length))) fail('Choose three cards.');
      const cards = idx.map((i) => hand[i]);
      const v = setValue(cards.map((c) => c.kind));
      if (!v) fail("Those three cards don't make a set.");
      const extra = cards.filter((c) => c.t >= 0 && s.owner[c.t] === p).length * 2;
      idx.forEach((i) => hand.splice(i, 1));
      s.discard.push(...cards);
      s.reinforcements += v + extra;
      log(s, `${s.players[p].name} trades cards for ${v + extra} armies.`, p);
      break;
    }
    case 'attack':
    case 'blitz': {
      if (s.phase !== 'attack') fail('You cannot attack now.');
      const from = check(action.from), to = check(action.to);
      if (s.owner[from] !== p) fail('Attack from one of your own territories.');
      if (s.owner[to] === p) fail('You cannot attack yourself.');
      if (!T[from].adj.includes(to)) fail('Those territories are not neighbours.');
      if (s.armies[from] < 2) fail('You need at least 2 armies to attack.');
      const victim = s.owner[to];
      const startA = s.armies[from], startD = s.armies[to];
      let last = null, rounds = 0;
      do {
        const dice = Math.min(3, s.armies[from] - 1, action.type === 'attack' ? Math.max(1, Math.floor(action.dice || 3)) : 3);
        last = battleRound(map, s, from, to, dice, rng);
        last.dice = dice;
        rounds++;
        if (last.conquered) break;
      } while (action.type === 'blitz' && s.armies[from] >= 2 && s.armies[from] > (action.stopAt || 1));
      s.battle = {
        from, to, attacker: p, defender: victim, att: last.att, def: last.def,
        attLoss: startA - s.armies[from], defLoss: startD - (last.conquered ? 0 : s.armies[to]), rounds, conquered: last.conquered,
      };
      s.changed = [from, to];
      if (rounds > 1 || last.conquered || action.type === 'blitz') {
        log(s, `${s.players[p].name} attacks ${T[to].name} from ${T[from].name}: loses ${s.battle.attLoss}, kills ${s.battle.defLoss}.`, p);
      }
      if (last.conquered) conquer(map, s, from, to, last.dice);
      break;
    }
    case 'occupy': {
      if (s.phase !== 'occupy') fail('Nothing to occupy.');
      const { from, to, min, max } = s.pending;
      const n = Math.floor(action.n);
      if (!(n >= min && n <= max)) fail(`Move between ${min} and ${max} armies.`);
      s.armies[from] -= n; s.armies[to] += n;
      s.pending = null;
      s.phase = 'attack';
      s.changed = [from, to];
      break;
    }
    case 'endAttack': {
      if (s.phase !== 'attack') fail('You are not attacking.');
      s.phase = 'fortify';
      break;
    }
    case 'fortify': {
      if (s.phase !== 'fortify' && s.phase !== 'attack') fail('You cannot move armies now.');
      const from = check(action.from), to = check(action.to);
      const n = Math.floor(action.n);
      if (s.owner[from] !== p) fail('Move from one of your own territories.');
      if (!canFortify(map, s, from, to)) fail(s.settings.fortify === 'adjacent' ? 'You can only move to a neighbouring territory.' : 'There is no path through your territories.');
      if (!(n >= 1 && n <= s.armies[from] - 1)) fail(`Move between 1 and ${s.armies[from] - 1} armies.`);
      s.armies[from] -= n; s.armies[to] += n;
      s.changed = [from, to];
      log(s, `${s.players[p].name} moves ${n} from ${T[from].name} to ${T[to].name}.`, p);
      endTurn(map, s, rng);
      break;
    }
    case 'endTurn': {
      if (s.phase !== 'fortify' && s.phase !== 'attack') fail('Finish placing your armies first.');
      endTurn(map, s, rng);
      break;
    }
    default:
      fail('Unknown action.');
  }
  s.seq++;
  return s;
}

function advanceSetup(map, s) {
  const n = s.players.length;
  for (let k = 1; k <= n; k++) {
    const q = (s.turn + k) % n;
    if (s.setupLeft[q] > 0) { s.turn = q; return; }
  }
  s.round = 1;
  startTurn(map, s, s.first);
}

function endTurn(map, s, rng) {
  const p = s.turn;
  if (s.conquered) {
    const c = draw(s, rng);
    if (c) s.players[p].cards.push(c);
  }
  const q = nextAlive(s, p);
  const n = s.players.length;
  if ((q - s.first + n) % n <= (p - s.first + n) % n) s.round++;
  startTurn(map, s, q);
}

/** Can this player do something with this territory right now? Used by the UI. */
export function phaseLabel(s) {
  return {
    setup: 'Deploying',
    reinforce: 'Reinforce',
    attack: 'Attack',
    occupy: 'Move in',
    fortify: 'Fortify',
    gameover: 'Game over',
  }[s.phase];
}
