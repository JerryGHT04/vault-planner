import { t as _t } from './i18n.js';
/* Assembly manual (IKEA / LEGO style) built from the current plan, rendered in the browser and written as a PDF.
   Every page is drawn on an A4 canvas (150 dpi), the 3D views come from an offscreen three.js renderer:
   parts added in a step are orange, the rest light grey, blue arrows show where the new parts go. */
import * as THREE from 'three';

const PW = 1240, PH = 1754;                 // A4 at 150 dpi
const FONT = '"Noto Sans SC","Source Han Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
const ORANGE = 0xf0892e, GREY = 0xdfe1e4, DARK = 0x4a4f57, BLUE = '#2f7de1';
const DARK_TAGS = new Set(['knob', 'latch', 'hingeTop', 'hingeBot', 'handle', 'chandle', 'stopper', 'rod']);

let R = null;   // offscreen renderer
function renderer() {
  if (R) return R;
  const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
  r.setPixelRatio(1); r.setClearColor(0xffffff, 1);
  r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 1.05;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb9bcc2, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(0.6, 1, 0.8); scene.add(sun);
  const fill = new THREE.DirectionalLight(0xffffff, 0.5); fill.position.set(-1, 0.3, -0.4); scene.add(fill);
  const camera = new THREE.PerspectiveCamera(20, 1, 1, 50000);
  R = { r, scene, camera, root: new THREE.Group() };
  scene.add(R.root);
  return R;
}
const edgeCache = new WeakMap();
// outlines only on light meshes: on the dense scans every facet edge would be drawn and the part turns black
const triCount = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
const edgesOf = (geo) => { if (triCount(geo) > 25000) return null; let e = edgeCache.get(geo); if (!e) { e = new THREE.EdgesGeometry(geo, 50); edgeCache.set(geo, e); } return e; };
const lineMat = new THREE.LineBasicMaterial({ color: 0x2a2e35 });
const matCache = {};
const mat = (c) => (matCache[c] ||= new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0, flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));

