import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gridPlan } from '../../src/vault_planner/web/dividers.js';

test('wall to wall sizes follow the hole grid', () => {
  for (const [fam, w] of [['S', 12], ['M', 20], ['L', 26], ['XL', 32]]) assert.equal(gridPlan(fam, 5, 1, 0).crossLen, w);
  for (let n = 3; n <= 7; n++) assert.deepEqual(gridPlan('M', n, 0, 1).segments, [{ from: 0, len: 4 * n }]);
});

test('a cross divider takes three rows', () => {
  assert.deepEqual(gridPlan('M', 5, 1, 1).segments.map((r) => r.len), [9, 8]);
  assert.deepEqual(gridPlan('M', 6, 2, 2).segments.map((r) => r.len), [6, 6, 6]);
  const g = gridPlan('M', 5, 2, 1);
  assert.deepEqual(g.segments.map((r) => r.len), [5, 5, 4]);
  assert.equal(g.short.length, 1);
});

test('limits', () => {
  const g = gridPlan('S', 3, 9, 9);
  assert.equal(g.fits, false);
  assert.deepEqual([g.a, g.b], [4, 4]);
  assert.equal(gridPlan('L2', 5, 1, 1), null);
});
