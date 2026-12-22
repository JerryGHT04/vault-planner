"""Binary STL processing with numpy: stats + simplified preview mesh in one pass.

The Vault files are large (26 MB median, up to 360 MB / 7 M triangles). Each file
is read once: bounding box, volume and triangle count are computed, vertices are
welded, and the mesh is simplified with quadric edge collapse (fast_simplification),
which keeps thin walls and flat faces intact, unlike vertex clustering.
"""
import math
import os

import numpy as np

REC = np.dtype([("n", "<f4", (3,)), ("v", "<f4", (3, 3)), ("a", "<u2")])


def _load(path):
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        head = f.read(84)
    if len(head) < 84:
        raise ValueError("not an STL")
    n = int(np.frombuffer(head[80:84], "<u4")[0])
    if 84 + 50 * n != size:
        raise ValueError("ascii or malformed STL is not supported")
    recs = np.fromfile(path, dtype=REC, count=n, offset=84)
    return recs["v"].astype(np.float32)          # (n, 3, 3)


def _stats(tri):
    flat = tri.reshape(-1, 3)
    mn, mx = flat.min(0), flat.max(0)
    a, b, c = tri[:, 0].astype(np.float64), tri[:, 1].astype(np.float64), tri[:, 2].astype(np.float64)
    vol = abs(np.einsum("ij,ij->i", a, np.cross(b, c)).sum()) / 6.0
    return {"tris": int(len(tri)), "bbox": [float(x) for x in mn] + [float(x) for x in mx], "volume_mm3": float(vol)}


def _weld(tri, mn, grid=100.0):
    """Triangle soup -> (verts float32 (m,3), faces int32 (n,3)); vertices merged on a 10 µm grid."""
    flat = tri.reshape(-1, 3)
    q = np.round((flat - mn) * grid).astype(np.int64)         # grid 100 = 10 µm, 1000 = 1 µm; < 2^21 per axis
    key = (q[:, 0] << 42) | (q[:, 1] << 21) | q[:, 2]
    uniq, first, inv = np.unique(key, return_index=True, return_inverse=True)
    verts = flat[first]
    faces = inv.reshape(-1, 3).astype(np.int32)
    ok = (faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])
    return verts, faces[ok]


def _orient(verts):
    """Angle about Z that makes the footprint axis-aligned with the long side on X.

    Some Vault models (e.g. the L family) are modelled turned 45 degrees in the file."""
    xy = verts[:, :2].astype(np.float64)
    if len(xy) > 4000:
        xy = xy[np.linspace(0, len(xy) - 1, 4000).astype(int)]
    th = np.radians(np.arange(180))
    c, s = np.cos(th)[:, None], np.sin(th)[:, None]
    u = c * xy[:, 0] + s * xy[:, 1]
    v = -s * xy[:, 0] + c * xy[:, 1]
    area = (u.max(1) - u.min(1)) * (v.max(1) - v.min(1))
    best = int(area.argmin())
    rot = 0.0 if area[best] > area[0] * 0.99 else float(th[best])
    c, s = math.cos(rot), math.sin(rot)
    uu = c * xy[:, 0] + s * xy[:, 1]
    vv = -s * xy[:, 0] + c * xy[:, 1]
    if np.ptp(vv) > np.ptp(uu):
        rot += math.pi / 2
    return rot


