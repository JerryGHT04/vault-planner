import test from 'node:test';
import assert from 'node:assert/strict';
import { spread, shells, slotCentres } from '../../src/vault_planner/web/inside.js';

test('spread uses the most even slots, or even spacing when there are not enough', () => {
  assert.deepEqual(spread(1, 100, [-30, 2, 40]), [2]);
  assert.deepEqual(spread(2, 90, [-40, -15, 15, 40]), [-15, 15]);
  assert.deepEqual(spread(2, 90, []), [-15, 15]);
  assert.deepEqual(spread(0, 90, [1]), []);
});

test('shells separates two triangles that share nothing', () => {
  assert.equal(shells([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0], null).length, 2);
});

test('slotCentres finds the middle of a slot from its two walls', () => {
  const wall = (x) => [x, 0, 0, x, 5, 0, x, 0, 2];          // faces along x
  const found = slotCentres([...wall(29), ...wall(31), ...wall(0), ...wall(100)], null, 0, 100);
  assert.deepEqual(found, [-20]);                            // the ends of the part are not slots
});
