// Same 3MF as ../../mf3.py (Bambu Studio / OrcaSlicer project with plates).
import { zipWriter } from './zip.js';

const GAP = 0.2;
const PRESETS = {
  A1: ['Bambu Lab A1 0.4 nozzle', '@BBL A1'], A1mini: ['Bambu Lab A1 mini 0.4 nozzle', '@BBL A1M'],
  P1S: ['Bambu Lab P1S 0.4 nozzle', '@BBL X1C'], H2D: ['Bambu Lab H2D 0.4 nozzle', '@BBL H2D'],
};
const BAMBU_FIL = { PLA: 'Bambu PLA Basic', 'PLA Matte': 'Bambu PLA Matte', 'PLA Silk': 'Bambu PLA Silk', PETG: 'Bambu PETG Basic',
  'PLA-CF': 'Bambu PLA-CF', TPU: 'Generic TPU', ABS: 'Generic ABS', ASA: 'Generic ASA' };
const attr = (s) => '"' + String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\r\n\t]/g, ' ') + '"';
const meta = (k, v) => `    <metadata key="${k}" value="${v}"/>\n`;
const head = '<?xml version="1.0" encoding="UTF-8"?>\n';

export function plateCols(n) {
  const v = Math.sqrt(n), r = Math.round(v);
  return (v > r ? r + 1 : r) || 1;
}

async function meshXml(write, v, faces, shift) {
  let s = '<mesh><vertices>\n';
  for (let i = 0; i < v.length; i += 3) {
    s += `<vertex x="${(v[i] - shift[0]).toFixed(4)}" y="${(v[i + 1] - shift[1]).toFixed(4)}" z="${v[i + 2].toFixed(4)}"/>\n`;
    if (s.length > 1 << 20) { await write(s); s = ''; }
  }
  s += '</vertices><triangles>\n';
  for (let i = 0; i < faces.length; i += 3) {
    s += `<triangle v1="${faces[i]}" v2="${faces[i + 1]}" v3="${faces[i + 2]}"/>\n`;
    if (s.length > 1 << 20) { await write(s); s = ''; }
  }
  await write(s + '</triangles></mesh>\n');
}

