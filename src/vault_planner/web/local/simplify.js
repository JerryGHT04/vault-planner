// Quadric edge-collapse simplification, a typed-array port of Sven Forstmann's Fast-Quadric-Mesh-Simplification (MIT),
// the algorithm behind the fast-simplification package the Python server uses.
export function simplify(verts, faces, target, agg = 7) {
  const nv = verts.length / 3;
  let nt = faces.length / 3;
  const p = Float64Array.from(verts), tv = Int32Array.from(faces);
  const err = new Float64Array(nt * 4), nrm = new Float32Array(nt * 3), del = new Uint8Array(nt), dirty = new Uint8Array(nt);
  const q = new Float64Array(nv * 10), tstart = new Int32Array(nv), tcount = new Int32Array(nv), border = new Uint8Array(nv);
  let refT = new Int32Array(nt * 6), refV = new Uint8Array(nt * 6), nrefs = 0;
  const grow = (need) => {
    if (need <= refT.length) return;
    const len = Math.max(need, Math.ceil(refT.length * 1.5));
    const a = new Int32Array(len); a.set(refT); refT = a;
    const b = new Uint8Array(len); b.set(refV); refV = b;
  };

  const det = (m, a11, a12, a13, a21, a22, a23, a31, a32, a33) =>
    m[a11] * m[a22] * m[a33] + m[a13] * m[a21] * m[a32] + m[a12] * m[a23] * m[a31]
    - m[a13] * m[a22] * m[a31] - m[a11] * m[a23] * m[a32] - m[a12] * m[a21] * m[a33];
  const vertexError = (m, x, y, z) => m[0] * x * x + 2 * m[1] * x * y + 2 * m[2] * x * z + 2 * m[3] * x + m[4] * y * y
    + 2 * m[5] * y * z + 2 * m[6] * y + m[7] * z * z + 2 * m[8] * z + m[9];
  const m = new Float64Array(10), res = [0, 0, 0];
  function edgeError(a, b) {                     // error of collapsing edge a-b; best position left in res
    for (let k = 0; k < 10; k++) m[k] = q[a * 10 + k] + q[b * 10 + k];
    const d = det(m, 0, 1, 2, 1, 4, 5, 2, 5, 7);
    if (d !== 0 && !(border[a] && border[b])) {
      res[0] = -1 / d * det(m, 1, 2, 3, 4, 5, 6, 5, 7, 8);
      res[1] = 1 / d * det(m, 0, 2, 3, 1, 5, 6, 2, 7, 8);
      res[2] = -1 / d * det(m, 0, 1, 3, 1, 4, 6, 2, 5, 8);
      return vertexError(m, res[0], res[1], res[2]);
    }
    const x1 = p[a * 3], y1 = p[a * 3 + 1], z1 = p[a * 3 + 2], x2 = p[b * 3], y2 = p[b * 3 + 1], z2 = p[b * 3 + 2];
    const e1 = vertexError(m, x1, y1, z1), e2 = vertexError(m, x2, y2, z2), e3 = vertexError(m, (x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
    const e = Math.min(e1, e2, e3);
    if (e === e3) { res[0] = (x1 + x2) / 2; res[1] = (y1 + y2) / 2; res[2] = (z1 + z2) / 2; }
    else if (e === e2) { res[0] = x2; res[1] = y2; res[2] = z2; }
    else { res[0] = x1; res[1] = y1; res[2] = z1; }
    return e;
  }
  function triError(t) {
    for (let j = 0; j < 3; j++) err[t * 4 + j] = edgeError(tv[t * 3 + j], tv[t * 3 + (j + 1) % 3]);
    err[t * 4 + 3] = Math.min(err[t * 4], err[t * 4 + 1], err[t * 4 + 2]);
  }

  function updateMesh(iteration) {
    if (iteration > 0) {                         // drop deleted triangles
      let dst = 0;
      for (let i = 0; i < nt; i++) {
        if (del[i]) continue;
        tv.copyWithin(dst * 3, i * 3, i * 3 + 3); err.copyWithin(dst * 4, i * 4, i * 4 + 4); nrm.copyWithin(dst * 3, i * 3, i * 3 + 3);
        del[dst] = 0; dirty[dst] = dirty[i]; dst++;
      }
      nt = dst;
    }
    tcount.fill(0);
    for (let i = 0; i < nt * 3; i++) tcount[tv[i]]++;
    let at = 0;
    for (let v = 0; v < nv; v++) { tstart[v] = at; at += tcount[v]; tcount[v] = 0; }
    grow(nt * 3); nrefs = nt * 3;
    for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) {
      const v = tv[t * 3 + j], r = tstart[v] + tcount[v]++;
      refT[r] = t; refV[r] = j;
    }
    if (iteration > 0) return;
    const ids = [], count = [];                  // border vertices: neighbours met only once
    for (let v = 0; v < nv; v++) {
      ids.length = 0; count.length = 0;
      for (let j = 0; j < tcount[v]; j++) {
        const t = refT[tstart[v] + j];
        for (let k = 0; k < 3; k++) {
          const id = tv[t * 3 + k], at2 = ids.indexOf(id);
          if (at2 < 0) { ids.push(id); count.push(1); } else count[at2]++;
        }
      }
      for (let j = 0; j < ids.length; j++) if (count[j] === 1) border[ids[j]] = 1;
    }
    for (let t = 0; t < nt; t++) {
      const a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      const l = Math.hypot(x, y, z) || 1;
      x /= l; y /= l; z /= l;
      nrm[t * 3] = x; nrm[t * 3 + 1] = y; nrm[t * 3 + 2] = z;
      const w = -(x * p[a] + y * p[a + 1] + z * p[a + 2]);
      const plane = [x * x, x * y, x * z, x * w, y * y, y * z, y * w, z * z, z * w, w * w];
      for (const v of [a / 3, b / 3, c / 3]) for (let k = 0; k < 10; k++) q[v * 10 + k] += plane[k];
    }
    for (let t = 0; t < nt; t++) triError(t);
  }

  function flipped(i0, i1, deleted) {            // would moving i0 to res fold a triangle over?
    for (let k = 0; k < tcount[i0]; k++) {
      const r = tstart[i0] + k, t = refT[r];
      if (del[t]) continue;
      const s = refV[r], id1 = tv[t * 3 + (s + 1) % 3], id2 = tv[t * 3 + (s + 2) % 3];
      if (id1 === i1 || id2 === i1) { deleted[k] = 1; continue; }
      let ax = p[id1 * 3] - res[0], ay = p[id1 * 3 + 1] - res[1], az = p[id1 * 3 + 2] - res[2];
      let bx = p[id2 * 3] - res[0], by = p[id2 * 3 + 1] - res[1], bz = p[id2 * 3 + 2] - res[2];
      const al = Math.hypot(ax, ay, az) || 1, bl = Math.hypot(bx, by, bz) || 1;
      ax /= al; ay /= al; az /= al; bx /= bl; by /= bl; bz /= bl;
      if (Math.abs(ax * bx + ay * by + az * bz) > 0.999) return true;
      let x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
      const l = Math.hypot(x, y, z) || 1;
      deleted[k] = 0;
      if ((x * nrm[t * 3] + y * nrm[t * 3 + 1] + z * nrm[t * 3 + 2]) / l < 0.2) return true;
    }
    return false;
  }

  let removed = 0;
  function updateTriangles(i0, v, deleted) {     // re-attach v's triangles to i0
    const start = tstart[v], n = tcount[v];
    for (let k = 0; k < n; k++) {
      const t = refT[start + k], s = refV[start + k];
      if (del[t]) continue;
      if (deleted[k]) { del[t] = 1; removed++; continue; }
      tv[t * 3 + s] = i0; dirty[t] = 1; triError(t);
      grow(nrefs + 1); refT[nrefs] = t; refV[nrefs] = s; nrefs++;
    }
  }

  const total = nt;
  let d0 = new Uint8Array(64), d1 = new Uint8Array(64);
  for (let iteration = 0; iteration < 100; iteration++) {
    if (total - removed <= target) break;
    if (iteration % 5 === 0) updateMesh(iteration);
    dirty.fill(0);
    const threshold = 1e-9 * (iteration + 3) ** agg;
    for (let t = 0; t < nt; t++) {
      if (err[t * 4 + 3] > threshold || del[t] || dirty[t]) continue;
      for (let j = 0; j < 3; j++) {
        if (err[t * 4 + j] >= threshold) continue;
        const i0 = tv[t * 3 + j], i1 = tv[t * 3 + (j + 1) % 3];
        if (border[i0] !== border[i1]) continue;
        edgeError(i0, i1);
        const px = res[0], py = res[1], pz = res[2];
        if (tcount[i0] > d0.length) d0 = new Uint8Array(tcount[i0] * 2);
        if (tcount[i1] > d1.length) d1 = new Uint8Array(tcount[i1] * 2);
        d0.fill(0, 0, tcount[i0]); d1.fill(0, 0, tcount[i1]);
        if (flipped(i0, i1, d0)) continue;
        if (flipped(i1, i0, d1)) continue;
        p[i0 * 3] = px; p[i0 * 3 + 1] = py; p[i0 * 3 + 2] = pz;
        for (let k = 0; k < 10; k++) q[i0 * 10 + k] += q[i1 * 10 + k];
        const at = nrefs;
        updateTriangles(i0, i0, d0);
        updateTriangles(i0, i1, d1);
        tstart[i0] = at; tcount[i0] = nrefs - at;
        break;
      }
      if (total - removed <= target) break;
    }
  }

  const map = new Int32Array(nv).fill(-1), outF = [], outV = [];
  let n = 0, m2 = 0;
  const f = new Uint32Array((total - removed) * 3);
  for (let t = 0; t < nt; t++) {
    if (del[t]) continue;
    for (let j = 0; j < 3; j++) {
      const v = tv[t * 3 + j];
      if (map[v] < 0) { map[v] = n++; outV.push(v); }
      f[m2++] = map[v];
    }
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const v = outV[i] * 3; out[i * 3] = p[v]; out[i * 3 + 1] = p[v + 1]; out[i * 3 + 2] = p[v + 2]; }
  return { verts: out, faces: f.slice(0, m2) };
}
