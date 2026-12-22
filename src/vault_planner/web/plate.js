import { t as _t } from './i18n.js';
/* Print-plate view: every part of the BoM laid out on build plates (one colour per plate),
   drawn on a model of the printer's bed with dimensions. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { textOn } from './filament.js';
import { PRINTERS } from './printers.js';

const SPACING = 6;           // gap between parts on a plate (mm)
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* smallest Z-rotation (deg, 0..90) that fits a w×d footprint into bed B, or null */
export function fitAngle(w, d, B) {
  for (let a = 0; a <= 90; a += 1) {
    const r = (a * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    if (w * c + d * s <= B[0] + 0.01 && w * s + d * c <= B[1] + 0.01) return a;
  }
  return null;
}
export function fitStatus(dims, bed) {        // dims = [x, y, z] in print orientation
  if (!dims) return null;
  if (dims[2] > bed[2] + 0.01) return { ok: false, why: _t`高 ${dims[2].toFixed(0)} mm 超过 ${bed[2]}` };
  const a = fitAngle(dims[0], dims[1], bed);
  if (a === null) return { ok: false, why: _t`底面 ${dims[0].toFixed(0)}×${dims[1].toFixed(0)} mm 放不下` };
  return { ok: true, angle: a };
}

/* a part printed standing: tall and thin (the modules stand on their back wall, as exported by USSA) */
const isTall = (it) => it.h > 100 && Math.min(it.w, it.d) * 2 < it.h;   // e.g. a 2F module: 105 thick, 230 tall
const BRIM = 6;   // mm of room kept for the slicer's automatic brim around parts printed standing (Bambu's default brim type is auto)
/* shelf packing; items: [{w, d, h, ...}] -> {plates:[{items:[{...it, rot, cx, cy}], over}]}
   opts.slinger: the bed moves along Y (A1, A1 mini) -> tall parts stand with their long side along Y, so the bed's
   motion pushes them edgewise instead of on their thin side. */
// parts that get knocked off the bed: small footprint and narrow or tall (stoppers, lock parts, pins, caps), or a thin long strip (rails)
const smallBrim = (it) => {
  const thin = Math.min(it.w, it.d), long = Math.max(it.w, it.d);
  if (long <= 100 && (thin < 30 || it.h > thin * 2)) return 5;
  return thin < 15 && long > 100 ? 4 : 0;
};
export function pack(items0, bed, opts = {}) {
  const B = [bed[0], bed[1]];
  const plates = [];
  const items = items0.map((it) => {
    if (!isTall(it)) {
      const b = smallBrim(it);
      if (!b) return it;
      // one brim-width between neighbours, so their brims merge and hold each other; no gap between brim and part
      const p = Math.max(0, b - SPACING);
      return { ...it, brim: b, gap: 0, lock: [[it.w + p, it.d + p, 0], [it.d + p, it.w + p, 90]] };
    }
    const long = Math.max(it.w, it.d), thin = Math.min(it.w, it.d), rot = it.w >= it.d ? 90 : 0;   // turned so the long side runs along Y
    // room for the slicer's brims on the thin side (the long side often fills the bed already): 2 brims + a little gap between neighbours
    const pad = 2 * BRIM + 2 - SPACING;
    // forced outer brim, wider for the thinnest parts (the M5 roof stands 240 mm tall on a 28 mm edge)
    return { ...it, pad, tall: true, brim: thin < 40 ? 10 : 8, lock: opts.slinger ? [[thin + pad, long, rot]] : [[thin + pad, long, rot], [long, thin + pad, (rot + 90) % 180]] };
  });
  // parts of similar height share a plate: the flat ones finish in a few layers instead of waiting for one tall part,
  // and the tall ones keep each other company (the nozzle is not crossing an empty bed for hundreds of layers)
  const band = (it) => (it.h <= 10 ? 0 : it.h <= 40 ? 1 : 2);
  const sorted = [...items].sort((a, b) => band(b) - band(a) || Math.max(b.w, b.d) - Math.max(a.w, a.d) || b.w * b.d - a.w * a.d);
  const tryPlace = (pl, it, opts) => {
    const m = Math.max(pl.m || 0, it.brim && !it.tall ? it.brim : 0), W = B[0] - 2 * m, D = B[1] - 2 * m;
    if (pl.shelves.some((s) => s.x - SPACING > W) || (pl.shelves.length && pl.shelves.at(-1).y + pl.shelves.at(-1).h > D)) return false;
    for (const sh of pl.shelves) for (const [w, d, r] of opts) {
      if (d <= sh.h + 0.01 && sh.x + w <= W + 0.01) { pl.items.push({ ...it, rot: r, cx: sh.x + w / 2, cy: sh.y + d / 2 }); sh.x += w + SPACING; pl.m = m; return true; }
    }
    const last = pl.shelves[pl.shelves.length - 1];
    const top = last ? last.y + last.h + SPACING : 0;
    for (const [w, d, r] of [...opts].sort((a, b) => a[1] - b[1])) {
      if (w <= W + 0.01 && top + d <= D + 0.01) { pl.shelves.push({ y: top, h: d, x: w + SPACING }); pl.items.push({ ...it, rot: r, cx: w / 2, cy: top + d / 2 }); pl.m = m; return true; }
    }
    return false;
  };
  for (const it of sorted) {
    let opts = [[it.w, it.d, 0], [it.d, it.w, 90]].filter(([w, d]) => w <= B[0] + 0.01 && d <= B[1] + 0.01);
    if (it.lock) { const l = it.lock.filter(([w, d]) => w <= B[0] + 0.01 && d <= B[1] + 0.01); if (l.length) opts = l; }
    if (it.tall && it.h > 150 && opts.length && it.h <= bed[2] + 0.01) {   // smaller tall parts (handles) share the tall-parts plate
      // a part printed standing gets a plate of its own, in the middle: one that tips over cannot knock the others down
      const [w, d, r] = opts[0];
      plates.push({ items: [{ ...it, rot: r, cx: B[0] / 2, cy: B[1] / 2 }], shelves: [], over: false, solo: true, tall: true });
      continue;
    }
    if (it.h > bed[2] + 0.01 || !opts.length) {
      const a = it.h <= bed[2] + 0.01 ? fitAngle(it.w, it.d, B) : null;
      plates.push({ items: [{ ...it, rot: a ?? 0, cx: B[0] / 2, cy: B[1] / 2 }], shelves: [], over: a === null, solo: true });
      continue;
    }
    if (!plates.some((pl) => !pl.solo && pl.band === band(it) && tryPlace(pl, it, opts))) {
      const pl = { items: [], shelves: [], over: false, band: band(it) };
      if (!tryPlace(pl, it, opts)) { const [w, d, r] = opts[0]; pl.items.push({ ...it, rot: r, cx: w / 2, cy: d / 2 }); pl.shelves.push({ y: 0, h: d, x: w + SPACING }); }
      plates.push(pl);
    }
  }
  plates.forEach((pl) => {            // centre the content on the plate
    if (pl.solo) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    pl.items.forEach((i) => { const [w, d] = i.rot === 90 || i.rot === 270 ? [i.d, i.w] : i.rot && i.rot % 180 ? [i.d, i.w] : [i.w, i.d]; x0 = Math.min(x0, i.cx - w / 2); x1 = Math.max(x1, i.cx + w / 2); y0 = Math.min(y0, i.cy - d / 2); y1 = Math.max(y1, i.cy + d / 2); });
    const dx = (B[0] - (x1 - x0)) / 2 - x0, dy = (B[1] - (y1 - y0)) / 2 - y0;
    pl.items.forEach((i) => { i.cx += dx; i.cy += dy; });
  });
  return plates;
}

/* ---------- viewer ---------- */
let ui = null;
function build() {
  const m = document.createElement('div');
  m.id = 'plateModal'; m.hidden = true;
  m.innerHTML = _t`<div class="mbox">
    <div class="mhd"><b id="plTitle">打印平台</b><span class="spacer"></span>
      <button data-a="prev" title="←">‹ 上一盘</button><span id="plIdx"></span><button data-a="next" title="→">下一盘 ›</button>
      <select id="plQual" title="3MF 里的网格精度"><option value="preview">标准（大文件用原始网格）</option><option value="full">全部用原始 STL 网格</option></select>
      <label title="写进 3MF：热床 80°C（全部是 PETG 时）、首层 30 mm/s、螺旋体填充（喷嘴不会刮到交叉线）、加速度 2000（空驶 3000）"><input type="checkbox" id="plSafe" checked>防失败设置</label>
      <button data-a="3mf" class="primary">下载 3MF（已分盘）</button>
      <button data-a="close" title="Esc">关闭</button></div>
    <div class="mbody">
      <div id="plList"></div>
      <div id="plView"><div id="plLabels"></div></div>
      <div id="plInfo"></div>
    </div></div>`;
  document.body.append(m);
  const view = m.querySelector('#plView');
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  view.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9ecf1);
  const camera = new THREE.PerspectiveCamera(32, 1, 5, 20000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a93a6, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8); sun.position.set(300, -500, 900); scene.add(sun);
  const back = new THREE.DirectionalLight(0xc8d6ff, 0.5); back.position.set(-400, 600, 300); scene.add(back);
  const bedG = new THREE.Group(), partG = new THREE.Group(), selG = new THREE.Group();
  scene.add(bedG, partG, selG);
  ui = { m, view, renderer, scene, camera, controls, bedG, partG, selG, labels: [], open: false };
  const resize = () => { const w = view.clientWidth, h = view.clientHeight; if (!w || !h) return; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  new ResizeObserver(resize).observe(view);
  const loop = () => {
    if (!ui.open) return;
    controls.update(); renderer.render(scene, camera); placeLabels();
    requestAnimationFrame(loop);
  };
  ui.start = () => { resize(); loop(); };
  m.querySelector('[data-a=close]').onclick = close;
  m.querySelector('[data-a="3mf"]').onclick = (e) => export3mf(e.target);
  m.querySelector('[data-a=prev]').onclick = () => show(ui.idx - 1);
  m.querySelector('[data-a=next]').onclick = () => show(ui.idx + 1);
  m.addEventListener('click', (e) => { if (e.target === m) close(); });
  window.addEventListener('keydown', (e) => {
    if (!ui.open) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'ArrowLeft') show(ui.idx - 1);
    if (e.key === 'ArrowRight') show(ui.idx + 1);
  }, true);
  // pick a part
  let down = null;
  const el = renderer.domElement;
  el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  el.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const r = el.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = rc.intersectObjects(partG.children, true)[0];
    let o = hit && hit.object; while (o && o.userData.k === undefined) o = o.parent;
    select(o ? o.userData.k : null);
  });
}