/* job as sent by plate.js; meshFor(id) -> Promise<{verts, faces, dims}> with the minimum corner at 0 */
export async function write3mf(job, meshFor, progress = () => {}) {
  const { plates, bed } = job, n = plates.length, cols = plateCols(n), safe = job.safe !== false;
  const objs = plates.flatMap((p, pi) => p.items.map((it, k) => ({ key: pi + '/' + k, pid: it.id, name: it.name, fil: p.fil, inst: 0, brim: +(it.brim || 0), gap: it.gap })));
  objs.forEach((o, i) => (o.oid = i + 1));
  const byKey = new Map(objs.map((o) => [o.key, o]));
  const zip = zipWriter();
  const text = (name, s) => zip.add(name, (w) => w(s));
  await text('[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    + '<Default Extension="config" ContentType="text/xml"/></Types>');
  await text('_rels/.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
  const plateCfg = [];
  let ident = 1000;
  await zip.add('3D/3dmodel.model', async (w) => {
    await w(head + '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
      + `<metadata name="Title">${String(job.name || 'Vault').replace(/[<&]/g, '')}</metadata>\n<metadata name="Application">BambuStudio-02.09.02.65</metadata>\n<metadata name="BambuStudio:3mfVersion">1</metadata>\n<resources>\n`);
    let last = null, mesh = null;
    for (const o of objs) {
      progress(o.oid - 1, objs.length, o.name);
      if (o.pid !== last) { mesh = null; mesh = await meshFor(o.pid); last = o.pid; }
      await w(`<object id="${o.oid}" type="model" name=${attr(o.name)}>\n`);
      await meshXml(w, mesh.verts, mesh.faces, [mesh.dims[0] / 2, mesh.dims[1] / 2]);   // centred, so a Z turn stays in place
      await w('</object>\n');
    }
    let build = '</resources>\n<build>\n';
    plates.forEach((p, pi) => {
      const ox = (pi % cols) * bed[0] * (1 + GAP), oy = -Math.floor(pi / cols) * bed[1] * (1 + GAP), insts = [];
      p.items.forEach((it, k) => {
        const o = byKey.get(pi + '/' + k), a = (it.rot || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        const f = (x, d = 6) => x.toFixed(d);
        build += `<item objectid="${o.oid}" transform="${f(c)} ${f(s)} 0 ${f(-s)} ${f(c)} 0 0 0 1 ${f(ox + it.cx, 4)} ${f(oy + it.cy, 4)} 0" printable="1"/>\n`;
        insts.push([o.oid, o.inst++, ++ident]);
      });
      plateCfg.push([pi + 1, p.name || '', insts]);
    });
    await w(build + '</build>\n</model>\n');
  });
  const x = ['<?xml version="1.0" encoding="UTF-8"?>\n<config>'];
  for (const o of objs) {
    const ext = o.fil === null || o.fil === undefined ? 1 : o.fil + 1;
    let m = o.brim > 0 ? meta('brim_type', 'outer_only') + meta('brim_width', o.brim) : '';
    if (m && o.gap !== null && o.gap !== undefined) m += meta('brim_object_gap', +o.gap);
    if (o.name.toLowerCase().includes('turn on support')) {
      m += meta('enable_support', 1) + meta('support_type', 'tree(auto)') + meta('support_on_build_plate_only', 1)
        + meta('support_top_z_distance', 0.3) + meta('support_bottom_z_distance', 0.3) + meta('support_interface_spacing', 0.3);
    } else m += meta('enable_support', 0);
    x.push(`  <object id="${o.oid}">\n    <metadata key="name" value=${attr(o.name)}/>\n    <metadata key="extruder" value="${ext}"/>\n${m}`
      + `    <part id="1" subtype="normal_part">\n      <metadata key="name" value=${attr(o.name)}/>\n`
      + '      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n    </part>\n  </object>');
  }
  for (const [id, name, insts] of plateCfg) {
    x.push(`  <plate>\n    <metadata key="plater_id" value="${id}"/>\n    <metadata key="plater_name" value=${attr(name)}/>\n    <metadata key="locked" value="false"/>`);
    for (const [oid, iid, ide] of insts) {
      x.push(`    <model_instance>\n      <metadata key="object_id" value="${oid}"/>\n      <metadata key="instance_id" value="${iid}"/>\n      <metadata key="identify_id" value="${ide}"/>\n    </model_instance>`);
    }
    x.push('  </plate>');
  }
  x.push('</config>\n');
  await text('Metadata/model_settings.config', x.join('\n'));
  // not a Bambu printer: the slicer keeps its own printer, filament and process settings
  if (!PRESETS[job.printer]) return { blob: zip.finish('model/3mf'), plates: n, objects: objs.length };
  const fils = job.filaments && job.filaments.length ? job.filaments : [{ hex: '#9aa4b5', material: 'PLA' }];
  const [pr, suf] = PRESETS[job.printer];
  const mats = fils.map((f) => f.material || 'PETG');
  const cfg = {
    filament_colour: fils.map((f) => (f.hex || '#9aa4b5').toUpperCase()),
    filament_type: mats.map((m) => m.split(/\s+/)[0].replace('-CF', '')),
    filament_settings_id: mats.map((m) => `${BAMBU_FIL[m] || 'Generic PETG'} ${suf}`),
    printer_settings_id: pr,
    print_settings_id: `0.20mm Standard ${suf}`,
    layer_height: '0.2',
  };
  if (safe) {
    const proc = { default_acceleration: ['2000'], outer_wall_acceleration: ['2000'], inner_wall_acceleration: ['2000'],
      top_surface_acceleration: ['2000'], travel_acceleration: ['3000'], initial_layer_speed: ['30'], initial_layer_infill_speed: ['60'], sparse_infill_pattern: 'gyroid' };
    Object.assign(cfg, proc);
    let filKeys = '';
    if (mats.every((m) => m.startsWith('PETG'))) {
      for (const k of ['textured_plate_temp', 'textured_plate_temp_initial_layer']) cfg[k] = mats.map(() => '80');
      filKeys = 'textured_plate_temp;textured_plate_temp_initial_layer';
    }
    cfg.different_settings_to_system = [Object.keys(proc).join(';'), ...fils.map(() => filKeys), ''];
  }
  await text('Metadata/project_settings.config', JSON.stringify(cfg, null, 1));
  return { blob: zip.finish('model/3mf'), plates: n, objects: objs.length };
}
