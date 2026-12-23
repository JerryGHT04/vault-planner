// Geometry helpers for what goes inside drawers and cases. Plain arrays only, so they can be tested without three.js.

// centres (relative to the middle of the part) of the slots cut into a flat divider, read from the slot walls
export function slotCentres(pos, index, axis, length) {
  const n = index ? index.length / 3 : pos.length / 9, at = (i) => (index ? index[i] : i) * 3, hits = [];
  for (let t = 0; t < n; t++) {
    const a = at(t * 3), b = at(t * 3 + 1), c = at(t * 3 + 2);
    const u = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]], v = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
    const nr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...nr);
    if (!l || Math.abs(nr[axis]) / l < 0.99) continue;
    const m = (pos[a + axis] + pos[b + axis] + pos[c + axis]) / 3;
    if (m > 4 && m < length - 4) hits.push(m);
  }
  hits.sort((x, y) => x - y);
  const groups = [];
  hits.forEach((h) => { const g = groups[groups.length - 1]; if (g && h - g[g.length - 1] < 4) g.push(h); else groups.push([h]); });
  return groups.map((g) => (g[0] + g[g.length - 1]) / 2 - length / 2);
}

// n positions across a span centred on 0: the slots that divide it most evenly, or plain even spacing without enough slots
export function spread(n, span, slots = []) {
  if (n <= 0) return [];
  if (n > slots.length) return Array.from({ length: n }, (_, i) => -span / 2 + (span * (i + 1)) / (n + 1));
  let best = null, score = Infinity;
  const walk = (from, picked) => {
    if (picked.length === n) {
      const edges = [-span / 2, ...picked, span / 2];
      const s = edges.slice(1).reduce((sum, e, i) => sum + (e - edges[i]) ** 2, 0);
      if (s < score - 1e-6) { score = s; best = picked; }
      return;
    }
    for (let i = from; i < slots.length; i++) walk(i + 1, [...picked, slots[i]]);
  };
  walk(0, []);
  return best;
}

// split a mesh into its separate shells (the rod file holds two rods); returns one flat triangle array per shell
export function shells(pos, index) {
  const n = index ? index.length : pos.length / 3, vert = (i) => (index ? index[i] : i) * 3, ids = new Map(), of = [], parent = [];
  for (let i = 0; i < n; i++) {
    const a = vert(i), key = `${pos[a].toFixed(2)},${pos[a + 1].toFixed(2)},${pos[a + 2].toFixed(2)}`;
    let id = ids.get(key);
    if (id === undefined) { id = parent.length; parent.push(id); ids.set(key, id); }
    of.push(id);
  }
  const root = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let i = 0; i + 2 < n; i += 3) { const r = root(of[i]); parent[root(of[i + 1])] = r; parent[root(of[i + 2])] = r; }
  const out = new Map();
  for (let i = 0; i + 2 < n; i += 3) {
    const r = root(of[i]);
    if (!out.has(r)) out.set(r, []);
    for (let k = 0; k < 3; k++) { const a = vert(i + k); out.get(r).push(pos[a], pos[a + 1], pos[a + 2]); }
  }
  return [...out.values()];
}
