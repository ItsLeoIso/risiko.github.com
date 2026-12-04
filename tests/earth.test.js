import test from 'node:test';
import assert from 'node:assert/strict';
import { getMap } from '../js/maps.js';
import { EARTH } from '../js/earth.js';
import { echelon } from '../js/render.js';

const byName = (map, n) => map.territories.find((t) => t.name === n);

test('every Earth territory has land and the theatres add up', () => {
  const map = getMap('earth');
  for (const t of map.territories) assert.ok(t.hexes.length >= 3, `${t.name} has ${t.hexes.length} hexes`);
  assert.equal(map.continents.reduce((a, c) => a + c.territories.length, 0), EARTH.territories.length);
});

test('sea lanes join the right shores, including across the date line', () => {
  const map = getMap('earth');
  const alaska = byName(map, 'Alaska'), chukotka = byName(map, 'Chukotka');
  assert.ok(alaska.adj.includes(chukotka.id));
  const lane = map.routes.find((r) => (r.a === alaska.id && r.b === chukotka.id) || (r.b === alaska.id && r.a === chukotka.id));
  assert.ok(lane.wrap, 'the Bering lane wraps around the map edge');
  assert.ok(byName(map, 'Brazilian Highlands').adj.includes(byName(map, 'West Africa').id));
  assert.ok(byName(map, 'France').adj.includes(byName(map, 'Central Europe').id), 'land borders come from touching hexes');
});

test('unit-size marks grow with the army', () => {
  assert.deepEqual([1, 5, 10, 18, 30].map(echelon), ['|', '||', 'X', 'XX', 'XXX']);
});