function label(text, pos, cls = '', style = null) {
  const d = document.createElement('div');
  d.className = 'plLabel ' + cls; d.textContent = text; if (style) Object.assign(d.style, style);
  ui.m.querySelector('#plLabels').append(d);
  ui.labels.push({ d, pos: new THREE.Vector3(...pos), bed: /\b(bed|tag)\b/.test(cls) });   // bed + colour tag survive part selection
}
function clearLabels(keepBed = false) {
  ui.labels = ui.labels.filter((l) => { if (keepBed && l.bed) return true; l.d.remove(); return false; });
}
function placeLabels() {
  const r = ui.renderer.domElement.getBoundingClientRect();
  ui.labels.forEach((l) => {
    const p = l.pos.clone().project(ui.camera);
    l.d.style.display = p.z > 1 ? 'none' : '';
    l.d.style.transform = `translate(-50%,-50%) translate(${(p.x * 0.5 + 0.5) * r.width}px,${(-p.y * 0.5 + 0.5) * r.height}px)`;
  });
}
function dimLine(a, b, color = 0x1d2330) {
  const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
  return new THREE.Line(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
}

function drawBed(bed, name, over) {
  const g = ui.bedG; g.clear(); clearLabels();
  const [X, Y, Z] = bed;
  const shape = new THREE.Shape(); const R = 8;
  shape.moveTo(R, 0); shape.lineTo(X - R, 0); shape.quadraticCurveTo(X, 0, X, R); shape.lineTo(X, Y - R); shape.quadraticCurveTo(X, Y, X - R, Y);
  shape.lineTo(R, Y); shape.quadraticCurveTo(0, Y, 0, Y - R); shape.lineTo(0, R); shape.quadraticCurveTo(0, 0, R, 0);
  const plate = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false }), new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.85, metalness: 0.2 }));
  plate.position.z = -3.01; g.add(plate);
  const pts = [];
  for (let v = 10; v < X; v += 10) pts.push(v, 0, 0.05, v, Y, 0.05);
  for (let v = 10; v < Y; v += 10) pts.push(0, v, 0.05, X, v, 0.05);
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x4a515b })));
  const big = [];
  for (let v = 50; v < X; v += 50) big.push(v, 0, 0.08, v, Y, 0.08);
  for (let v = 50; v < Y; v += 50) big.push(0, v, 0.08, X, v, 0.08);
  const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(big, 3));
  g.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: 0x6b7480 })));
  const vol = new THREE.BoxGeometry(X, Y, Z).translate(X / 2, Y / 2, Z / 2);
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(vol), new THREE.LineBasicMaterial({ color: over ? 0xd33a2c : 0x9aa3b2, transparent: true, opacity: over ? 0.9 : 0.45 })));
  g.add(dimLine([0, -14, 0], [X, -14, 0], 0x5a6270), dimLine([-14, 0, 0], [-14, Y, 0], 0x5a6270), dimLine([X + 10, Y + 10, 0], [X + 10, Y + 10, Z], 0x5a6270));
  label(`${X} mm`, [X / 2, -24, 0], 'bed'); label(`${Y} mm`, [-30, Y / 2, 0], 'bed'); label(_t`高 ${Z} mm`, [X + 12, Y + 12, Z / 2], 'bed');
  label(name, [X / 2, Y + 18, 0], 'bed name');
}