/* render a list of scene objects: [{obj, hl:Set(tags)|'all', show:Set(tags)|null, move:{tag:[dx,dy,dz]}, keepColor}] */
export function shot(items, w, h, dir = [1, 0.85, 1.3]) {
  const { r, scene, camera, root } = renderer();
  root.clear();
  const arrows = [], hlMeshes = [];
  items.forEach((it) => {
    const o = it.obj; root.add(o);
    o.updateMatrixWorld(true);
    const meshes = []; o.traverse((m) => { if (m.isMesh) meshes.push(m); else if (m.isLineSegments) m.visible = false; });
    meshes.forEach((m) => {
      const tag = m.userData.part || 'module';
      if (it.show && !it.show.has(tag)) { m.visible = false; return; }
      const hl = it.hl === 'all' || (it.hl && it.hl.has(tag));
      if (hl && it.detail) hlMeshes.push(m);
      if (!it.keepColor) m.material = mat(hl ? ORANGE : DARK_TAGS.has(tag) ? DARK : GREY);
      if (!it.keepColor && !m.children.some((c) => c.userData.edge)) { const eg = edgesOf(m.geometry); if (eg) { const l = new THREE.LineSegments(eg, lineMat); l.userData.edge = true; m.add(l); } }
      let mv = it.move && it.move[tag];
      if (mv === 'ex') mv = m.userData.ex ? m.userData.ex.map((v) => v * (it.exScale || 1)) : null;   // the part's own explode direction (e.g. stoppers and rods go out sideways)
      if (mv) {
        m.userData.from = new THREE.Box3().setFromObject(m);
        const from = m.userData.from.getCenter(new THREE.Vector3());
        m.position.x += mv[0]; m.position.y += mv[1]; m.position.z += mv[2];
        m.updateMatrixWorld(true);
        const to = new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3());
        arrows.push([to, from]);
      }
    });
  });
  const box = new THREE.Box3();
  root.traverse((m) => { if (m.isMesh && m.visible) box.expandByObject(m); });
  if (box.isEmpty()) return null;
  const c = box.getCenter(new THREE.Vector3()), rad = box.getBoundingSphere(new THREE.Sphere()).radius;
  r.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  const d = new THREE.Vector3(...dir).normalize();
  const fitH = rad / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)), fitW = fitH / Math.min(1, camera.aspect);
  camera.position.copy(c).addScaledVector(d, Math.max(fitH, fitW) * 0.92);
  camera.lookAt(c); camera.updateMatrixWorld();
  r.render(scene, camera);
  const proj = (v) => { const p = v.clone().project(camera); return [(p.x * 0.5 + 0.5) * w, (-p.y * 0.5 + 0.5) * h]; };
  const res = { canvas: r.domElement, arrows: arrows.map(([a, b]) => [proj(a), proj(b)]) };
  const img = document.createElement('canvas'); img.width = w; img.height = h; img.getContext('2d').drawImage(res.canvas, 0, 0);
  // small new parts (stoppers, rods…) get a magnified close-up, like the circles in an IKEA manual
  let detail = null;
  if (hlMeshes.length) {
    const near = hlMeshes.map((m) => { const b = new THREE.Box3().setFromObject(m); if (m.userData.from) b.union(m.userData.from); return b; })
      .sort((a, b) => a.getCenter(new THREE.Vector3()).distanceTo(camera.position) - b.getCenter(new THREE.Vector3()).distanceTo(camera.position))[0];
    const sz = near.getSize(new THREE.Vector3()), dr = Math.max(sz.x, sz.y, sz.z) / 2 + 25;
    if (dr < rad * 0.6) {
      const dc = near.getCenter(new THREE.Vector3()), S = 420;
      const at = proj(dc);   // where it is in the main picture (before the camera changes)
      r.setSize(S, S, false); camera.aspect = 1; camera.updateProjectionMatrix();
      const from = camera.position.clone().sub(c).normalize();
      const dist = dr / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2));
      camera.position.copy(dc).addScaledVector(from, dist); camera.lookAt(dc); camera.updateMatrixWorld();
      r.render(scene, camera);
      const di = document.createElement('canvas'); di.width = S; di.height = S; di.getContext('2d').drawImage(r.domElement, 0, 0);
      const dp = (v) => { const q = v.clone().project(camera); return [(q.x * 0.5 + 0.5) * S, (-q.y * 0.5 + 0.5) * S]; };
      detail = { img: di, at, size: S, arrows: arrows.map(([a, b]) => [dp(a), dp(b)]) };
    }
  }
  root.clear();
  return { img, arrows: res.arrows, detail };
}

const thumbCache = {};
function thumb(geo, key) {
  if (thumbCache[key]) return thumbCache[key];
  const m = new THREE.Mesh(geo); m.userData.part = 'x';
  const g = new THREE.Group(); g.add(m);
  const s = shot([{ obj: g, hl: 'all' }], 220, 220, [0.9, 1.1, 1.2]);
  return (thumbCache[key] = s && s.img);
}

