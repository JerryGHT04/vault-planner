// Browser-only build: catalog, STL processing and 3MF export on a synthetic Vault. Run: node --test tests/js
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { buildCatalog, findVault } from '../../src/vault_planner/web/local/catalog.js';
import { processSTL } from '../../src/vault_planner/web/local/mesh.js';
import { simplify } from '../../src/vault_planner/web/local/simplify.js';
import { write3mf } from '../../src/vault_planner/web/local/threemf.js';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
execFileSync(process.platform === 'win32' ? 'python' : 'python3', [path.join(here, '..', 'fake_vault.py'), dir]);
const list = fs.readdirSync(dir, { recursive: true }).map((p) => String(p).split(path.sep).join('/')).filter((p) => p.endsWith('.stl'));
const read = (id) => { const b = fs.readFileSync(path.join(dir, id)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };

function unzip(buf) {
  const out = {};
  for (let at = 0; buf.readUInt32LE(at) === 0x04034b50;) {
    const size = buf.readUInt32LE(at + 18), nlen = buf.readUInt16LE(at + 26), data = at + 30 + nlen;
    out[buf.toString('utf8', at + 30, data)] = zlib.inflateRawSync(buf.subarray(data, data + size)).toString();
    assert.equal(out[buf.toString('utf8', at + 30, data)].length > 0, true);
    at = data + size;
  }
  return out;
}

test('catalog and folder detection', () => {
  const parts = buildCatalog(list.map((p) => ({ path: p, size: 1 })));
  assert.equal(parts.length, 17);
  const m = parts.find((p) => p.name === 'M5 Module 1F');
  assert.deepEqual([m.source, m.family, m.n, m.kind, m.floors], ['drawer', 'M', 5, 'module', 1]);
  assert.equal(findVault(list), '');
  assert.equal(findVault(list.map((p) => 'Vault/' + p)), 'Vault/');
  assert.equal(findVault(['a/b.stl']), null);
});

test('process and export', async () => {
  const id = list.find((p) => p.includes('Runner Stopper'));
  const r = processSTL(read(id));
  assert.equal(r.meta.nv, 8);
  assert.equal(r.meta.nf, 12);
  const job = { bed: [256, 256, 256], printer: 'A1', filaments: [{ hex: '#ff6a13', material: 'PETG' }],
    plates: [{ name: '1 & "x"', fil: 0, items: [{ id, name: 'Runner Stopper', cx: 128, cy: 128, rot: 0, brim: 5, gap: 0 }] }] };
  const out = await write3mf(job, async () => ({ verts: r.verts, faces: r.faces, dims: r.meta.dims }));
  const z = unzip(Buffer.from(await out.blob.arrayBuffer()));
  const cfg = JSON.parse(z['Metadata/project_settings.config']);
  assert.deepEqual(cfg.textured_plate_temp, ['80']);
  assert.equal(cfg.sparse_infill_pattern, 'gyroid');
  assert.match(z['Metadata/model_settings.config'], /brim_object_gap" value="0"/);
  assert.equal(z['3D/3dmodel.model'].match(/<triangle /g).length, 12);
});

test('a non-Bambu printer keeps its own settings', async () => {
  const id = list.find((p) => p.includes('Runner Stopper')), r = processSTL(read(id));
  const job = { bed: [220, 220, 250], printer: 'K1', plates: [{ name: '1', fil: null, items: [{ id, name: 'x', cx: 110, cy: 110, rot: 0 }] }] };
  const out = await write3mf(job, async () => ({ verts: r.verts, faces: r.faces, dims: r.meta.dims }));
  const z = unzip(Buffer.from(await out.blob.arrayBuffer()));
  assert.ok(z['Metadata/model_settings.config']);
  assert.equal(z['Metadata/project_settings.config'], undefined);
});

test('simplify keeps the shape', () => {
  const n = 60, verts = [], faces = [];                       // a flat grid can lose nearly every triangle
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) verts.push(x, y, 0);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const a = y * (n + 1) + x; faces.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1); }
  const r = simplify(new Float32Array(verts), new Uint32Array(faces), 800);
  assert.ok(r.faces.length / 3 <= 900, String(r.faces.length / 3));
  const xs = r.verts.filter((_, i) => i % 3 === 0);
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [0, n]);
});
