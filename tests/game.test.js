import test from 'node:test';
import assert from 'node:assert/strict';
import { getMap } from '../js/maps.js';
import { validateMap, mulberry32 } from '../js/mapgen.js';
import { createGame, applyAction, setValue, CARD, GameError, reinforcementsFor, owned } from '../js/game.js';
import { botAction } from '../js/bot.js';

const players = (n, bot = true) => Array.from({ length: n }, (_, i) => ({ name: 'P' + i, color: i, bot }));

test('the Earth map is playable', () => {
  const map = getMap('earth');
  assert.deepEqual(validateMap(map), []);
  assert.equal(map.territories.length, 72);
  assert.equal(map.continents.length, 8);
  for (const t of map.territories) for (const a of t.adj) assert.ok(map.territories[a].adj.includes(t.id), 'adjacency is symmetric');
});

test('random worlds are playable', () => {
  for (let seed = 1; seed < 40; seed++) {
    const map = getMap('random-' + seed * 977);
    assert.deepEqual(validateMap(map), [], 'seed ' + seed);
  }
});

test('card set values follow the fixed table', () => {
  const { INFANTRY: I, ARMOR: C, AIR: A, WILD: W } = CARD;
  assert.equal(setValue([A, A, A]), 4);
  assert.equal(setValue([I, I, I]), 6);
  assert.equal(setValue([C, C, C]), 8);
  assert.equal(setValue([I, C, A]), 10);
  assert.equal(setValue([W, C, C]), 12);
  assert.equal(setValue([W, C, A]), 0);
  assert.equal(setValue([I, I, C]), 0);
});

test('setup deals every territory and starting armies', () => {
  const map = getMap('earth');
  const s = createGame(map, players(4), {}, mulberry32(1));
  assert.ok(s.owner.every((o) => o >= 0 && o < 4));
  const total = s.players.map((_, p) => owned(s, p).length + s.setupLeft[p]);
  assert.ok(total.every((x) => x === total[0] || Math.abs(x - total[0]) <= 1 || x >= total[0]));
  assert.equal(s.phase, 'setup');
});

test('illegal moves are refused', () => {
  const map = getMap('earth');
  const rng = mulberry32(7);
  let s = createGame(map, players(3), { placement: 'auto' }, rng);
  const p = s.turn;
  const notMine = s.owner.findIndex((o) => o !== p);
  assert.throws(() => applyAction(map, s, { type: 'place', player: (p + 1) % 3, t: 0, n: 1 }, rng), GameError);
  assert.throws(() => applyAction(map, s, { type: 'place', player: p, t: notMine, n: 1 }, rng), /own territories/);
  assert.throws(() => applyAction(map, s, { type: 'endTurn', player: p }, rng), /placing/);
  assert.equal(s.reinforcements, reinforcementsFor(map, s, p));
});

test('attacking a neighbour resolves dice and conquest', () => {
  const map = getMap('earth');
  const rng = mulberry32(3);
  let s = createGame(map, players(2), { placement: 'auto' }, rng);
  const p = s.turn;
  // find a border pair and stack the attacker
  const from = s.owner.findIndex((o, t) => o === p && map.territories[t].adj.some((a) => s.owner[a] !== p));
  const to = map.territories[from].adj.find((a) => s.owner[a] !== p);
  s = applyAction(map, s, { type: 'place', player: p, t: from, n: s.reinforcements }, rng);
  s = structuredClone(s);
  s.armies[from] = 50; s.armies[to] = 1;
  s = applyAction(map, s, { type: 'blitz', player: p, from, to }, rng);
  assert.equal(s.owner[to], p);
  assert.ok(s.battle.conquered);
  if (s.phase === 'occupy') s = applyAction(map, s, { type: 'occupy', player: p, n: s.pending.max }, rng);
  assert.equal(s.phase, 'attack');
  const before = s.players[p].cards.length;
  s = applyAction(map, s, { type: 'endTurn', player: p }, rng);
  assert.equal(s.players[p].cards.length, before + 1, 'a card is drawn after a conquest');
});

function playOut(mapId, n, seed, settings) {
  const map = getMap(mapId);
  const rng = mulberry32(seed);
  let s = createGame(map, players(n), settings, rng);
  let steps = 0;
  while (s.phase !== 'gameover' && steps < 60000) {
    const a = botAction(map, s, s.turn);
    s = applyAction(map, s, a, rng);
    steps++;
    // invariants
    for (let t = 0; t < s.armies.length; t++) assert.ok(s.armies[t] >= 1 || s.phase === 'occupy', 'territory without armies');
  }
  return { s, steps };
}

test('bot games run to a winner', () => {
  const cases = [
    ['earth', 2, 1, {}], ['earth', 4, 2, {}], ['earth', 6, 3, { defenderDice: 2 }],
    ['earth', 3, 4, { placement: 'auto', fortify: 'adjacent' }], ['random-55', 5, 5, {}], ['random-91', 3, 6, {}],
  ];
  for (const [id, n, seed, settings] of cases) {
    const { s, steps } = playOut(id, n, seed, settings);
    assert.equal(s.phase, 'gameover', `${id} with ${n} players did not finish (${steps} steps, round ${s.round})`);
    assert.ok(s.owner.every((o) => o === s.winner));
  }
});