/* ---------- 2D page drawing ---------- */
function newPage(title, no) {
  const cv = document.createElement('canvas'); cv.width = PW; cv.height = PH;
  const x = cv.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, PW, PH);
  x.fillStyle = '#3d3f43'; x.fillRect(0, 50, PW, 74);
  x.fillStyle = '#fff'; x.font = `500 38px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(title, PW / 2, 88);
  x.font = `400 18px ${FONT}`; x.textAlign = 'left'; x.fillStyle = '#a9adb3'; x.fillText('vault', 18, 88);
  x.textAlign = 'right'; x.fillText(no, PW - 18, 88);
  return { cv, x };
}
function arrow(x, a, b) {
  // from b (where the part goes) back towards a (where it is drawn now): draw a → b, shortened
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy); if (L < 25) return;
  const ux = dx / L, uy = dy / L, s = [a[0] + ux * L * 0.15, a[1] + uy * L * 0.15], e = [a[0] + ux * L * 0.8, a[1] + uy * L * 0.8];
  x.strokeStyle = BLUE; x.fillStyle = BLUE; x.lineWidth = 12; x.lineCap = 'round';
  x.beginPath(); x.moveTo(s[0], s[1]); x.lineTo(e[0] - ux * 16, e[1] - uy * 16); x.stroke();
  x.beginPath(); x.moveTo(e[0] + ux * 14, e[1] + uy * 14); x.lineTo(e[0] - ux * 22 - uy * 20, e[1] - uy * 22 + ux * 20); x.lineTo(e[0] - ux * 22 + uy * 20, e[1] - uy * 22 - ux * 20); x.closePath(); x.fill();
}
function wrap(x, text, maxW) {
  const out = []; let line = '';
  for (const ch of text.match(/[A-Za-z0-9\u00C0-\u024F×\-“”’'().,:;!?]+ ?|./g) || []) { if (x.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; } else line += ch; }
  if (line) out.push(line); return out;
}
function drawStep(pg, top, hgt, st) {
  const { x } = pg;
  // number
  x.strokeStyle = '#1d1f23'; x.lineWidth = 3; x.beginPath(); x.arc(70, top + 46, 28, 0, Math.PI * 2); x.stroke();
  x.fillStyle = '#1d1f23'; x.font = `600 28px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(st.no), 70, top + 47);
  if (st.title) { x.textAlign = 'left'; x.font = `600 24px ${FONT}`; x.fillText(st.title, 112, top + 47); }
  // parts box (what you need for this step)
  const chips = [...(st.parts || []), ...(st.hw || []).map((h) => ({ hw: h.name, n: h.n }))];
  let boxH = 0;
  if (chips.length) {
    const cw = 150, chH = 170, per = Math.min(chips.length, 7), rows = Math.ceil(chips.length / 7);
    const bw = per * cw + 20; boxH = rows * chH + 16;
    const bx = PW - 40 - bw, by = top + 12;
    x.strokeStyle = '#9aa0a8'; x.lineWidth = 2; x.setLineDash([]); x.strokeRect(bx, by, bw, boxH);
    chips.forEach((c, i) => {
      const cx = bx + 10 + (i % 7) * cw, cy = by + 8 + Math.floor(i / 7) * chH;
      if (c.img) x.drawImage(c.img, cx + 15, cy, 120, 120);
      else if (c.hw) { // a bolt icon
        x.fillStyle = '#555b63'; x.fillRect(cx + 30, cy + 54, 80, 12); x.fillRect(cx + 22, cy + 44, 14, 32);
        for (let k = 0; k < 8; k++) { x.fillStyle = '#8a9099'; x.fillRect(cx + 42 + k * 9, cy + 54, 3, 12); }
      }
      x.fillStyle = '#1d1f23'; x.font = `600 22px ${FONT}`; x.textAlign = 'center';
      x.fillText(`${c.n}×`, cx + cw / 2, cy + 132);
      x.font = `400 15px ${FONT}`; x.fillStyle = '#555';
      const nm = c.hw || c.name || ''; x.fillText(nm.length > 18 ? nm.slice(0, 17) + '…' : nm, cx + cw / 2, cy + 156);
    });
  }
  // picture
  x.font = `400 24px ${FONT}`;
  const capLines = wrap(x, st.text || '', PW - 160);
  const imgTop = top + Math.max(90, 20 + boxH + 10), imgH = hgt - (imgTop - top) - capLines.length * 34 - 30;
  const fit = (im, bx, by, bw, bh) => { const k = Math.min(bw / im.width, bh / im.height), w = im.width * k, h = im.height * k; x.drawImage(im, bx + (bw - w) / 2, by + (bh - h) / 2, w, h); return [bx + (bw - w) / 2, by + (bh - h) / 2, w, h]; };
  if (!st.shot && imgH > 120) {   // no 3D view for this step: show the parts big
    const big = (st.parts || []).filter((c) => c.img), wEach = (PW - 120) / Math.max(1, Math.min(big.length, 4));
    big.slice(0, 4).forEach((c, i) => fit(c.img, 60 + i * wEach + 6, imgTop, wEach - 12, imgH));
  }
  if (st.shot && imgH > 120) {
    const oy = imgTop, H = imgH, W = PW - 120, s = H > 100 && shot(st.shot, W, H, st.dir);
    if (s) {
      x.drawImage(s.img, 60, oy); s.arrows.forEach(([a, b]) => arrow(x, [a[0] + 60, a[1] + oy], [b[0] + 60, b[1] + oy]));
      if (s.detail) {
        const R = Math.min(170, H / 2 - 10), ax = 60 + s.detail.at[0], ay = oy + s.detail.at[1];
        const cx = ax < PW / 2 ? PW - 60 - R - 10 : 60 + R + 10, cy = oy + H - R - 10;   // on the side away from the part
        x.strokeStyle = '#1d1f23'; x.lineWidth = 2.5;
        x.beginPath(); x.arc(ax, ay, 34, 0, Math.PI * 2); x.stroke();
        const dx = cx - ax, dy = cy - ay, L = Math.hypot(dx, dy);
        x.beginPath(); x.moveTo(ax + (dx / L) * 34, ay + (dy / L) * 34); x.lineTo(cx - (dx / L) * R, cy - (dy / L) * R); x.stroke();
        x.save(); x.beginPath(); x.arc(cx, cy, R, 0, Math.PI * 2); x.closePath(); x.fillStyle = '#fff'; x.fill(); x.clip();
        x.drawImage(s.detail.img, cx - R, cy - R, R * 2, R * 2);
        const k = (R * 2) / s.detail.size; s.detail.arrows.forEach(([a, b]) => arrow(x, [cx - R + a[0] * k, cy - R + a[1] * k], [cx - R + b[0] * k, cy - R + b[1] * k]));
        x.restore();
        x.lineWidth = 4; x.beginPath(); x.arc(cx, cy, R, 0, Math.PI * 2); x.stroke();
      }
    }
  }
  x.fillStyle = '#1d1f23'; x.font = `400 24px ${FONT}`; x.textAlign = 'center';
  capLines.forEach((l, i) => x.fillText(l, PW / 2, top + hgt - 20 - (capLines.length - 1 - i) * 34));
}

