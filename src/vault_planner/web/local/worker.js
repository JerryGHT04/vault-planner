// Heavy work off the page: reading STLs and writing the 3MF. One job at a time, to keep memory down.
import { processSTL, fullOriented, layDown } from './mesh.js';
import { write3mf } from './threemf.js';

async function exportJob({ job, files, meshes }) {
  const meshFor = async (id) => {
    const file = files[id], m = meshes[id];
    // the preview of a huge file is simplified; the slicer always gets the real mesh
    const simplified = (file.size - 84) / 50 > m.meta.nf + 0.5 && (file.size - 84) / 50 > 1600000;
    let mesh = job.quality === 'full' || simplified
      ? fullOriented(await file.arrayBuffer(), m.meta.rot)
      : { verts: new Float32Array(m.buf, 0, m.meta.nv * 3), faces: new Uint32Array(m.buf, m.meta.nv * 12, m.meta.nf * 3), dims: m.meta.dims };
    return id.toLowerCase().includes('top handle') ? layDown(mesh) : mesh;
  };
  return write3mf(job, meshFor);
}

self.onmessage = async ({ data }) => {
  const { n, type } = data;
  try {
    if (type === 'process') {
      const r = processSTL(await data.file.arrayBuffer());
      const buf = new ArrayBuffer(r.meta.nv * 12 + r.meta.nf * 12);
      new Float32Array(buf, 0, r.meta.nv * 3).set(r.verts);
      new Uint32Array(buf, r.meta.nv * 12).set(r.faces);
      self.postMessage({ n, result: { stats: r.stats, meta: r.meta, buf } }, [buf]);
    } else self.postMessage({ n, result: await exportJob(data) });
  } catch (e) {
    self.postMessage({ n, error: String((e && e.message) || e) });
  }
};