function fitCamera(bed, items) {
  const [X, Y, Z] = bed;
  let top = 0; items.forEach((i) => { top = Math.max(top, i.h); });
  const s = Math.max(X, Y, ...items.map((i) => Math.max(i.w, i.d)));
  const h = Math.max(top, 40);
  ui.controls.target.set(X / 2, Y / 2, Math.min(h, Z) / 3);
  const dist = (Math.max(s, h) * 1.15) / Math.tan((ui.camera.fov * Math.PI) / 360) * 0.75 + h * 0.6;
  ui.camera.position.set(X / 2 + dist * 0.22, Y / 2 - dist * 0.78, dist * 0.62 + h * 0.3);
}

// printed on its side instead of as modelled (standing): the least support of all ways down (checked on the mesh)
export const laysDown = (id) => /Top Handle/i.test(id);
const layGeo = new WeakMap();
function geoFor(id) {
  const g = state.getGeo(id);
  if (!g || !laysDown(id)) return g;
  if (!layGeo.has(g)) { const c = g.clone(); c.rotateX(Math.PI / 2); c.computeBoundingBox(); const m = c.boundingBox.min; c.translate(-m.x, -m.y, -m.z); layGeo.set(g, c); }
  return layGeo.get(g);
}
let state = null;   // {plates, bed, printer, getGeo, getMeta, onFocus}
function show(i) {
  if (!state || !state.plates.length) return;
  ui.idx = (i + state.plates.length) % state.plates.length;
  const pl = state.plates[ui.idx];
  drawBed(state.bed, state.printer, pl.over);
  ui.partG.clear(); ui.selG.clear();
  pl.items.forEach((it, j) => {
    const geo = geoFor(it.id);
    const grp = new THREE.Group();
    const col = new THREE.Color(it.hex || '#9aa4b5');
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.55, metalness: 0.05, flatShading: true, emissive: col.getHSL({}).l < 0.15 ? 0x15171c : 0x000000 });
    const mesh = geo ? new THREE.Mesh(geo, mat) : new THREE.Mesh(new THREE.BoxGeometry(it.w, it.d, it.h).translate(it.w / 2, it.d / 2, it.h / 2), mat);
    mesh.position.set(-it.w / 2, -it.d / 2, 0);
    grp.add(mesh);
    grp.position.set(it.cx, it.cy, 0);
    grp.rotation.z = (it.rot * Math.PI) / 180;
    grp.userData.k = j; grp.userData.dark = col.getHSL({}).l < 0.15;
    ui.partG.add(grp);
  });
  // which filament goes in for this plate: big tag at the front edge of the bed
  const hx = pl.hex || '#9aa4b5';
  label(_t`第 ${ui.idx + 1} 盘 · ${pl.fil || _t('未指定耗材（') + (pl.role || '') + _t('）')}`, [state.bed[0] / 2, -48, 0], 'tag', { background: hx, color: textOn(hx), border: '1px solid rgba(0,0,0,.25)' });
  $('#plTitle').innerHTML = _t`打印平台 · ${esc(state.printer)} ${state.bed.join('×')} mm · <span class="fil"><span class="sw" style="background:${hx}"></span>${esc(pl.fil || _t('未指定耗材'))}</span>`;
  $('#plIdx').textContent = ` ${ui.idx + 1} / ${state.plates.length} `;
  [...ui.m.querySelectorAll('#plList .pl')].forEach((d, k) => d.classList.toggle('on', k === ui.idx));
  const on = ui.m.querySelector('#plList .pl.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  fitCamera(state.bed, pl.items);
  const f = state.focus ? pl.items.findIndex((x) => x.id === state.focus) : -1;
  select(f >= 0 ? f : (pl.items.length === 1 ? 0 : null));
}
const $ = (s) => ui.m.querySelector(s);

