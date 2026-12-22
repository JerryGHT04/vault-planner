// Same processing as ../../stl.py: binary STL -> stats + welded (and for huge files simplified) mesh.
import { simplify } from './simplify.js';

/* triangle soup, 9 floats per triangle */
export function parseSTL(buf) {
  if (buf.byteLength < 84) throw new Error('not an STL');
  const n = new DataView(buf).getUint32(80, true);
  if (84 + 50 * n !== buf.byteLength) throw new Error('ascii or malformed STL is not supported');
  const tri = new Float32Array(n * 9);
  const src = new Uint8Array(buf), dst = new Uint8Array(tri.buffer);
  for (let i = 0, o = 96, d = 0; i < n; i++, o += 50, d += 36) for (let k = 0; k < 36; k++) dst[d + k] = src[o + k];
  return tri;                                   // STL and every browser platform are little-endian
}

function statsOf(tri) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  let vol = 0;
  for (let i = 0; i < tri.length; i += 9) {
    for (let k = 0; k < 9; k++) { const x = tri[i + k], a = k % 3; if (x < mn[a]) mn[a] = x; if (x > mx[a]) mx[a] = x; }
    const ax = tri[i], ay = tri[i + 1], az = tri[i + 2], bx = tri[i + 3], by = tri[i + 4], bz = tri[i + 5], cx = tri[i + 6], cy = tri[i + 7], cz = tri[i + 8];
    vol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return { tris: tri.length / 9, bbox: [...mn, ...mx], volume_mm3: Math.abs(vol) / 6 };
}

/* merge vertices on a grid (100 = 10 µm, 1000 = 1 µm) and drop triangles that collapse */
function weld(tri, mn, grid) {
  const corners = tri.length / 3;
  let size = 1 << 16;
  while (size < corners / 3) size *= 2;          // about corners/6 unique vertices in a closed mesh
  let table = new Int32Array(size);              // vertex index + 1
  let keys = new Int32Array(3 * 65536), verts = new Float32Array(3 * 65536), count = 0;
  const hash = (x, y, z) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
  const faces = new Uint32Array(corners);
  for (let c = 0; c < corners; c++) {
    const x = Math.round(Math.fround((tri[c * 3] - mn[0]) * grid)), y = Math.round(Math.fround((tri[c * 3 + 1] - mn[1]) * grid)), z = Math.round(Math.fround((tri[c * 3 + 2] - mn[2]) * grid));
    let h = hash(x, y, z) & (size - 1), v;
    for (;;) {
      v = table[h] - 1;
      if (v < 0 || (keys[v * 3] === x && keys[v * 3 + 1] === y && keys[v * 3 + 2] === z)) break;
      h = (h + 1) & (size - 1);
    }
    if (v < 0) {
      v = count++;
      if (count * 3 > keys.length) {
        const k2 = new Int32Array(keys.length * 2); k2.set(keys); keys = k2;
        const v2 = new Float32Array(verts.length * 2); v2.set(verts); verts = v2;
      }
      keys[v * 3] = x; keys[v * 3 + 1] = y; keys[v * 3 + 2] = z;
      verts[v * 3] = tri[c * 3]; verts[v * 3 + 1] = tri[c * 3 + 1]; verts[v * 3 + 2] = tri[c * 3 + 2];
      table[h] = v + 1;
      if (count * 2 > size) {                    // keep the table half empty
        size *= 2; table = new Int32Array(size);
        for (let i = 0; i < count; i++) {
          let j = hash(keys[i * 3], keys[i * 3 + 1], keys[i * 3 + 2]) & (size - 1);
          while (table[j]) j = (j + 1) & (size - 1);
          table[j] = i + 1;
        }
      }
    }
    faces[c] = v;
  }
  // vertices in grid order, as numpy's unique gives them: the orientation sample below then matches the Python server
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  order.sort((a, b) => keys[a * 3] - keys[b * 3] || keys[a * 3 + 1] - keys[b * 3 + 1] || keys[a * 3 + 2] - keys[b * 3 + 2]);
  const rank = new Uint32Array(count), sorted = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const v = order[i];
    rank[v] = i; sorted[i * 3] = verts[v * 3]; sorted[i * 3 + 1] = verts[v * 3 + 1]; sorted[i * 3 + 2] = verts[v * 3 + 2];
  }
  for (let i = 0; i < corners; i++) faces[i] = rank[faces[i]];
  let m = 0;
  for (let i = 0; i < corners; i += 3) {
    const a = faces[i], b = faces[i + 1], c = faces[i + 2];
    if (a !== b && b !== c && a !== c) { faces[m++] = a; faces[m++] = b; faces[m++] = c; }
  }
  return { verts: sorted, faces: faces.slice(0, m) };
}