def process(path, target_tris=800000, keep_below=1600000):
    """Return (stats dict, preview bytes, meta dict).

    preview bytes = float32 verts (nv*3) followed by uint32 faces (nf*3), rotated by
    meta['rot'] about Z and moved so the minimum corner is at the origin."""
    tri = _load(path)
    st = _stats(tri)
    mn = np.array(st["bbox"][:3], np.float32)
    big = len(tri) > keep_below
    # meshes we keep are only de-duplicated (1 µm) so their geometry is untouched; some Vault files are
    # non-manifold and quadric simplification tears them, so only the few huge files get simplified
    verts, faces = _weld(tri, mn, 100.0 if big else 1000.0)
    del tri
    if big and len(faces) > keep_below:                 # small/medium parts keep their full mesh
        import fast_simplification

        verts, faces = fast_simplification.simplify(verts, faces, target_count=target_tris, agg=7)
        verts = verts.astype(np.float32)
        faces = faces.astype(np.int32)
    rot = _orient(verts)
    c, s = math.cos(rot), math.sin(rot)
    x, y = verts[:, 0].copy(), verts[:, 1].copy()
    verts[:, 0] = c * x + s * y
    verts[:, 1] = -s * x + c * y
    lo = verts.min(0)
    verts -= lo
    dims = verts.max(0)
    meta = {"rot": rot, "dims": [round(float(d), 2) for d in dims], "nv": int(len(verts)), "nf": int(len(faces)),
            # shift back to file coordinates: file_xy = R(-rot) * (v + lo)
            "lo": [round(float(d), 4) for d in lo]}
    data = verts.astype("<f4").tobytes() + faces.astype("<u4").tobytes()
    return st, data, meta


def full_oriented(path, rot):
    """Full-resolution welded mesh in the preview frame (turned by rot about Z, min corner at 0)."""
    tri = _load(path)
    mn = tri.reshape(-1, 3).min(0)
    verts, faces = _weld(tri, mn, 1000.0)      # 1 µm: only exact duplicates merge, nothing new gets glued together
    del tri
    c, s = math.cos(rot), math.sin(rot)
    x, y = verts[:, 0].copy(), verts[:, 1].copy()
    verts[:, 0] = c * x + s * y
    verts[:, 1] = -s * x + c * y
    verts -= verts.min(0)
    return verts, faces, [float(d) for d in verts.max(0)]


def export_3mf(out_path, job, root, mesh_files):
    """Worker entry: job from the browser, mesh_files {id: (bin.gz path, meta json path)}."""
    import gzip
    import json

    from . import mf3

    def mesh_for(pid):
        fp, mp = mesh_files[pid]
        with open(mp) as f:
            meta = json.load(f)
        src = os.path.join(root, pid)
        # the preview of a huge file is simplified, and simplification tears the (already slightly non-manifold) Vault
        # meshes: e.g. M5 Module 2F goes from 13k to 101k non-manifold edges. The slicer always gets the real mesh then.
        simplified = (os.path.getsize(src) - 84) // 50 > meta["nf"]
        if job.get("quality") == "full" or simplified:
            return full_oriented(src, meta["rot"])
        with gzip.open(fp, "rb") as f:
            raw = f.read()
        nv, nf = meta["nv"], meta["nf"]
        verts = np.frombuffer(raw, "<f4", nv * 3).reshape(-1, 3)
        faces = np.frombuffer(raw, "<u4", nf * 3, offset=nv * 12).reshape(-1, 3)
        return verts, faces, meta["dims"]

    def laid(pid):
        verts, faces, dims = mesh_for(pid)
        if "top handle" not in pid.lower():
            return verts, faces, dims
        # printed on its side (least support); same turn as laysDown() in plate.js: (x, y, z) -> (x, -z, y)
        v = np.stack([verts[:, 0], -verts[:, 2], verts[:, 1]], 1).astype(np.float32)
        v -= v.min(0)
        return v, faces, [float(d) for d in v.max(0)]

    return mf3.write(out_path, job["plates"], laid, job["bed"], job.get("filaments") or [], job.get("name") or "Vault", job.get("printer") or "A1",
                     safe=job.get("safe", True))


if __name__ == "__main__":
    import sys
    import time

    for p in sys.argv[1:]:
        t = time.time()
        st, data, meta = process(p)
        print("%-60s %8d tris -> %6d  %.1fs  %.1f MB  dims %s" % (os.path.basename(p)[:60], st["tris"], meta["nf"], time.time() - t, len(data) / 1e6, meta["dims"]))