function select(j) {
  ui.selG.clear(); clearLabels(true);
  const pl = state.plates[ui.idx];
  const it = j === null || j === undefined ? null : pl.items[j];
  ui.partG.children.forEach((g, k) => g.children[0].material.emissive?.setHex(k === j ? 0x3a3010 : (g.userData.dark ? 0x15171c : 0)));
  const info = $('#plInfo');
  const grams = pl.items.reduce((a, x) => a + (x.g || 0), 0);
  let html = _t`<h3>第 ${ui.idx + 1} 盘</h3><p>${pl.fil ? `<span class="sw" style="background:${pl.hex}"></span>${esc(pl.fil)}` : _t('未指定耗材')} · ${pl.items.length} 件 · 约 ${grams.toFixed(0)} g</p>`;
  if (pl.over) html += _t`<p class="warn">这个零件放不进 ${esc(state.printer)}（${esc(pl.items[0].why || '')}）。需要更大的打印机，或在切片软件里分割。</p>`;
  else if (pl.solo && pl.items[0].rot) html += _t`<p class="warn">需要斜放 ${pl.items[0].rot}° 才放得下。</p>`;
  if (it) {
    const [w, d, h] = [it.w, it.d, it.h];
    const r = (it.rot * Math.PI) / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
    const W = w * c + d * s, D = w * s + d * c, x0 = it.cx - W / 2, y0 = it.cy - D / 2;
    const box = new THREE.BoxGeometry(W + 2, D + 2, h + 1).translate(it.cx, it.cy, h / 2);
    ui.selG.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: 0xff7a2f })));
    ui.selG.add(dimLine([x0, y0 - 6, 0.3], [x0 + W, y0 - 6, 0.3], 0xff7a2f), dimLine([x0 - 6, y0, 0.3], [x0 - 6, y0 + D, 0.3], 0xff7a2f), dimLine([x0 + W + 4, y0 - 4, 0], [x0 + W + 4, y0 - 4, h], 0xff7a2f));
    label(`${w.toFixed(1)}`, [x0 + W / 2, y0 - 12, 0], 'dim'); label(`${d.toFixed(1)}`, [x0 - 14, y0 + D / 2, 0], 'dim'); label(`${h.toFixed(1)}`, [x0 + W + 10, y0 - 6, h / 2], 'dim');
    const meta = state.getMeta(it.id);
    html += _t`<h3>选中</h3><p><b>${esc(it.name)}</b></p>
      <p>尺寸 <b>${w.toFixed(1)} × ${d.toFixed(1)} × ${h.toFixed(1)}</b> mm${it.rot ? _t`（旋转 ${it.rot}°）` : ''}</p>
      <p>数量 ${it.n} 中第 ${it.k} 件 · 约 ${(it.g || 0).toFixed(0)} g</p>
      <p class="path">${esc(it.id)}</p>
      <p>原始 STL ${it.mb} MB${meta && meta.nf ? _t` · 预览 ${meta.nf.toLocaleString()} 面` : ''}</p>
      <div class="bar"><button data-a="full">显示原始精度</button><a class="btn" href="/api/stl?id=${encodeURIComponent(it.id)}&dl=1" download>下载 STL</a></div>`;
  } else html += _t('<p class="hint">点盘上的零件看尺寸、下载 STL。</p>');
  html += _t('<h3>本盘零件</h3>') + summarize(pl.items).map((x) => `<div class="item"><span class="t">${esc(x.name)}</span><b>×${x.c}</b></div>`).join('');
  info.innerHTML = html;
  const fb = info.querySelector('[data-a=full]');
  if (fb) fb.onclick = () => loadFull(it, fb);
}
const summarize = (items) => { const m = new Map(); items.forEach((i) => { const r = m.get(i.id) || { name: i.name, c: 0 }; r.c++; m.set(i.id, r); }); return [...m.values()]; };