/* angle about Z that makes the footprint axis-aligned with the long side on X */
function orient(verts) {
  const n = verts.length / 3, m = Math.min(n, 4000), xs = new Float64Array(m), ys = new Float64Array(m);
  for (let i = 0; i < m; i++) { const j = n > 4000 ? Math.floor(i * (n - 1) / 3999) : i; xs[i] = verts[j * 3]; ys[i] = verts[j * 3 + 1]; }
  const extent = (th) => {
    const c = Math.cos(th), s = Math.sin(th);
    let a = Infinity, b = -Infinity, d = Infinity, e = -Infinity;
    for (let i = 0; i < m; i++) {
      const u = c * xs[i] + s * ys[i], v = -s * xs[i] + c * ys[i];
      if (u < a) a = u; if (u > b) b = u; if (v < d) d = v; if (v > e) e = v;
    }
    return [b - a, e - d];
  };
  let best = 0, bestArea = Infinity, area0 = 0;
  for (let deg = 0; deg < 180; deg++) {
    const [w, h] = extent(deg * Math.PI / 180), area = w * h;
    if (!deg) area0 = area;
    if (area < bestArea) { bestArea = area; best = deg * Math.PI / 180; }
  }
  let rot = bestArea > area0 * 0.99 ? 0 : best;
  const [w, h] = extent(rot);
  if (h > w) rot += Math.PI / 2;
  return rot;
}

/* turn verts in place by rot about Z, then move the minimum corner to the origin */
function place(verts, rot) {
  const c = Math.cos(rot), s = Math.sin(rot);
  for (let i = 0; i < verts.length; i += 3) { const x = verts[i], y = verts[i + 1]; verts[i] = c * x + s * y; verts[i + 1] = -s * x + c * y; }
  return toOrigin(verts);
}
function toOrigin(verts) {
  const lo = [Infinity, Infinity, Infinity], dims = [0, 0, 0];
  for (let i = 0; i < verts.length; i++) if (verts[i] < lo[i % 3]) lo[i % 3] = verts[i];
  for (let i = 0; i < verts.length; i++) { verts[i] -= lo[i % 3]; if (verts[i] > dims[i % 3]) dims[i % 3] = verts[i]; }
  return { lo, dims };
}
const round = (x, p) => Math.round(x * 10 ** p) / 10 ** p;

export function processSTL(buf, targetTris = 800000, keepBelow = 1600000) {
  let tri = parseSTL(buf);
  const stats = statsOf(tri), big = stats.tris > keepBelow;
  let { verts, faces } = weld(tri, stats.bbox, big ? 100 : 1000);
  tri = null;
  if (big && faces.length / 3 > keepBelow) ({ verts, faces } = simplify(verts, faces, targetTris, 7));
  const rot = orient(verts), { lo, dims } = place(verts, rot);
  const meta = { rot, dims: dims.map((d) => round(d, 2)), nv: verts.length / 3, nf: faces.length / 3, lo: lo.map((d) => round(d, 4)) };
  return { stats, verts, faces, meta };
}

export function fullOriented(buf, rot) {
  let tri = parseSTL(buf);
  const mn = [Infinity, Infinity, Infinity];
  for (let i = 0; i < tri.length; i++) if (tri[i] < mn[i % 3]) mn[i % 3] = tri[i];
  const { verts, faces } = weld(tri, mn, 1000);
  tri = null;
  return { verts, faces, dims: place(verts, rot).dims };
}

/* the Top Handle prints on its side: (x, y, z) -> (x, -z, y), as laysDown() in plate.js */
export function layDown({ verts, faces }) {
  const v = new Float32Array(verts.length);
  for (let i = 0; i < v.length; i += 3) { v[i] = verts[i]; v[i + 1] = -verts[i + 2]; v[i + 2] = verts[i + 1]; }
  return { verts: v, faces, dims: toOrigin(v).dims };
}