/* ---------- PDF: one JPEG per page ---------- */
function writePdf(jpegs) {
  const enc = new TextEncoder(), parts = [], offs = [];
  let len = 0;
  const push = (b) => { if (typeof b === 'string') b = enc.encode(b); parts.push(b); len += b.length; };
  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const n = jpegs.length, obj = (i, body) => { offs[i] = len; push(`${i} 0 obj\n`); body(); push('\nendobj\n'); };
  const pageIds = jpegs.map((_, i) => 3 + i * 3);
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] >>`));
  jpegs.forEach((j, k) => {
    const p = 3 + k * 3, c = p + 1, im = p + 2, W = 595.28, H = 841.89;
    obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${c} 0 R >>`));
    const cs = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(c, () => push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
    obj(im, () => { push(`<< /Type /XObject /Subtype /Image /Width ${PW} /Height ${PH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${j.length} >>\nstream\n`); push(j); push('\nendstream'); });
  });
  const xref = len, total = 3 + n * 3;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(`${String(offs[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
const toJpeg = (cv) => { const b = atob(cv.toDataURL('image/jpeg', 0.88).split(',')[1]); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };

/* ---------- the manual ---------- */
export async function makeManual(ctx, progress = () => {}) {
  const { pieces, title } = ctx;
  const S = (a) => new Set(a);
  let objSeq = 0;   // every copy gets its own uid, so its open/closed state is its own
  const obj = (p, extra = {}) => ctx.pieceObject({ ...JSON.parse(JSON.stringify(p)), open: false, uid: -100000 - (objSeq++), ...extra });
  const placed = (p, extra) => { const o = obj(p, extra); o.position.set(...p.pos); return o; };
  const chip = (part, n) => { if (!part) return null; const g = ctx.getGeo(part.id); return { name: part.name, n, img: g ? thumb(g, part.id) : null }; };
  const chips = (list) => list.map(([p, n]) => chip(p, n)).filter(Boolean);
  const pagesSteps = [];   // [{section, steps:[...]}]
  let no = 0;
  const step = (sec, s) => { s.no = ++no; sec.steps.push(s); };

  // group identical drawers / cases
  const keyOf = (p) => JSON.stringify(Object.entries(p).filter(([k]) => !['uid', 'pos', 'open', 'facadeColor'].includes(k)).sort());
  const groups = new Map();
  pieces.forEach((p) => { if (p.type !== 'drawer' && p.type !== 'sustainer') return; const k = keyOf(p); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); });
  const label = (ps) => `${ctx.pieceLabel(ps[0])}${ps.length > 1 ? ` × ${ps.length}` : ''}`;

  let gi = 0;
  for (const ps of groups.values()) {
    const p = ps[0], L = String.fromCharCode(65 + gi++), sec = { title: _t`${L}. 组装 ${label(ps)}`, steps: [] };
    pagesSteps.push(sec);
    const solo = (show, hl, move, extra, detail = false) => [{ obj: obj(p, extra), show: S(show), hl: S(hl), move, exScale: 1.2, detail }];   // small parts pulled well out, so they can be seen
    // this piece's own bill of materials: quantities follow the same rules as the BoM tab
    const rows = ctx.rowsOf(p);
    const pick = (re) => rows.filter((r) => re.test(r.p.name)).map((r) => [r.p, r.qty]);
    const pickG = (...g) => rows.filter((r) => g.includes(r.group)).map((r) => [r.p, r.qty]);
    if (p.type === 'drawer') {
      const dp = ctx.drawerParts(p);
      if (p.facade) {
        const lockParts = pick(/^Key \(|^Key Cap|^Hidden Key/i);
        if (lockParts.length) step(sec, { title: _t('旋钮'), parts: chips(lockParts), shot: solo(['facade', 'knob'], ['knob'], { knob: [0, 0, -60] }), dir: [0.5, 0.5, -1.3],
          text: _t('把旋钮从门板背面插进圆孔（方向和图上一致），再把钥匙帽套上旋钮，用锤子或木槌敲紧。') });
        const sp = pick(/^Springs/i);
        if (sp.length) step(sec, { title: _t('弹簧'), parts: chips(sp), text: _t('翻到门板背面，把两片弹簧压进旋钮两边，平的一面朝上（文件里就是两片）。') });
      }
      step(sec, { title: _t('抽屉盒'), parts: chips([...pickG('抽屉盒'), ...pick(/ Rails$|Runner Slides/i)]), shot: solo(['box'], ['box'], {}),
        text: _t('先把抽屉盒两侧的手动支撑掰掉。装上齿条（可选：让抽屉更稳；2F/4F 一个外壳里放多个盒子时要装），再把滑块推进两侧的槽里。') });
      if (p.facade) step(sec, { title: _t('门板'), parts: chips([...pickG('门板'), ...pick(/^Label$|^Facade Cap/i)]), hw: [{ name: _t('M4×14 螺丝'), n: p.floors === 1 ? 4 : 6 }],
        shot: solo(['box', 'facade', 'knob'], ['facade', 'knob'], { facade: [0, 0, 110], knob: [0, 0, 110] }),
        text: _t('旋钮转到“开”的位置（让齿轮对上），把门板装到抽屉盒前面，用 M4×14 螺丝拧紧。然后插入标签，按上门板盖。') });
      step(sec, { title: _t('推进外壳'), parts: chips([...pickG('外壳模块'), ...pick(/Runner Guides/i)]),
        shot: solo(['module', 'box', 'facade', 'knob'], ['box', 'facade', 'knob'], { box: [0, 0, 200], facade: [0, 0, 200], knob: [0, 0, 200] }),
        text: _t('两侧套上导轨，把整个抽屉沿导轨推进外壳模块，推到底。') });
      const stp = pick(/^Runner Stopper/i), lat = pick(/^Latch$/i);
      if (stp.length) step(sec, { title: _t('止动块'), parts: chips(stp), shot: solo(['module', 'box', 'facade', 'knob', 'stopper'], ['stopper'], { stopper: 'ex' }, {}, true), dir: [1.2, 0.5, 1.0],
        text: _t('抽屉完全推到底之后，再从两侧把止动块压进外壳侧面的长孔里，左右各一个。它挡住抽屉，拉的时候不会整个掉出来。') });
      if (lat.length) step(sec, { title: _t('卡扣'), parts: chips(lat),
        text: _t('把模块翻过来，底朝上，把 S 形卡扣压进底面靠后的卡槽里。往上叠的时候，就是它扣住下面那一层。') });
      const inside = pickG('底板', '分隔板'), plated = pickG('底板').length > 0;
      if (inside.length) step(sec, { title: plated ? _t('底板和隔板') : _t('隔板'), parts: chips(inside),
        shot: solo(['box', 'facade', 'knob', 'baseplate', 'divider'], ['baseplate', 'divider'], { baseplate: [0, 70, 0], divider: [0, 140, 0] }, { open: true }),
        text: plated ? _t('拉开抽屉，放入底板，再按格子插上隔板。') : _t('拉开抽屉，按格子把隔板插进盒底的孔里。') });
    } else {
      const c = ctx.caseParts(p), k = c.k, hinged = (p.lid ?? 'hinge') === 'hinge';
      if (p.facade && p.lock !== false) {
        step(sec, { title: _t('搭扣锁'), parts: chips(pick(/^LOCK|PINS/i)),
          text: _t('先用小销把“锁内件”装到“锁座”上，再用大销把“锁外扣”装到锁内件上。注意零件上 “UP” 字样的方向。') });
        step(sec, { title: _t('锁装到门板'), hw: [{ name: _t('M4×14 螺丝'), n: 4 * k }], shot: solo(['casefacade', 'latch'], ['latch'], { latch: [0, 0, 70] }), dir: [0.5, 0.6, 1.3],
          text: _t('把锁装到门板上，“UP” 朝上，用 M4×14 螺丝固定。') });
      }
      if (hinged) {
        step(sec, { title: _t('铰链'), parts: chips(pick(/Hinge/i)), hw: [{ name: _t('M4×14 螺丝'), n: 8 }, { name: _t('M4×10 螺丝'), n: 8 }],
          shot: solo(['module', 'lid', 'hingeTop', 'hingeBot'], ['hingeTop', 'hingeBot'], { hingeTop: [0, 0, 60], hingeBot: [0, 0, 60] }, { open: true }), dir: [0.9, 1.1, 1.0],
          text: _t('上铰链用 M4×14 螺丝固定在盖子内侧，下铰链用 M4×10 螺丝固定在箱体后墙内侧（后墙顶上的缺口里）。') });
        step(sec, { title: _t('装盖子'), parts: chips(pickG('顶盖')),
          shot: solo(['module', 'lid', 'hingeTop', 'hingeBot'], ['lid', 'hingeTop'], { lid: [0, 80, 0], hingeTop: [0, 80, 0] }, { open: true }), dir: [0.9, 1.1, 1.0],
          text: _t('把盖子盖上去，让上下铰链的圆筒对齐成一排。') });
        const rods = pick(/Rods/i);
        step(sec, { title: _t('铰链销'), parts: chips(rods), shot: solo(['module', 'lid', 'hingeTop', 'hingeBot', 'rod'], ['rod'], { rod: 'ex' }, { open: true }, true), dir: [1.1, 0.9, -0.4],
          text: _t('从左右两边把两根铰链销穿进对齐的铰链圆筒，推到底。盖子这时就能开合了。') });
      }
      if (p.facade) step(sec, { title: _t('门板'), parts: chips([...pickG('门板'), ...pick(/^Label for Sustainers/i)]), hw: [{ name: _t('M4×20 螺丝'), n: 7 }],
        shot: solo(['module', 'lid', 'hingeTop', 'hingeBot', 'rod', 'casefacade', 'latch'], ['casefacade', 'latch'], { casefacade: [0, 0, 90], latch: [0, 0, 90] }, { open: true }),
        text: _t('把装好锁的门板用 M4×20 螺丝固定到箱体正面，再插入标签。') });
      if (hinged && (p.chandle ?? 'top') !== 'none') step(sec, { title: _t('把手'), parts: chips([...pickG('顶盖').filter(([x]) => /Grid Roof/i.test(x.name)), ...pick(/Top Handle|Roof Handle/i)]), hw: p.chandle === 'heavy' ? [{ name: _t('M6×50 螺丝'), n: 2 }] : [],
        shot: solo(['module', 'lid', 'rod', 'casefacade', 'latch', 'groof', 'chandle'], ['groof', 'chandle'], { groof: [0, 50, 0], chandle: [0, 110, 0] }), text: p.groof !== false && p.chandle !== 'heavy' ? _t('把 Grid 顶盖叠到盖子上，再把把手装在顶盖上。') : _t('把把手装到盖子上。') });
      const sd = p.sdiv || {};
      if (sd.w || sd.d || p.baseplate) step(sec, { title: _t('隔板'), parts: chips(pickG('分隔板', '底板')), shot: solo(['module', 'lid', 'hingeTop', 'hingeBot', 'rod', 'casefacade', 'latch', 'divider'], ['divider'], { divider: [0, 110, 0] }, { open: true }),
        text: _t('先去掉箱体里的手动支撑，再按需要插入隔板（和底板）。') });
    }
  }

  // stacking, column by column
  const cols = [];
  pieces.forEach((p) => { let c = cols.find((cc) => Math.abs(cc[0].pos[0] - p.pos[0]) < 30 && Math.abs(cc[0].pos[2] - p.pos[2]) < 30); if (!c) cols.push(c = []); c.push(p); });
  cols.forEach((c) => c.sort((a, b) => a.pos[1] - b.pos[1]));
  const stack = { title: _t`${String.fromCharCode(65 + gi)}. 叠起来`, steps: [] };
  pagesSteps.push(stack);
  cols.forEach((c, ci) => c.forEach((p, i) => {
    const items = c.slice(0, i + 1).map((q, j) => ({ obj: placed(q), hl: j === i ? 'all' : null, move: j === i && i ? Object.fromEntries(['module', 'box', 'facade', 'knob', 'baseplate', 'divider', 'stopper', 'lid', 'hingeTop', 'hingeBot', 'rod', 'casefacade', 'latch', 'chandle', 'droof', 'handle'].map((t) => [t, [0, 140, 0]])) : null }));
    step(stack, { title: `${cols.length > 1 ? _t`第 ${ci + 1} 列 · ` : ''}${ctx.pieceLabel(p)}`, shot: items,
      text: i === 0 ? _t('把最下面的模块放好。') : p.type === 'roof' ? _t('把顶盖盖到最上面，压到底。') : p.type === 'drawer' ? _t('对准下面模块顶上的 “align to connect” 标记把这个抽屉放上去，往下压，它底部的 S 形卡扣会扣住下面的模块。') : _t('对准下面模块顶上的 “align to connect” 标记把这个固定格放上去，往下压到底，和下面的模块对齐卡稳。') });
  }));
  // roofs of drawer columns (+ top handle)
  cols.forEach((c) => {
    const top = c[c.length - 1];
    if (top.type === 'drawer' && top.roof && top.roof !== 'none') {
      const rf = ctx.drawerRoof(top);
      step(stack, { title: _t('顶盖和把手'), parts: chips([[rf, 1], ...(top.handle ? [[ctx.uni(/^Top Handle/i), 1]] : [])]),
        shot: c.map((q) => ({ obj: placed(q), hl: q === top ? S(['droof', 'handle']) : null, move: q === top ? { droof: [0, 60, 0], handle: [0, 130, 0] } : null })),
        text: _t('把顶盖盖到这一列最上面的抽屉上，再把顶部把手卡到顶盖上。') });
    }
  });

  /* ---- lay out pages ---- */
  const pages = [];
  // cover
  {
    const pg = newPage(_t('装配说明'), '');
    const { x } = pg;
    x.fillStyle = '#2b2d31'; x.font = `700 120px ${FONT}`; x.textAlign = 'center'; x.fillText('VAULT', PW / 2, 300);
    x.font = `400 40px ${FONT}`; x.fillText(title, PW / 2, 380);
    const hero = shot(pieces.map((p) => ({ obj: placed(p), keepColor: true })), PW - 160, 900, [0.9, 0.7, 1.4]);
    if (hero) x.drawImage(hero.img, 80, 430);
    x.font = `400 26px ${FONT}`; x.fillStyle = '#555';
    x.fillText(_t`${pieces.length} 个模块 · ${ctx.bom.reduce((s, r) => s + r.qty, 0)} 个打印件 · 约 ${ctx.kg.toFixed(2)} kg 耗材`, PW / 2, 1420);
    x.fillText(_t('橙色 = 这一步要装的零件 · 蓝色箭头 = 装到哪里'), PW / 2, 1470);
    x.font = `400 20px ${FONT}`; x.fillStyle = '#999'; x.fillText(_t('按你的方案自动生成 · 非 USSA 官方文档'), PW / 2, 1680);
    pages.push(pg);
  }
  // parts inventory
  {
    const rows = ctx.bom;
    const per = 20; // 4 × 5 per page
    const pagesN = Math.ceil(rows.length / per);
    for (let pi = 0; pi < pagesN; pi++) {
      const pg = newPage(_t('零件清单'), ''); const { x } = pg;
      rows.slice(pi * per, pi * per + per).forEach((r, i) => {
        const cx = 60 + (i % 4) * 285, cy = 160 + Math.floor(i / 4) * 300;
        x.strokeStyle = '#d0d3d8'; x.lineWidth = 2; x.strokeRect(cx, cy, 265, 280);
        const g = ctx.getGeo(r.id); const im = g && thumb(g, r.id);
        if (im) x.drawImage(im, cx + 32, cy + 10, 200, 200);
        x.fillStyle = r.hex || '#9aa4b5'; x.fillRect(cx + 12, cy + 12, 22, 22); x.strokeStyle = '#888'; x.strokeRect(cx + 12, cy + 12, 22, 22);
        x.fillStyle = '#1d1f23'; x.font = `700 30px ${FONT}`; x.textAlign = 'center'; x.fillText(`${r.qty}×`, cx + 132, cy + 228);
        x.font = `400 17px ${FONT}`; x.fillStyle = '#444';
        const nm = r.name.length > 26 ? r.name.slice(0, 25) + '…' : r.name; x.fillText(nm, cx + 132, cy + 258);
      });
      if (pi === pagesN - 1 && ctx.hardware.length) {
        const used = rows.length - pi * per, y0 = 160 + Math.ceil(used / 4) * 300 + 30;
        x.textAlign = 'left'; x.fillStyle = '#1d1f23'; x.font = `600 28px ${FONT}`; x.fillText(_t('另外要买的螺丝'), 60, y0);
        x.font = `400 24px ${FONT}`;
        ctx.hardware.forEach((h, i) => x.fillText(`${h.name}  ×${h.n}`, 60 + (i % 3) * 380, y0 + 50 + Math.floor(i / 3) * 40));
      }
      pages.push(pg);
    }
  }
  // steps, two per page
  const all = [];
  pagesSteps.forEach((sec) => sec.steps.forEach((s, i) => all.push({ ...s, sec: sec.title, first: i === 0 })));
  for (let i = 0; i < all.length; i += 2) {
    progress(_t`正在画第 ${Math.min(i + 2, all.length)} / ${all.length} 步…`);
    await new Promise((r) => setTimeout(r, 0));
    const a = all[i], b = all[i + 1] && all[i + 1].sec === a.sec ? all[i + 1] : null;
    const pg = newPage(a.sec, '');
    const H = (PH - 140 - 40) / 2;
    drawStep(pg, 140, H - 10, a);
    if (b) {
      pg.x.strokeStyle = '#b5b9bf'; pg.x.setLineDash([60, 18]); pg.x.lineWidth = 2; pg.x.beginPath(); pg.x.moveTo(0, 140 + H); pg.x.lineTo(PW, 140 + H); pg.x.stroke(); pg.x.setLineDash([]);
      drawStep(pg, 140 + H, H - 10, b);
    } else if (all[i + 1]) i -= 1;   // next section starts on a new page
    pages.push(pg);
  }
  // page numbers
  pages.forEach((pg, i) => { const { x } = pg; x.fillStyle = '#a9adb3'; x.font = `400 18px ${FONT}`; x.textAlign = 'right'; x.textBaseline = 'middle'; x.fillText(`${i + 1} / ${pages.length}`, PW - 18, 88); x.fillStyle = '#888'; x.textAlign = 'center'; x.fillText(String(i + 1), PW / 2, PH - 40); });
  progress(_t('正在生成 PDF…'));
  await new Promise((r) => setTimeout(r, 0));
  return writePdf(pages.map((p) => toJpeg(p.cv)));
}