/* original STL -> same frame as the preview (rotated by meta.rot about Z, min corner at 0) */
const fullCache = {};
async function loadFull(it, btn) {
  const meta = state.getMeta(it.id);
  if (+it.mb > 120 && !confirm(_t`原始文件 ${it.mb} MB，加载需要一些时间和内存，继续吗？`)) return;
  btn.disabled = true; btn.textContent = _t('加载中…');
  try {
    let geo = fullCache[it.id];
    if (!geo) {
      const buf = await (await fetch('/api/stl?id=' + encodeURIComponent(it.id))).arrayBuffer();
      const dv = new DataView(buf), n = dv.getUint32(80, true);
      const pos = new Float32Array(n * 9);
      const rot = meta ? meta.rot : 0, lo = meta && meta.lo ? meta.lo : null;
      const c = Math.cos(rot), s = Math.sin(rot);
      let mn = [Infinity, Infinity, Infinity];
      for (let i = 0; i < n; i++) {
        const o = 84 + i * 50 + 12;
        for (let v = 0; v < 3; v++) {
          const x = dv.getFloat32(o + v * 12, true), y = dv.getFloat32(o + v * 12 + 4, true), z = dv.getFloat32(o + v * 12 + 8, true);
          const k = i * 9 + v * 3;
          pos[k] = c * x + s * y; pos[k + 1] = -s * x + c * y; pos[k + 2] = z;
          if (pos[k] < mn[0]) mn[0] = pos[k]; if (pos[k + 1] < mn[1]) mn[1] = pos[k + 1]; if (z < mn[2]) mn[2] = z;
        }
      }
      if (lo) mn = lo;
      for (let k = 0; k < pos.length; k += 3) { pos[k] -= mn[0]; pos[k + 1] -= mn[1]; pos[k + 2] -= mn[2]; }
      geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      if (laysDown(it.id)) { geo.rotateX(Math.PI / 2); geo.computeBoundingBox(); const m = geo.boundingBox.min; geo.translate(-m.x, -m.y, -m.z); }
      geo.computeBoundingSphere();
      fullCache[it.id] = geo;
    }
    const pl = state.plates[ui.idx];
    pl.items.forEach((x, k) => { if (x.id === it.id) ui.partG.children[k].children[0].geometry = geo; });
    btn.textContent = _t`原始精度（${(geo.attributes.position.count / 3).toLocaleString()} 面）`;
  } catch (e) { btn.disabled = false; btn.textContent = _t('加载失败，重试'); }
}

function close() { if (!ui) return; ui.open = false; ui.m.hidden = true; }

/* rows: [{id, name, qty, hex, fil, g(per piece), mb}], getDims(id) -> [x,y,z] print orientation */
async function export3mf(btn) {
  if (!state || !state.plates.length) return;
  const over = state.plates.filter((p) => p.over).length;
  if (over && !confirm(_t`有 ${over} 个零件放不进 ${state.printer}，这些盘也会导出（零件会超出平台）。继续吗？`)) return;
  // filaments actually used -> extruder 1..n (A1 + AMS lite has 4 slots)
  const used = [...new Set(state.plates.map((p) => p.fi).filter((x) => x !== null && x !== undefined))];
  const job = {
    name: state.title, bed: state.bed, printer: state.printerKey, quality: ui.m.querySelector('#plQual').value, safe: ui.m.querySelector('#plSafe').checked,
    filaments: used.map((i) => state.filaments[i]),
    plates: state.plates.map((p, i) => ({
      name: `${i + 1} ${p.fil || (_t('未指定 ') + (p.role || ''))}`.trim(), fil: p.fi === null || p.fi === undefined ? null : used.indexOf(p.fi),
      items: p.items.map((it) => ({ id: it.id, name: it.name, cx: +it.cx.toFixed(3), cy: +it.cy.toFixed(3), rot: it.rot, ...(it.brim ? { brim: it.brim } : {}), ...(it.gap === 0 ? { gap: 0 } : {}) })),
    })),
  };
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = _t('正在生成 3MF…');
  try {
    const r = await fetch('/api/3mf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    btn.textContent = _t`已生成 ${j.mb} MB，开始下载`;
    const a = document.createElement('a');
    a.href = `/api/3mf?f=${j.key}&name=${encodeURIComponent(state.title)}`; a.download = ''; document.body.append(a); a.click(); a.remove();
    if (used.length > 4 && /^A1/.test(state.printerKey)) alert(_t`这个方案用了 ${used.length} 种耗材，A1 的 AMS lite 只有 4 个槽位，切片时需要中途换料。`);
  } catch (e) { alert(_t('导出失败：') + e.message); btn.textContent = old; }
  setTimeout(() => { btn.disabled = false; btn.textContent = old; }, 4000);
}

let lastArgs = null;
export function openPlates(args) {
  lastArgs = args;
  const { rows, bed, printer, printerKey, getDims, getGeo, getMeta, focus, title, filaments, slinger = false } = args;
  if (!ui) build();
  const groups = new Map();
  rows.forEach((r) => {
    let d = getDims(r.id);
    if (!d) return;
    if (laysDown(r.id)) d = [d[0], d[2], d[1]];
    const key = r.fil || '\u0000' + (r.role || '');
    if (!groups.has(key)) groups.set(key, { fil: r.fil, hex: r.hex, fi: r.fi, role: r.fil ? '' : r.role, items: [] });
    const st = fitStatus(d, bed);
    for (let k = 1; k <= r.qty; k++) groups.get(key).items.push({ id: r.id, name: r.name, w: d[0], d: d[1], h: d[2], hex: r.hex, g: r.g, mb: r.mb, n: r.qty, k, why: st && !st.ok ? st.why : '' });
  });
  const plates = [];
  let gi = 0;
  groups.forEach((g) => { gi++; pack(g.items, bed, { slinger }).forEach((p) => plates.push({ ...p, fil: g.fil, hex: g.hex, fi: g.fi, role: g.role, gi })); });
  plates.sort((a, b) => (!a.fil - !b.fil) || (a.gi - b.gi) || (a.over - b.over));   // same filament together, unassigned last
  state = { plates, bed, printer, printerKey, getGeo, getMeta, focus, title: title || 'vault', filaments: filaments || [] };
  // the print-safety settings are Bambu process settings: only offered where the 3MF can carry them
  const bambu = !!PRINTERS[printerKey]?.bambu, safe = ui.m.querySelector('#plSafe');
  safe.disabled = !bambu; safe.closest('label').hidden = !bambu;
  const list = ui.m.querySelector('#plList');
  const nOver = plates.filter((p) => p.over).length;
  list.innerHTML = _t`<p class="hint">共 ${plates.length} 盘${nOver ? _t`，其中 <b class="bad">${nOver}</b> 个零件放不下` : ''}。按耗材颜色分盘，自动排布仅供参考。高件和容易被碰掉的小件会带边缘。${plates.some((pl) => pl.tall) ? _t('站着打的高零件每盘只放一个。') : ''}</p>` +
    plates.map((p, i) => {
      const first = i === 0 || plates[i - 1].gi !== p.gi;
      const same = plates.filter((q) => q.gi === p.gi);
      const g = same.reduce((s, q) => s + q.items.reduce((t, it) => t + (it.g || 0), 0), 0);
      const hx = p.hex || '#9aa4b5';
      const head = first ? _t`<div class="plGroup" style="border-left-color:${hx}"><span class="sw" style="background:${hx}"></span><b>${esc(p.fil || _t('未指定耗材 · ') + (p.role || ''))}</b><small>${same.length} 盘 · 约 ${Math.round(g)} g</small></div>` : '';
      return head + _t`<div class="pl${p.over ? ' over' : ''}" data-i="${i}"><span class="sw" style="background:${hx}"></span>
      <span class="t">第 ${i + 1} 盘 · ${esc(p.fil || _t('未指定'))}<small>${p.items.length} 件${p.over ? _t(' · 放不下') : ''}</small></span></div>`;
    }).join('') + (plates.some((p) => !p.fil) ? _t('<p class="hint bad">有零件没指定耗材：到「耗材配色」里选好配色，它们会自动分到对应颜色的盘。</p>') : '');
  list.querySelectorAll('.pl').forEach((d) => { d.onclick = () => { state.focus = null; show(+d.dataset.i); }; });
  ui.m.hidden = false; ui.open = true; ui.start();
  const start = focus ? Math.max(0, plates.findIndex((p) => p.items.some((x) => x.id === focus))) : 0;
  show(start);
  return plates.length;
}
