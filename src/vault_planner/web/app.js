import { t as _t } from './i18n.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { DENSITY, MATERIALS, SWATCHES, ROLES, GROUP_ROLE, generateSchemes, textOn, lab, deltaE } from './filament.js';
import { fitStatus, openPlates } from './plate.js';
import { makeManual } from './manual.js';
import { LANG, setLang, translatePage } from './i18n.js';
import { showSetup } from './setup.js';
import { gridPlan, HOLE } from './dividers.js';
import { slotCentres, spread, shells } from './inside.js';
import { PRINTERS, PRINTER_GROUPS } from './printers.js';

/* ---------- catalog ---------- */
let parts = [];
const stats = {};            // id -> {bbox, volume_mm3, tris}
const statErr = {};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const FAM_LABEL = { S: 'S', M: 'M', L: 'L', L2: 'L²', XL: 'XL', XL2: 'XL²' };
const FAM_ORDER = ['S', 'M', 'L', 'L2', 'XL', 'XL2'];
const FAM_BASE = { S: 'S', M: 'M', L: 'L', L2: 'L', XL: 'XL', XL2: 'XL' };   // facades / rails
const FAM_WIDTH = { S: 165, M: 254, L: 330, L2: 330, XL: 419, XL2: 419 };    // measured from the facades
const FLOORS = [1, 2, 4];
const PITCH = 50.8;                 // one floor; modules interlock with ~6 mm nubs on top
const GAP = 4;                      // clearance between side-by-side modules
const GROUP_ORDER = ['外壳模块', '抽屉盒', '底板', '顶盖', '门板', '分隔板', '铰链/锁', '导轨/滑块', '锁/把手/小件', '改装件', '额外零件'];

const find = (o) => parts.filter((p) => Object.entries(o).every(([k, v]) => (typeof v === 'function' ? v(p[k]) : p[k] === v)));
const uni = (re) => parts.find((p) => p.source === 'universal' && re.test(p.name)) || null;
const suni = (re, group) => parts.find((p) => p.source === 'suni' && (!group || p.group === group) && re.test(p.name)) || null;
const mod = (re, group) => parts.find((p) => p.source === 'mod' && (!group || p.group === group) && re.test(p.name)) || null;
// hinges / locks per top-opening case: S and M show one, L and XL two (Instructions Manual, "Stacking Options")
const caseCount = (fb) => (fb === 'L' || fb === 'XL' ? 2 : 1);

/* ---------- state ---------- */
const DEFAULT_UNI_QTY = {
  'Springs': 1, 'Latch': 1, 'Label': 1, 'Facade Cap': 1, 'Runner Stopper': 2,   // Runner Stopper.stl is one stopper; each side of the module takes one
  'Runner Guides': 1, 'Runner Slides': 1, 'Geared Rail': 1, 'Key Cap': 1, 'Key': 1, 'Top Handle': 1,
};
let exploded = false;   // exploded view toggle
const settings = { density: 1.27, fill: 0.30, price: 120, printer: 'A1', bed: [256, 256, 256], slinger: false, colors: null, wasd: true, uqV: 2, uniQty: { ...DEFAULT_UNI_QTY } };
const printerName = () => (PRINTERS[settings.printer] ? PRINTERS[settings.printer].full : _t('自定义打印机'));
const isSlinger = () => (PRINTERS[settings.printer] ? PRINTERS[settings.printer].slinger : !!settings.slinger);

/* ---------- filaments & colours ---------- */
let filaments = [];   // [{id, name, hex, material, grams}]  (global, stored on the server)
const filById = (id) => filaments.find((f) => f.id === id) || null;
function levelOf(p) {                       // 0 = top row of the cabinet
  if (!p || !p.pos) return 0;
  const ys = [...new Set(pieces.filter((q) => q.type !== 'roof').map((q) => Math.round(q.pos[1])))].sort((a, b) => b - a);
  return Math.max(0, ys.indexOf(Math.round(p.pos[1])));
}
function filFor(role, p) {
  if (role === 'facade' && p && p.facadeColor) return filById(p.facadeColor);
  const c = settings.colors;
  if (!c) return null;
  if (role === 'facade' && c.cycle && c.cycle.length && p) return filById(c.cycle[levelOf(p) % c.cycle.length]);
  return filById(c.roles[role]);
}
const hexFor = (role, p, fallback) => { const f = filFor(role, p); return f ? new THREE.Color(f.hex).getHex() : fallback; };

let cabName = _t('我的柜子');
let pieces = [];        // [{uid, type:'drawer'|'sustainer'|'roof', family, n, floors, pos:[x,y,z], ...opts}]
let extras = [];        // [{id, qty}]
let selectedUid = null;
let uidSeq = 1;
let placing = null;     // {proto, from?}  proto = piece without uid/pos
const undoStack = [], redoStack = [];

const INNER = [
  ['guides', _t('Runner Guides 导轨'), '导轨/滑块'], ['slides', _t('Runner Slides 滑块'), '导轨/滑块'], ['rail', _t('Geared Rail 齿条'), '导轨/滑块'],
  ['stopper', _t('Runner Stopper 止动块（侧面的键）'), '锁/把手/小件'], ['springs', _t('Springs 弹簧'), '锁/把手/小件'], ['latch', _t('Latch 卡扣'), '锁/把手/小件'],
  ['facadeCap', _t('Facade Cap 门板盖'), '锁/把手/小件'],
];
const INNER_DEFAULT = Object.fromEntries(INNER.map(([k]) => [k, true]));
const innerOn = (u, k) => !u.inner || u.inner[k] !== false;
// Grid Dividers: sizes and positions come from dividers.js
const DIV_H = { '20': '20MM TALL', '34.5': '34.5MM TALL (full height of 1F drawers)', '82.5': '82.5MM TALL (full height of 2F drawers)' };
const hasDividers = (u) => !!(u.div && u.div.h && u.div.h !== 'none' && (+u.div.across > 0 || +u.div.along > 0));
const divider = (h, num) => parts.find((p) => p.id.includes(`Grid Dividers/${DIV_H[h]}/`) && parseInt(p.name, 10) === num) || null;
const protoDrawer = (family, n, floors) => ({ type: 'drawer', family, n, floors, baseplate: 'plain', roof: 'Grid', facade: true, lock: 'key', handle: true, label: true, inner: { ...INNER_DEFAULT }, div: { h: 'none', across: 0, along: 0 } });
const protoSustainer = (family, n, floors, variant = '') => ({ type: 'sustainer', family, n, floors, variant, facade: true, lid: 'hinge', lock: true, label: true, chandle: 'top', baseplate: false, sdiv: { w: 0, d: 0, seal: 0 } });
const protoRoof = (family, n) => ({ type: 'roof', family, n, floors: 0, roofMode: 'whole' });

const snapshot = () => JSON.stringify({ pieces, extras, colors: settings.colors, name: cabName });
function commit() {                        // call after every structural change
  undoStack.push(lastSnap);
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  lastSnap = snapshot();
  changed();
}
let lastSnap = snapshot();
function applySnap(text) {
  const s = JSON.parse(text);
  pieces = s.pieces; extras = s.extras; settings.colors = s.colors; cabName = s.name; selectedUid = null;
  $('#cabName').value = cabName; renderExtras(); renderRoles(); changed();
}
function undo() { if (!undoStack.length) return; redoStack.push(lastSnap); lastSnap = undoStack.pop(); applySnap(lastSnap); }
function redo() { if (!redoStack.length) return; undoStack.push(lastSnap); lastSnap = redoStack.pop(); applySnap(lastSnap); }

/* ---------- piece geometry ---------- */
const meshCache = {};   // id -> {geo, dims} | 'loading' | 'fail'
const pieceLabel = (p) => `${FAM_LABEL[p.family]}${p.n}${p.type === 'roof' ? _t(' 顶盖') : ` ${p.floors}F ${p.type === 'drawer' ? _t('抽屉') : _t('固定格')}`}`;

function moduleFor(p) {
  if (p.type === 'roof') {
    const rs = find({ source: 'sustainer', kind: 'roof', family: p.family, n: p.n });
    return rs.find((r) => /Whole/i.test(r.name)) || rs.find((r) => !/Connector/i.test(r.name)) || null;
  }
  const mods = find({ source: p.type, kind: 'module', family: p.family, n: p.n, floors: p.floors });
  if (p.type === 'sustainer') return mods.find((m) => m.variant.toLowerCase() === (p.variant || '').toLowerCase()) || mods.find((m) => m.variant === '') || mods[0] || null;
  return mods[0] || null;
}
function nominalDims(p) {
  const w = FAM_WIDTH[p.family], d = p.n * 42 + 20;
  return p.type === 'roof' ? [w, 20, d] : [w, p.floors * PITCH + 6, d];
}
function dimsOf(p) {
  if (p.type === 'roof') {
    const mod = find({ source: 'drawer', kind: 'module', family: p.family, n: p.n, floors: 1 })[0];
    const mc = mod && meshCache[mod.id];
    const base = mc && mc.dims ? mc.dims : nominalDims(p);
    return [base[0], 20, base[2]];
  }
  const m = moduleFor(p), mc = m && meshCache[m.id];
  return mc && mc.dims ? mc.dims : nominalDims(p);
}
const ROOF_DESC = { Grid: _t('Grid 顶盖（网格顶，可装顶部把手）'), Bowl: _t('Bowl 顶盖（顶上是个浅托盘）'), Table: _t('Table 顶盖（平整台面）'), 'Under Table Mount': _t('Under Table Mount（整列吊装在桌子下面）') };
const pitchOf = (p) => (p.type === 'roof' ? 20 : p.floors * PITCH);
const pieceAbove = (p) => pieces.find((q) => q !== p && Math.abs(q.pos[1] - (p.pos[1] + pitchOf(p))) < 8 && Math.abs(q.pos[0] - p.pos[0]) < dimsOf(p)[0] / 2 && Math.abs(q.pos[2] - p.pos[2]) < dimsOf(p)[2] / 2);
// A drawer's Top Handle goes on its Gridfinity top, the "Grid" roof: not straight on the drawer, and not on the other roofs
// or on a column roof (that one is the Sustainer lid). A Sustainer's lid takes its handle when nothing is stacked on it.
// On a Sustainer the Grid roof stacks on the closed lid and carries the handle; a column roof there is the lid itself.
const handleFits = (p) => {
  const a = pieceAbove(p);
  return p.type === 'sustainer' ? !a || a.type === 'roof' : !a && /^grid$/i.test(p.roof || '');
};
const caseGridRoof = (p) => ((p.lid ?? 'hinge') === 'hinge' && p.groof !== false && p.chandle !== 'heavy' && handleFits(p)
  ? find({ source: 'drawer', kind: 'roof', family: FAM_BASE[p.family], n: p.n }).find((r) => /^grid$/i.test(r.variant || '')) || null : null);
/* after a removal: whatever lost its support drops down (pieces never go up) */
function settle() {
  const done = [];
  [...pieces].sort((a, b) => a.pos[1] - b.pos[1]).forEach((p) => {
    const a = boxOf(p);
    let floor = 0;
    done.forEach((q) => { const b = boxOf(q); if (a.x0 < b.x1 - 1 && a.x1 > b.x0 + 1 && a.z0 < b.z1 - 1 && a.z1 > b.z0 + 1 && b.y1 <= a.y0 + 8) floor = Math.max(floor, b.y1); });
    if (floor < p.pos[1] - 0.5) p.pos = [p.pos[0], floor, p.pos[2]];
    done.push(p);
  });
}
function boxOf(p, pos = p.pos) {      // collision box (uses pitch height so interlocking nubs don't count)
  const [w, , d] = dimsOf(p);
  return { x0: pos[0], x1: pos[0] + w, y0: pos[1], y1: pos[1] + pitchOf(p), z0: pos[2], z1: pos[2] + d };
}
const overlaps = (a, b) => a.x0 < b.x1 - 1 && a.x1 > b.x0 + 1 && a.y0 < b.y1 - 1 && a.y1 > b.y0 + 1 && a.z0 < b.z1 - 1 && a.z1 > b.z0 + 1;

/* ---------- BoM rules ---------- */
function buildBom() {
  const rows = new Map();
  const warns = [];
  let cur = null;                            // the cabinet piece being expanded (for its colours)
  const add = (p, qty, group, why) => {
    if (!p || qty <= 0) return;
    const fil = filFor(GROUP_ROLE[group] || 'small', cur);
    const key = p.id + '|' + (fil ? fil.id : '');
    const r = rows.get(key) || { p, qty: 0, group, why: new Set(), fil };
    r.qty += qty; r.why.add(why); rows.set(key, r);
  };
  const need = (p, label) => { if (!p) warns.push(_t`找不到：${label}`); return p; };
  const per = settings.uniQty;

  pieces.forEach((u, idx) => {
    cur = u;
    const F = u.family, n = u.n, fb = FAM_BASE[F], fl = u.floors, q = 1;
    const label = `#${idx + 1} ${pieceLabel(u)}`;
    if (u.type === 'drawer') {
      add(need(moduleFor(u), _t`${label} 的外壳模块`), q, '外壳模块', label);
      const boxes = find({ source: 'drawer', kind: 'box', family: F, n, floors: (v) => v === fl || v === null });
      if (!boxes.length && !['L2', 'XL2'].includes(F)) need(null, _t`${label} 的抽屉盒`);
      boxes.forEach((b) => add(b, q, '抽屉盒', label));
      const bps = find({ source: 'drawer', kind: 'baseplate', family: F, n });
      if (bps.length && u.baseplate !== 'none' && hasDividers(u)) warns.push(_t`${label}：分隔板要插在盒底的孔里，会和底板打架，已不计底板`);
      else if (bps.length && u.baseplate !== 'none') {
        let pick = baseplatesOf(u);
        if (!pick.length) { pick = baseplatesOf(u, 'plain'); warns.push(_t`${label} 没有所选底板，已改用普通底板`); }
        pick.forEach((bp) => add(bp, q, '底板', label));
      }
      if (u.handle && pieceAbove(u)?.type === 'roof') warns.push(_t`${label} 上面是列顶盖，装不了顶部把手：删掉列顶盖，改用抽屉自带的 Grid 顶盖`);
      if (u.roof !== 'none' && !pieceAbove(u)) {   // the roof only closes the top of a column
        const roofs = find({ source: 'drawer', kind: 'roof', family: F, n });
        const rf = roofs.find((r) => r.variant.toLowerCase() === u.roof.toLowerCase());
        if (rf) add(rf, q, '顶盖', label);
        else if (roofs.length) warns.push(_t`${label} 没有 “${u.roof}” 顶盖`);
        if (/heawy|heavy/i.test(u.roof)) { add(uni(/Roof Handle/i), q, '锁/把手/小件', label); add(uni(/Roof Insert/i), q, '锁/把手/小件', label); }
      }
      if (u.facade) add(need(find({ source: 'drawer', kind: 'facade', family: fb, floors: fl })[0], _t`${label} 的门板`), q, '门板', label);
      const pfx = fb === 'XL' ? `XL${n}` : `x${n}`;
      if (innerOn(u, 'guides')) add(need(uni(new RegExp(`^${pfx} Runner Guides`, 'i')), `${pfx} Runner Guides`), q * per['Runner Guides'], '导轨/滑块', label);
      if (innerOn(u, 'slides')) add(need(uni(new RegExp(`^${pfx} Runner Slides`, 'i')), `${pfx} Runner Slides`), q * per['Runner Slides'], '导轨/滑块', label);
      if (innerOn(u, 'rail')) add(need(uni(new RegExp(`^${fb} Rails`, 'i')), `${fb} Rails`), q * per['Geared Rail'], '导轨/滑块', label);
      if (innerOn(u, 'stopper')) add(uni(/^Runner Stopper/i), q * per['Runner Stopper'], '锁/把手/小件', label);
      if (innerOn(u, 'springs')) add(uni(/^Springs/i), q * per['Springs'], '锁/把手/小件', label);
      if (innerOn(u, 'latch')) add(uni(/^Latch/i), q * per['Latch'], '锁/把手/小件', label);
      if (innerOn(u, 'facadeCap')) add(uni(/^Facade Cap/i), q * per['Facade Cap'], '锁/把手/小件', label);
      if (hasDividers(u)) {
        const dv = u.div, g = ['L2', 'XL2'].includes(F) ? null : gridPlan(fb, n, dv.across, dv.along);
        if (!g) warns.push(_t`${label}：${FAM_LABEL[F]} 系列的分隔板规则不明，请在“额外零件”里手动加`);
        else {
          const part = (len) => need(divider(dv.h, len), _t`${dv.h}mm 高 ${len} 号分隔板`);
          if (g.a) add(part(g.crossLen), q * g.a, '分隔板', label);
          if (g.b) g.segments.forEach((r) => { if (r.len >= 5) add(part(r.len), q * g.b, '分隔板', label); });
          if (g.short.length) warns.push(_t`${label}：横向隔板之间只剩 ${g.short[0].len} 孔，最短的分隔板是 5 孔，那一段没有计入纵向隔板`);
          if (!g.fits) warns.push(_t`${label}：分隔板放不下这么多条，已按 横 ${g.a} 条、竖 ${g.b} 条计算`);
        }
      }
      if (u.label) add(uni(/^Label/i), q * per['Label'], '锁/把手/小件', label);
      if (u.handle && handleFits(u)) add(uni(/^Top Handle/i), q * per['Top Handle'], '锁/把手/小件', label);
      if (u.lock === 'key') { add(uni(/^Key \(/i), q * per['Key'], '锁/把手/小件', label); add(uni(/^Key Cap/i), q * per['Key Cap'], '锁/把手/小件', label); }
      if (u.lock === 'hidden') { add(uni(/^Hidden Key \(/i), q, '锁/把手/小件', label); add(uni(/^Hidden Key Part 2/i), q, '锁/把手/小件', label); add(uni(/^Key Cap/i), q * per['Key Cap'], '锁/把手/小件', label); }
      if (F === 'L2') [uni(new RegExp(`^x${n} Accessory 1st`, 'i')), uni(new RegExp(`^x${n} Accessory 2nd`, 'i'))].forEach((a) => add(a, q, '锁/把手/小件', label));
    } else if (u.type === 'sustainer') {
      const m = moduleFor(u);
      if (u.variant && m && m.variant.toLowerCase() !== u.variant.toLowerCase()) warns.push(_t`${label} 没有 “${u.variant}” 款，已改用 ${m.name}`);
      add(need(m, _t`${label} 的外壳模块`), q, '外壳模块', label);
      if (u.facade) add(need(find({ source: 'sustainer', kind: 'facade', family: fb, floors: fl })[0], _t`${label} 的门板`), q, '门板', label);
      const k = caseCount(fb), on = (x) => u[x] !== false && u[x] !== undefined ? true : u[x] === undefined; // old plans: everything on
      if ((u.lid ?? 'hinge') === 'hinge') {
        // the lid is the sustainer roof, hinged at the back (Sustainers Assembly 3–4)
        const roofs = find({ source: 'sustainer', kind: 'roof', family: fb, n });
        const split = roofs.some((r) => /Whole/i.test(r.name));
        const pick = split ? roofs.filter((r) => (u.roofMode === 'split' ? /Part|Connector/i.test(r.name) : /Whole/i.test(r.name))) : roofs;
        if (!pick.length) warns.push(_t`${label}：没有 ${fb}${n} 的顶盖（翻盖）`);
        pick.forEach((r) => add(r, q, '顶盖', label));
        const top = fb === 'S' ? /^S Hinge Top/i : fb === 'M' ? /^M Hinge Top/i : /^L-XL Hinge Top/i;
        const bot = (fb === 'S' || fb === 'M') ? (fl === 1 ? /^S-M 1F Hinge/i : /^S-M 2-4F Hinge/i) : (fl === 1 ? /^L-XL 1F Hinge/i : /^L 2-4F Hinge/i);
        add(need(suni(top, 'Hinges'), _t`${label} 的上铰链`), q, '铰链/锁', label);   // each hinge file holds the pair
        add(need(suni(bot, 'Hinges'), _t`${label} 的下铰链（${fb} ${fl}F）`), q, '铰链/锁', label);
        add(need(suni(fb === 'S' || fb === 'M' ? /^S-M Rods/i : /^L-XL Rods/i, 'Rods'), _t`${label} 的铰链销`), q, '铰链/锁', label);   // one file = the 2 pins of a case
      }
      if (u.facade && on('lock')) {
        add(suni(/^LOCK HOLDER/i, 'Locks'), q * k, '铰链/锁', label);
        add(suni(/^LOCK INNER PART/i, 'Locks'), q * k, '铰链/锁', label);
        add(suni(fl === 1 ? /^LOCK OUTER PART 1F/i : /^LOCK OUTER PART 2-4F/i, 'Locks'), q * k, '铰链/锁', label);
        add(suni(/PINS/i, 'Locks'), q * k, '铰链/锁', label);
      }
      if (on('label')) add(suni(/^Label for Sustainers/i), q, '锁/把手/小件', label);
      const ch = handleFits(u) ? u.chandle ?? 'top' : 'none';   // handle on the lid
      const groof = caseGridRoof(u);
      if (groof) add(groof, q, '顶盖', label);
      if (groof && ch === 'top') add(uni(/^Top Handle/i), q, '锁/把手/小件', label);
      if ((u.lid ?? 'hinge') === 'hinge' && ch === 'heavy') add(uni(/^Heawyweight Roof Handle/i), q, '锁/把手/小件', label);
      if (u.baseplate) {
        const bps = parts.filter((p) => p.source === 'suni' && p.group === 'Baseplates' && new RegExp(`^${fb}${n}\\b`).test(p.name));
        if (!bps.length) warns.push(_t`${label}：没有 ${fb}${n} 的 Gridfinity 底板`);
        bps.forEach((b) => add(b, q, '底板', label));
      }
      const sd = u.sdiv || {}, fs = fl === 1 ? '1F' : fl === 2 ? '2F' : '4F';
      if (sd.w || sd.d || sd.seal) {
        if (fb === 'S' || fb === 'M') {
          if (sd.w) add(need(suni(new RegExp(`^${fb}${fs} Divider`, 'i'), 'Dividers'), _t`${fb}${fs} 分隔板`), q * sd.w, '分隔板', label);
          if (sd.d) warns.push(_t`${label}：S / M 的分隔板只能横向放，纵向的没有对应零件`);
        } else if (fb === 'L') {
          if (sd.w) add(need(suni(new RegExp(`^L-${fs} Width Divider`, 'i')), _t`L-${fs} 横向分隔板`), q * sd.w, '分隔板', label);
          if (sd.d) add(need(suni(new RegExp(`^L${n}-${fs} Depth Divider`, 'i')), _t`L${n}-${fs} 纵向分隔板`), q * sd.d, '分隔板', label);
          if (sd.seal) add(need(suni(new RegExp(`^L-${fs} Seal Divider`, 'i')), _t`L-${fs} 密封分隔板`), q * sd.seal * 2, '分隔板', label);
        } else if (fb === 'XL') {
          if (sd.w) add(need(suni(/^XL Width Divider/i), _t('XL 横向分隔板')), q * sd.w, '分隔板', label);
          if (sd.d) add(need(suni(new RegExp(`^XL${n} Depth Divider`, 'i')), _t`XL${n} 纵向分隔板`), q * sd.d, '分隔板', label);
          if (sd.seal) { add(suni(/^XL Seal Divider \(Center\)/i), q * sd.seal, '分隔板', label); add(suni(/^XL Seal Divider \(Sides\)/i), q * sd.seal * 2, '分隔板', label); }
        }
      }
    } else {
      // a column roof sitting on a hinged sustainer is that case's own lid, already counted with it
      const below = pieces.find((b) => b.type === 'sustainer' && (b.lid ?? 'hinge') === 'hinge' && Math.abs(b.pos[1] + pitchOf(b) - u.pos[1]) < 8 && Math.abs(b.pos[0] - u.pos[0]) < 20 && Math.abs(b.pos[2] - u.pos[2]) < 20);
      if (below) { cur = null; return; }
      const roofs = find({ source: 'sustainer', kind: 'roof', family: F, n });
      if (!roofs.length) warns.push(_t`${label}：没有顶盖零件`);
      const hasSplit = roofs.some((r) => /Part|Whole|Connector/i.test(r.name));
      const pick = hasSplit ? roofs.filter((r) => (u.roofMode === 'split' ? /Part|Connector/i.test(r.name) : /Whole/i.test(r.name))) : roofs;
      pick.forEach((r) => add(r, q, '顶盖', label));
    }
  });
  cur = null;
  extras.forEach((e) => { const p = parts.find((x) => x.id === e.id); if (p) add(p, e.qty, '额外零件', _t('手动添加')); });

  const list = [...rows.values()].map((r) => ({ ...r, why: [...r.why] }));
  list.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.p.id.localeCompare(b.p.id, 'zh') || (a.fil ? a.fil.name : '').localeCompare(b.fil ? b.fil.name : '', 'zh'));
  return { list, warns: [...new Set(warns)] };
}

/* ---------- stats polling ---------- */
let polling = null;
async function ensureStats(ids) {
  const missing = ids.filter((i) => !stats[i] && !statErr[i]);
  if (!missing.length) return;
  const qs = missing.slice(0, 80).map((i) => 'id=' + encodeURIComponent(i)).join('&');
  const r = await (await fetch('/api/stats?' + qs)).json();
  Object.assign(stats, r.stats);
  Object.assign(statErr, r.errors);
  renderBom();
  const left = missing.filter((i) => !stats[i] && !statErr[i]);
  clearTimeout(polling);
  if (left.length) polling = setTimeout(() => ensureStats(ids), 2000);
}
const densityOf = (fil) => (fil && DENSITY[fil.material]) || settings.density;
const massG = (id, qty, fil) => { const s = stats[id]; return s ? (s.volume_mm3 / 1000) * densityOf(fil) * settings.fill * qty : null; };
const bboxDims = (id) => { const s = stats[id]; if (!s) return null; const b = s.bbox; return [b[3] - b[0], b[4] - b[1], b[5] - b[2]]; };
// size in print orientation; the preview mesh is turned so the footprint is axis-aligned (bbox of a 45° file is too big)
const printDims = (id) => { const mc = meshCache[id]; return mc && mc.dims ? mc.dims : bboxDims(id); };

/* ---------- BoM rendering ---------- */
let bom = { list: [], warns: [] };
const fmtMB = (b) => (b / 1048576).toFixed(1);
function renderBom() {
  bom = buildBom();
  const ids = bom.list.map((r) => r.p.id);
  const have = ids.filter((i) => stats[i]).length;
  const pend = ids.filter((i) => !stats[i] && !statErr[i]).length;
  $('#status').textContent = !ids.length ? _t('还没有零件：从左边零件库选一个放进 3D。')
    : pend ? _t`正在分析 STL（${have}/${ids.length}，大文件首次需要几十秒）…`
    : _t`${ids.length} 种零件，共 ${bom.list.reduce((a, r) => a + r.qty, 0)} 件`;
  const warnEl = $('#warnings');
  warnEl.innerHTML = '';
  const w = [...bom.warns];
  const seen = new Set();
  bom.list.forEach((r) => {
    if (seen.has(r.p.id)) return; seen.add(r.p.id);
    const d = printDims(r.p.id), st = fitStatus(d, settings.bed);
    if (st && !st.ok && !meshCache[r.p.id]) loadMesh(r.p.id);           // bbox may be pessimistic: check the turned mesh
    if (st && !st.ok) w.push(_t`${r.p.name}：${st.why}，${printerName()} 打不了`);
    else if (st && st.angle) w.push(_t`${r.p.name}：要斜放 ${st.angle}° 才放得下`);
  });
  Object.entries(statErr).forEach(([i, e]) => { if (ids.includes(i)) w.push(_t`无法分析 ${i}：${e}`); });
  w.forEach((t) => { const d = document.createElement('div'); d.className = 'warn'; d.textContent = t; warnEl.append(d); });

  let html = _t('<tr><th>零件</th><th>颜色</th><th class="n">数量</th><th class="n">尺寸 mm</th><th class="n">估重 g</th><th></th></tr>');
  let grp = null, totG = 0, totN = 0, unk = 0;
  const use = new Map();
  bom.list.forEach((r, i) => {
    if (r.group !== grp) { grp = r.group; html += `<tr class="grp"><td colspan="6">${_t(grp)}</td></tr>`; }
    const d = printDims(r.p.id), m = massG(r.p.id, r.qty, r.fil), st = fitStatus(d, settings.bed);
    if (m === null) unk++; else { totG += m; const k = r.fil ? r.fil.id : ''; use.set(k, (use.get(k) || 0) + m); }
    totN += r.qty;
    html += _t`<tr class="row" data-i="${i}" title="点击在打印平台上查看"><td>${esc(r.p.name)}<div class="path">${esc(r.p.id)} · ${fmtMB(r.p.bytes)} MB</div></td>
      <td>${r.fil ? `<span class="chip" style="background:${r.fil.hex};color:${textOn(r.fil.hex)}">${esc(r.fil.name)}</span>` : '<span class="hint">—</span>'}</td>
      <td class="n">${r.qty}</td><td class="n${st && !st.ok ? ' bad' : ''}">${d ? d.map((v) => v.toFixed(0)).join('×') : '…'}</td>
      <td class="n">${m === null ? '…' : m.toFixed(0)}</td>
      <td><a class="dl" href="/api/stl?id=${encodeURIComponent(r.p.id)}&dl=1" download title="下载原始 STL">⬇</a></td></tr>`;
  });
  $('#bomTable').innerHTML = html;
  $('#bomTable').querySelectorAll('tr.row').forEach((tr) => {
    tr.onclick = (e) => { if (!e.target.closest('a')) showPlates(bom.list[+tr.dataset.i].p.id); };
  });
  $('#totals').textContent = _t`合计 ${totN} 件 · 约 ${(totG / 1000).toFixed(2)} kg · 耗材 ≈ ${(totG / 1000 * settings.price).toFixed(0)}${unk ? _t`（还有 ${unk} 种未算出）` : ''}`;
  $('#filUse').innerHTML = [...use.entries()].filter(([k]) => k).map(([k, g]) => {
    const f = filById(k), have = f.grams === '' || f.grams == null ? null : +f.grams;
    const short = have !== null && g > have;
    return `<div class="item"><span class="sw" style="background:${f.hex}"></span><span class="t">${esc(f.name)} <small class="hint">${esc(f.material || '')}</small></span>
      <span class="${short ? 'bad' : ''}">${g.toFixed(0)} g${have !== null ? _t` / 有 ${have} g${short ? _t`（差 ${(g - have).toFixed(0)} g）` : ''}` : ''}</span></div>`;
  }).join('') + (use.get('') ? _t`<div class="item"><span class="sw"></span><span class="t hint">未指定颜色</span><span>${use.get('').toFixed(0)} g</span></div>` : '');
  return ids;
}

/* ---------- 3D scene ---------- */
const view = $('#view');
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  view.append(renderer.domElement);
} catch (e) {
  view.innerHTML = _t('<p class="hint" style="padding:24px">这个浏览器没有开启 WebGL，无法显示 3D。请用 Chrome / Edge / Firefox 打开本页。</p>');
}
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2b3140);
const camera = new THREE.PerspectiveCamera(35, 1, 5, 30000);
camera.position.set(700, 500, 1300);
const controls = renderer ? new OrbitControls(camera, renderer.domElement) : { target: new THREE.Vector3(), update() {}, enabled: true };
controls.enableDamping = true;
controls.target.set(150, 150, 100);
const hemi = new THREE.HemisphereLight(0xffffff, 0x5a6478, 1.0); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 1.9); sun.position.set(600, 1400, 1000); scene.add(sun); scene.add(sun.target);
const fill = new THREE.DirectionalLight(0xaac4ff, 0.6); fill.position.set(-800, 300, -600); scene.add(fill);
const grid = new THREE.GridHelper(6000, 120, 0x6d7790, 0x414a5e); scene.add(grid);

/* ---------- studio look (like the product renders): soft light room, matte plastic, soft ground shadow ---------- */
let studio = localStorage.getItem('vault-studio') !== '0';
let studioEnv = null;
function makeStudioEnv() {
  // a small procedural "photo studio": light grey room with big soft boxes, baked into a PMREM env map
  const env = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial({ color: 0x5c5f64, side: THREE.BackSide }));
  env.add(room);
  const panel = (w, h, x, y, z, ry, rx, k) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.rotation.set(rx, ry, 0); env.add(m);
  };
  panel(7, 7, 0, 4.9, 0, 0, Math.PI / 2, 1.3);          // big overhead soft box
  panel(4, 5, 4.9, 1, 1, -Math.PI / 2, 0, 1.1);         // key light, right
  panel(4, 5, -4.9, 1, 2, Math.PI / 2, 0, 0.45);        // fill, left
  panel(6, 3, 0, 1, 4.9, Math.PI, 0, 0.6);              // front
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial({ color: 0x8d9093 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -4.9; env.add(floor);
  const pm = new THREE.PMREMGenerator(renderer);
  const t = pm.fromScene(env, 0.04).texture; pm.dispose();
  return t;
}
function makeBackdrop() {
  const c = document.createElement('canvas'); c.width = 4; c.height = 256;
  const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.65, '#f3f4f6'); gr.addColorStop(1, '#e6e8eb');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function makeBlob() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(0,0,0,0.55)'); gr.addColorStop(0.45, 'rgba(0,0,0,0.25)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const ground = new THREE.Mesh(new THREE.PlaneGeometry(20000, 20000), new THREE.ShadowMaterial({ opacity: 0.16 }));
ground.rotation.x = -Math.PI / 2; ground.position.y = -0.5; ground.receiveShadow = true; scene.add(ground);
const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: makeBlob(), transparent: true, depthWrite: false }));
blob.rotation.x = -Math.PI / 2; blob.position.y = -0.3; blob.renderOrder = -1; scene.add(blob);
let backdrop = null;
function applyLook() {
  if (!renderer) return;
  if (studio) {
    if (!studioEnv) studioEnv = makeStudioEnv();
    if (!backdrop) backdrop = makeBackdrop();
    scene.environment = studioEnv; scene.background = backdrop;
    renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 0.9;
    renderer.shadowMap.enabled = true;
    hemi.intensity = 0.25; fill.intensity = 0.0;
    sun.intensity = 1.0; sun.color.set(0xffffff); sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 1.5; sun.shadow.radius = 6;
    grid.visible = false; ground.visible = true; blob.visible = true;
  } else {
    scene.environment = null; scene.background = new THREE.Color(0x2b3140);
    renderer.toneMapping = THREE.NoToneMapping; renderer.shadowMap.enabled = false;
    hemi.intensity = 1.0; fill.intensity = 0.6; sun.intensity = 1.9; sun.castShadow = false;
    grid.visible = true; ground.visible = false; blob.visible = false;
  }
  scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
}
// fit the sun's shadow camera and the soft contact shadow to the cabinet
function fitStudio() {
  if (!studio || !pieces.length) { blob.visible = false; return; }
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y1 = 0;
  pieces.forEach((p) => { const b = boxOf(p), [, h] = dimsOf(p); x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); z0 = Math.min(z0, b.z0); z1 = Math.max(z1, b.z1); y1 = Math.max(y1, p.pos[1] + h); });
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, r = Math.hypot(x1 - x0, z1 - z0, y1) / 2 + 80;
  blob.visible = true; blob.position.set(cx, -0.3, cz); blob.scale.set((x1 - x0) * 1.7 + 120, (z1 - z0) * 1.7 + 120, 1);
  sun.target.position.set(cx, y1 / 2, cz);
  sun.position.set(cx + r * 0.9, y1 / 2 + r * 2.2, cz + r * 1.4);
  const sc = sun.shadow.camera; sc.left = -r * 1.4; sc.right = r * 1.4; sc.top = r * 1.4; sc.bottom = -r * 1.4; sc.near = 1; sc.far = r * 6; sc.updateProjectionMatrix();
}
function partMat(color, ghost, rough = 0.55) {
  // studio: matte PLA (rough, no metal); classic: the old slightly glossy look
  const m = new THREE.MeshStandardMaterial({ color, roughness: studio ? 0.62 : rough, metalness: studio ? 0 : 0.05, flatShading: true, transparent: ghost, opacity: ghost ? 0.5 : 1, depthWrite: !ghost });
  if (studio) m.envMapIntensity = 0.9;
  return m;
}
const pieceGroup = new THREE.Group(); scene.add(pieceGroup);
const nodeGroup = new THREE.Group(); scene.add(nodeGroup);
const ghostGroup = new THREE.Group(); scene.add(ghostGroup);
const dimGroup = new THREE.Group(); scene.add(dimGroup);
const dimLabels = [];
let showDims = true;
const raycaster = new THREE.Raycaster();
const COLORS = { drawer: 0x7fa6d9, sustainer: 0xc9b27c, roof: 0xe0e4ea };
const STUDIO_COLORS = { drawer: 0xb4b7bb, sustainer: 0xaaadb1, roof: 0xc3c6ca };   // product-render grey when no colour scheme is set

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  if (!w || !h || !renderer) return;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(view);
/* open/close animation: rebuild() re-registers setters, the eased value per piece survives rebuilds */
const animT = {}; let animList = [];
function animate(uid, target, set) { if (animT[uid] === undefined) animT[uid] = target; animList.push({ uid, target, set }); set(animT[uid]); }
function stepAnim() {
  const moved = {};
  animList.forEach((a) => { if (moved[a.uid] === undefined) { const t = animT[a.uid]; const d = a.target - t; animT[a.uid] = Math.abs(d) < 0.002 ? a.target : t + d * 0.18; moved[a.uid] = 1; } a.set(animT[a.uid]); });
}
/* WASD / QE camera movement (W/S forward-back on the ground, A/D sideways, Q/E down/up) */
const keysDown = new Set();
function stepKeys(dt) {
  if (!keysDown.size || !settings.wasd) return;
  const dist = camera.position.distanceTo(controls.target), sp = dist * 0.9 * dt;
  const fwd = new THREE.Vector3().subVectors(controls.target, camera.position); fwd.y = 0; fwd.normalize();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const m = new THREE.Vector3();
  if (keysDown.has('w')) m.add(fwd); if (keysDown.has('s')) m.sub(fwd);
  if (keysDown.has('d')) m.add(right); if (keysDown.has('a')) m.sub(right);
  if (keysDown.has('e')) m.y += 1; if (keysDown.has('q')) m.y -= 1;
  if (!m.lengthSq()) return;
  m.normalize().multiplyScalar(sp); camera.position.add(m); controls.target.add(m);
}
let lastT = performance.now();
(function loop() { if (!renderer) return; const now = performance.now(); stepKeys(Math.min(0.05, (now - lastT) / 1000)); lastT = now; stepAnim(); controls.update(); renderer.render(scene, camera); placeDimLabels(); requestAnimationFrame(loop); })();

const meshWait = {};
let meshVersion = '';
let rebuildQueued = false;
function scheduleRebuild() {
  if (rebuildQueued) return;
  rebuildQueued = true;
  requestAnimationFrame(() => { rebuildQueued = false; rebuild(); renderBom(); });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function loadMesh(id) {                    // resolves when the preview is in meshCache (or failed)
  if (meshWait[id]) return meshWait[id];
  meshCache[id] = 'loading';
  return (meshWait[id] = (async () => {
    for (let tries = 0; ; tries++) {
      try {
        const r = await fetch('/api/mesh?id=' + encodeURIComponent(id) + '&v=' + meshVersion);
        if (r.status === 202) { await sleep(1200 + Math.min(tries, 10) * 300); continue; }   // still being built on the server
        if (!r.ok) throw new Error(r.status);
        const meta = JSON.parse(r.headers.get('X-Meta') || '{}');
        const buf = await r.arrayBuffer();
        let g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, 0, meta.nv * 3), 3));
        g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, meta.nv * 12, meta.nf * 3), 1));
        g.computeBoundingSphere();
        meshCache[id] = { geo: g, dims: meta.dims, meta };
      } catch (e) { meshCache[id] = 'fail'; }
      break;
    }
    scheduleRebuild();
  })());
}
/* Drawer contents. The STLs are in print orientation, so each part is turned to fit the module:
   the module is closed at z=0 and open at z=D (front); the box lies flat (z up) and is stood up,
   the facade closes the front, the top handle sits on the roof. Positions are approximate. */
const rotCache = {};
function rotated(id, key, fn) {
  const k = id + '|' + key;
  if (rotCache[k]) return rotCache[k];
  const mc = meshCache[id];
  if (!mc || !mc.geo) return null;
  const a = mc.geo.attributes.position.array, b = new Float32Array(a.length);
  const mn = [Infinity, Infinity, Infinity];
  for (let i = 0; i < a.length; i += 3) {
    const [x, y, z] = fn(a[i], a[i + 1], a[i + 2]);
    b[i] = x; b[i + 1] = y; b[i + 2] = z;
    if (x < mn[0]) mn[0] = x; if (y < mn[1]) mn[1] = y; if (z < mn[2]) mn[2] = z;
  }
  for (let i = 0; i < b.length; i += 3) { b[i] -= mn[0]; b[i + 1] -= mn[1]; b[i + 2] -= mn[2]; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(b, 3));
  if (mc.geo.index) g.setIndex(mc.geo.index);
  g.computeBoundingSphere();
  return (rotCache[k] = g);
}
/* ---------- what goes inside: always the original models ---------- */
const readyGeo = (x) => { if (!x) return null; if (!meshCache[x.id]) loadMesh(x.id); return meshCache[x.id] && meshCache[x.id].geo ? meshCache[x.id].geo : null; };
const sizeOf = (geo) => { geo.computeBoundingBox(); const b = geo.boundingBox.max; return [b.x, b.y, b.z]; };
// turned to x width, y up, z depth. Rotations only (a mirror turns a mesh inside out).
const POSE = {
  cross: (x, y, z) => [x, z, -y],     // grid divider across the drawer: stored length x, flared foot at z = 0
  along: (x, y, z) => [y, z, x],      // grid divider front to back
  flat: (x, y, z) => [x, y, z],       // case width / seal / S-M divider: stored standing, length x
  deep: (x, y, z) => [z, x, y],       // case depth divider: stored with its height along x, length y
};
// previews are stored turned by meta.rot (about z) to fit the bed: undo that, so poses start from the file's own axes
const unturned = (id) => { const r = meshCache[id].meta?.rot || 0, c = Math.cos(r), n = Math.sin(r); return (x, y, z) => [c * x - n * y, n * x + c * y, z]; };
const posed = (x, pose) => {
  if (!readyGeo(x)) return null;
  const back = unturned(x.id);
  return rotated(x.id, 'pose-' + pose, (a, b, c) => POSE[pose](...back(a, b, c)));
};
const slotCache = {};
function slotsOf(x, pose, axis) {
  const key = x.id + '|' + pose;
  if (slotCache[key]) return slotCache[key];
  const geo = posed(x, pose); if (!geo) return [];
  return (slotCache[key] = slotCentres(geo.attributes.position.array, geo.index && geo.index.array, axis, sizeOf(geo)[axis]));
}
// the Gridfinity plate(s) of a Sustainer, laid flat and turned to fit the width W (XL6 / XL7 come in two parts)
function caseBaseplates(p, W) {
  const fb = FAM_BASE[p.family];
  return parts.filter((x) => x.source === 'suni' && x.group === 'Baseplates' && new RegExp(`^${fb}${p.n}\\b`).test(x.name)).map((x) => {
    const geo = readyGeo(x); if (!geo) return null;
    const [ex, ey, ez] = sizeOf(geo);
    const up = ey <= ex && ey <= ez ? 'y' : ez <= ex ? 'z' : 'x';
    const flat = { y: (a, b, c) => [a, b, c], z: (a, b, c) => [a, c, -b], x: (a, b, c) => [b, a, -c] }[up];
    let g = rotated(x.id, 'bpFlat', flat), s = sizeOf(g);
    if (s[0] > W) { g = rotated(x.id, 'bpFlatTurned', (a, b, c) => { const [i, j, k] = flat(a, b, c); return [k, j, -i]; }); s = sizeOf(g); }
    return { g, s };
  }).filter(Boolean);
}
// the two hinge rods, split out of their file: each lies along +x from its head (at x = 0), shaft centred on the axis
const rodCache = {};
function rodGeos(x) {
  if (rodCache[x.id]) return rodCache[x.id];
  const geo = posed(x, 'flat'); if (!geo) return [];
  return (rodCache[x.id] = shells(geo.attributes.position.array, geo.index && geo.index.array).slice(0, 2).map((v) => {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < v.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], v[i]); hi[k] = Math.max(hi[k], v[i]); }
    const end = (at) => { const a = [1e9, 1e9], b = [-1e9, -1e9]; for (let i = 0; i < v.length; i += 3) if (Math.abs(v[i] - at) < 1) for (let k = 0; k < 2; k++) { a[k] = Math.min(a[k], v[i + 1 + k]); b[k] = Math.max(b[k], v[i + 1 + k]); } return { size: (b[0] - a[0]) * (b[1] - a[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; };
    const left = end(lo[0]), right = end(hi[0]), flip = right.size > left.size, mid = (flip ? left : right).mid;
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i += 3) {       // flip = half turn about y
      out[i] = flip ? hi[0] - v[i] : v[i] - lo[0];
      out[i + 1] = v[i + 1] - mid[0];
      out[i + 2] = (v[i + 2] - mid[1]) * (flip ? -1 : 1);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(out, 3)); g.computeVertexNormals();
    return g;
  }));
}

/* drawer baseplates: which files each choice means (XL6/XL7 plain plates come in two parts) */
const BASE_OPTS = [
  ['plain', _t('普通底板'), (n) => !/Handle|Gridfinity/i.test(n)],
  ['h1', _t('1 把手底板'), (n) => /With 1 Handle/i.test(n)],
  ['h2', _t('2 把手底板'), (n) => /With 2 Handles/i.test(n)],
  ['gf', _t('Gridfinity 底板'), (n) => /Gridfinity.*No_Handles/i.test(n)],
  ['gf2', _t('Gridfinity 底板（2 把手）'), (n) => /Gridfinity.*2_Handles/i.test(n)],
  ['none', _t('不放底板'), () => false],
];
const baseplatesOf = (p, key = p.baseplate || 'plain') => {
  const o = BASE_OPTS.find((b) => b[0] === key); if (!o) return [];
  return find({ source: 'drawer', kind: 'baseplate', family: p.family, n: p.n }).filter((b) => o[2](b.name));
};
function drawerParts(p) {
  const F = p.family, n = p.n, fl = p.floors, fb = FAM_BASE[F];
  const box = find({ source: 'drawer', kind: 'box', family: F, n, floors: fl }).find((b) => !/Back|Part 2/i.test(b.name));
  const facade = p.facade ? find({ source: 'drawer', kind: 'facade', family: fb, floors: fl })[0] : null;
  const handle = p.handle ? uni(/^Top Handle/i) : null;
  const knob = p.lock === 'key' ? uni(/^Key \(/i) : p.lock === 'hidden' ? uni(/^Hidden Key \(/i) : null;
  return { box, facade, handle, knob };
}
/* centre of the round lock hole of a facade, in the facade mesh's x/y (front view), found by rasterising the mesh
   at 1 mm and looking for an enclosed, roughly round empty area; cached per facade */
const holeCache = {};
function facadeHole(id) {
  if (id in holeCache) return holeCache[id];
  const mc = meshCache[id]; if (!mc || !mc.geo) return null;
  const pos = mc.geo.attributes.position.array, idx = mc.geo.index ? mc.geo.index.array : null;
  const [X, Y] = mc.dims, W = Math.ceil(X) + 3, H = Math.ceil(Y) + 3;
  const g = new Uint8Array(W * H);
  const set = (x, y) => { const i = Math.floor(x) + 1, j = Math.floor(y) + 1; if (i >= 0 && j >= 0 && i < W && j < H) g[j * W + i] = 1; };
  const nT = idx ? idx.length / 3 : pos.length / 9;
  for (let t = 0; t < nT; t++) {
    const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const ax = pos[a * 3], ay = pos[a * 3 + 1], bx = pos[b * 3], by = pos[b * 3 + 1], cx = pos[c * 3], cy = pos[c * 3 + 1];
    const x0 = Math.min(ax, bx, cx), x1 = Math.max(ax, bx, cx), y0 = Math.min(ay, by, cy), y1 = Math.max(ay, by, cy);
    if (x1 - x0 < 1.2 && y1 - y0 < 1.2) { set(ax, ay); set(bx, by); set(cx, cy); continue; }
    const d = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(d) < 1e-6) { // edge-on triangle: mark its edges
      for (let k = 0; k <= 1; k += 0.05) { set(ax + (bx - ax) * k, ay + (by - ay) * k); set(bx + (cx - bx) * k, by + (cy - by) * k); set(ax + (cx - ax) * k, ay + (cy - ay) * k); }
      continue;
    }
    for (let y = Math.floor(y0); y <= y1; y++) for (let x = Math.floor(x0); x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / d, w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / d;
      if (w0 >= -0.05 && w1 >= -0.05 && 1 - w0 - w1 >= -0.05) set(px, py);
    }
    set(ax, ay); set(bx, by); set(cx, cy);
  }
  // label empty components; ones touching the border are outside the facade
  const lab = new Int32Array(W * H); let best = null, nl = 0;
  for (let s0 = 0; s0 < W * H; s0++) {
    if (g[s0] || lab[s0]) continue;
    nl++; const st = [s0]; lab[s0] = nl; let n = 0, sx = 0, sy = 0, mnx = W, mxx = 0, mny = H, mxy = 0, edge = false;
    while (st.length) {
      const i = st.pop(), x = i % W, y = (i - x) / W; n++; sx += x; sy += y;
      if (x < mnx) mnx = x; if (x > mxx) mxx = x; if (y < mny) mny = y; if (y > mxy) mxy = y;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < W * H && !g[j] && !lab[j] && Math.abs((j % W) - x) <= 1) { lab[j] = nl; st.push(j); }
    }
    const bw = mxx - mnx + 1, bh = mxy - mny + 1;
    if (edge || bw < 8 || bh < 8 || Math.max(bw, bh) / Math.min(bw, bh) > 1.4 || n < 0.6 * bw * bh) continue;
    if (!best || n > best.n) best = { n, x: sx / n - 1 + 0.5, y: sy / n - 1 + 0.5 };
  }
  return (holeCache[id] = best ? [best.x, best.y] : null);
}
let tagNow = null;   // role of the next part mk() creates (used by the assembly manual)
function addDrawerParts(g, p, mc, ghost, tint) {
  const [W, H, D] = dimsOf(p);
  const pitch = p.floors * PITCH;
  const { box, facade, handle, knob } = drawerParts(p);
  // box, facade and knob move together when the drawer is pulled out
  const slide = new THREE.Group(); g.add(slide);
  if (!ghost) animate(p.uid, p.open ? 1 : 0, (t) => { slide.position.z = t * D * 0.72; });
  const mk = (geo, color, x, y, z, parent = slide, toggle = true) => {
    const mesh = new THREE.Mesh(geo, partMat(tint ?? color, ghost, 0.5));
    mesh.position.set(x, y, z); mesh.userData.toggle = toggle; mesh.userData.part = tagNow; tagNow = null; parent.add(mesh); return mesh;
  };
  [box, facade, handle, knob].forEach((x) => { if (x && !meshCache[x.id]) loadMesh(x.id); });
  if (box && meshCache[box.id] && meshCache[box.id].geo) {
    const [ex, ey, ez] = meshCache[box.id].dims;
    const sc = (bw, bd) => Math.abs(bw - (W - 31)) + Math.abs(bd - (D - 2));
    const asB = sc(ey, ex) <= sc(ex, ey);                       // B: width=y depth=x, A: width=x depth=-y
    // XL boxes are already stored upright (their height is on Y): leave those as they are
    const upright = ey < ex && ey < ez;
    const geo = upright ? rotated(box.id, 'boxUp', (x, y, z) => [x, y, z])
      : rotated(box.id, asB ? 'boxB' : 'boxA', asB ? (x, y, z) => [y, z, x] : (x, y, z) => [x, z, -y]);
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    // centred on the facade, but clear of the lower module's rim (modules overlap their neighbour by ~6 mm)
    const bx = (W - bb.max.x) / 2, by = Math.max(7.5, (pitch - bb.max.y) / 2), bz = D - 2 - bb.max.z;
    (tagNow = 'box', mk)(geo, hexFor('box', p, 0x9db8d8), bx, by, bz);
    // inside the box: baseplate on the floor, then the grid dividers standing on it
    let floorY = by + 3;
    const bps = p.baseplate === 'none' || hasDividers(p) ? [] : baseplatesOf(p);
    bps.forEach((b) => { if (!meshCache[b.id]) loadMesh(b.id); });
    if (bps.length === 1 && meshCache[bps[0].id] && meshCache[bps[0].id].geo) {
      const pg = meshCache[bps[0].id].geo; pg.computeBoundingBox(); const pb = pg.boundingBox.max;
      // preview frame: thinnest axis up
      let g2 = pb.y <= pb.x && pb.y <= pb.z ? pg : rotated(bps[0].id, 'bpUp2', pb.z < pb.x ? (x, y, z) => [x, z, -y] : (x, y, z) => [y, -x, z]);   // rotations only: a mirror turns the mesh inside out
      g2.computeBoundingBox(); let qb = g2.boundingBox.max;
      // then turn it flat so its width matches the box: S plates are 126 wide x 218 deep and are stored the long way round
      if (Math.abs(qb.z - bb.max.x) + Math.abs(qb.x - bb.max.z) < Math.abs(qb.x - bb.max.x) + Math.abs(qb.z - bb.max.z) - 1) {
        const up = g2;
        g2 = rotated(bps[0].id, 'bpTurn', (x, y, z) => (up === pg ? [z, y, -x] : pb.z < pb.x ? [-y, z, -x] : [z, -x, -y]));
        g2.computeBoundingBox(); qb = g2.boundingBox.max;
      }
      (tagNow = 'baseplate', mk)(g2, hexFor('box', p, 0x9db8d8), bx + (bb.max.x - qb.x) / 2, floorY, bz + (bb.max.z - qb.z) / 2).userData.ex = [0, 45, 0];
      floorY += qb.y;
    }
    const grid = hasDividers(p) ? gridPlan(FAM_BASE[p.family], p.n, p.div.across, p.div.along) : null;
    if (grid) {
      const cx = bx + bb.max.x / 2, cz = bz + bb.max.z / 2;
      const color = hexFor('box', p, 0x9db8d8);
      const put = (len, pose, x, z) => {
        const geo = posed(divider(p.div.h, len), pose); if (!geo) return;
        const [w, , d] = sizeOf(geo);
        (tagNow = 'divider', mk)(geo, color, x - w / 2, floorY, z - d / 2).userData.ex = [0, 90, 0];
      };
      const at = (i, count) => (i - (count - 1) / 2) * HOLE;     // centre of hole i
      grid.crossRows.forEach((r) => put(grid.crossLen, 'cross', cx, cz + at(r, grid.D)));
      grid.segments.forEach((s) => { if (s.len >= 5) grid.alongCols.forEach((c) => put(s.len, 'along', cx + at(c, grid.W), cz + at(s.from + (s.len - 1) / 2, grid.D))); });
    }
  }
  if (facade && meshCache[facade.id] && meshCache[facade.id].geo) {
    const fb = meshCache[facade.id].dims;
    // facades are exported upside down (lettering on the back reads upside down, the key hole belongs near the bottom): turn over
    (tagNow = 'facade', mk)(rotated(facade.id, 'susFlip', (x, y, z) => [-x, -y, z]), hexFor('facade', p, studio ? 0xcfd2d6 : 0xf2f2f2), (W - fb[0]) / 2, (pitch - fb[1]) / 2, D + 0.5).userData.ex = [0, 0, 60];
    // key lock = the knob in the facade's round hole; its shaft (file Z) points into the drawer
    if (knob && meshCache[knob.id] && meshCache[knob.id].geo) {
      const kd = meshCache[knob.id].dims;
      // the lock hole is not always in the middle (2F/4F facades have it near the bottom): find it in the facade mesh
      const h0 = facadeHole(facade.id) || [fb[0] / 2, fb[1] / 2];
      const hole = [fb[0] - h0[0], fb[1] - h0[1]];   // facade is turned over
      const fx = (W - fb[0]) / 2, fy = (pitch - fb[1]) / 2;
      (tagNow = 'knob', mk)(meshCache[knob.id].geo, hexFor('small', p, 0x30343c), fx + hole[0] - kd[0] / 2, fy + hole[1] - kd[1] / 2, D + 0.5 + fb[2] + 4 - kd[2]).userData.ex = [0, 0, 100];
    }
  }
  // runner stoppers: pushed into the through-slots in both side walls once the drawer is in (Drawer Assembly 11)
  const st = innerOn(p, 'stopper') && uni(/^Runner Stopper/i);
  if (st && !meshCache[st.id]) loadMesh(st.id);
  if (st && meshCache[st.id] && meshCache[st.id].geo && mc && mc.geo) {
    const slot = sideSlot(moduleFor(p).id, rotated(moduleFor(p).id, 'susFlip', MAP.lid));
    if (slot) {
      const sg = rotated(st.id, 'stopZ', (x, y, z) => [z, y, -x]); sg.computeBoundingBox(); const sb = sg.boundingBox.max;   // long side along the depth
      const yy = slot.y - sb.y / 2, zz = slot.z - sb.z / 2;
      (tagNow = 'stopper', mk)(sg, hexFor('small', p, 0xf0892e), -2, yy, zz, g, false).userData.ex = [-45, 0, 0];
      const r = (tagNow = 'stopper', mk)(sg, hexFor('small', p, 0xf0892e), W + 2, yy, zz + sb.z, g, false); r.rotation.y = Math.PI; r.userData.ex = [45, 0, 0];   // turned, not mirrored
    }
  }
  // roof on the top drawer of a column (stored turned by meta.rot to fit the bed: turn back, plate flat)
  let roofTop = H;
  const rf = !(divEd && divEd.uid === p.uid) && !pieceAbove(p) && p.roof && p.roof !== 'none' ? find({ source: 'drawer', kind: 'roof', family: p.family, n: p.n }).find((r) => (r.variant || '').toLowerCase() === p.roof.toLowerCase()) : null;
  if (rf && !meshCache[rf.id]) loadMesh(rf.id);
  if (rf && meshCache[rf.id] && meshCache[rf.id].geo) {
    // preview frame already: x width, y up, z depth; exported upside down like the modules. It stacks like another module:
    // its underside rests one pitch up and takes the nubs that stick out of the shell.
    const rg = rotated(rf.id, 'susFlip', MAP.lid); rg.computeBoundingBox(); const wb = rg.boundingBox.max;
    (tagNow = 'droof', mk)(rg, hexFor('roof', p, (studio ? STUDIO_COLORS : COLORS).roof), (W - wb.x) / 2, pitch, (D - wb.z) / 2, g, false).userData.ex = [0, 50, 0];
    roofTop = pitch + wb.y;
  }
  if (handle && meshCache[handle.id] && meshCache[handle.id].geo) {
    const geo = rotated(handle.id, 'handle3', (x, y, z) => [-z, -x, y]);   // a rotation, not a mirror (a mirror turns the mesh inside out)
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    // Drawers Naming.png: Top Handle sits on top of the drawer's grid roof, centred; hidden when something is stacked on it
    if (handleFits(p) && !(divEd && divEd.uid === p.uid)) (tagNow = 'handle', mk)(geo, hexFor('small', p, 0x30343c), (W - bb.max.x) / 2, roofTop, (D - bb.max.z) / 2, g, false).userData.ex = [0, 100, 0];
  }
}
// the through-slot in the module's left wall that takes a runner stopper: {y, z} of its centre, read from the mesh
function sideSlot(id, geo) {
  const k = id + '|slot';
  if (k in featCache) return featCache[k];
  const a = geo.attributes.position.array, idx = geo.index ? geo.index.array : null;
  geo.computeBoundingBox(); const M = geo.boundingBox.max, Z = Math.ceil(M.z) + 1, Y = Math.ceil(M.y) + 1;
  const near = new Float32Array(Z * Y).fill(1e9);   // first surface seen from the left (−x), per 1 mm cell of (z, y)
  const n = idx ? idx.length : a.length / 3, V = (t) => { const i = (idx ? idx[t] : t) * 3; return [a[i], a[i + 1], a[i + 2]]; };
  for (let t = 0; t < n; t += 3) {
    const A = V(t), B = V(t + 1), C = V(t + 2);
    if (Math.min(A[0], B[0], C[0]) > 12) continue;   // only the wall
    const d = (B[1] - C[1]) * (A[2] - C[2]) + (C[2] - B[2]) * (A[1] - C[1]); if (Math.abs(d) < 1e-9) continue;
    for (let zi = Math.max(0, Math.ceil(Math.min(A[2], B[2], C[2]) - 0.5)); zi <= Math.min(Z - 1, Math.floor(Math.max(A[2], B[2], C[2]) - 0.5)); zi++)
      for (let yi = Math.max(0, Math.ceil(Math.min(A[1], B[1], C[1]) - 0.5)); yi <= Math.min(Y - 1, Math.floor(Math.max(A[1], B[1], C[1]) - 0.5)); yi++) {
        const pz = zi + 0.5, py = yi + 0.5;
        const l1 = ((B[1] - C[1]) * (pz - C[2]) + (C[2] - B[2]) * (py - C[1])) / d, l2 = ((C[1] - A[1]) * (pz - C[2]) + (A[2] - C[2]) * (py - C[1])) / d, l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const x = l1 * A[0] + l2 * B[0] + l3 * C[0]; const c = yi * Z + zi; if (x < near[c]) near[c] = x;
      }
  }
  let n0 = 0, sy = 0, sz = 0;
  for (let yi = 10; yi < Y - 12; yi++) for (let zi = 8; zi < Z - 8; zi++) if (near[yi * Z + zi] > 6) { n0++; sy += yi + 0.5; sz += zi + 0.5; }
  return (featCache[k] = n0 >= 20 && n0 < 400 ? { y: sy / n0, z: sz / n0 } : null);
}
/* ---------- top-opening case (sustainer): facade, hinged lid, hinges, latches ---------- */
const hingedBelow = (u) => pieces.find((b) => b !== u && b.type === 'sustainer' && (b.lid ?? 'hinge') === 'hinge' && Math.abs(b.pos[1] + pitchOf(b) - u.pos[1]) < 8 && Math.abs(b.pos[0] - u.pos[0]) < 20 && Math.abs(b.pos[2] - u.pos[2]) < 20);
const stackedOn = (p) => pieces.find((q) => q !== p && q.type !== 'roof' && Math.abs(q.pos[1] - (p.pos[1] + pitchOf(p))) < 8 && Math.abs(q.pos[0] - p.pos[0]) < dimsOf(p)[0] / 2 && Math.abs(q.pos[2] - p.pos[2]) < dimsOf(p)[2] / 2);
function caseParts(p) {
  const fb = FAM_BASE[p.family], fl = p.floors, k = caseCount(fb);
  const roofs = find({ source: 'sustainer', kind: 'roof', family: fb, n: p.n });
  const lid = roofs.find((r) => /Whole/i.test(r.name)) || roofs.find((r) => !/Part|Connector/i.test(r.name)) || null;
  return {
    k, lid,
    facade: p.facade ? find({ source: 'sustainer', kind: 'facade', family: fb, floors: fl })[0] : null,
    top: suni(fb === 'S' ? /^S Hinge Top/i : fb === 'M' ? /^M Hinge Top/i : /^L-XL Hinge Top/i, 'Hinges'),
    bot: suni((fb === 'S' || fb === 'M') ? (fl === 1 ? /^S-M 1F Hinge/i : /^S-M 2-4F Hinge/i) : (fl === 1 ? /^L-XL 1F Hinge/i : /^L 2-4F Hinge/i), 'Hinges'),
    latch: suni(fl === 1 ? /^LOCK OUTER PART 1F/i : /^LOCK OUTER PART 2-4F/i, 'Locks'),
  };
}
// print orientation → assembly orientation (scene: x width, y up, z front), all determinant +1
const MAP = {
  lid: (x, y, z) => [-x, -y, z],          // same flip as the column roof: lip down
  bot24: (x, y, z) => [-z, x, -y],        // 2-4F leaf printed flat, knuckle at +x → plate on the inside of the back wall, knuckle up
  bot1: (x, y, z) => [z, -y, x],          // 1F leaf printed standing, knuckle at the bottom → knuckle up
  top: (x, y, z) => [-z, y, x],           // top leaf printed flat, knuckle at −x → under the lid, knuckle at the back
  latch: (x, y, z) => [z, x, y],          // latch printed flat, pin at −x, hook at +x → standing on the facade, hook over the lid
};
const plugCache = {};
function lidPlug(id, geo, lw) {
  if (id in plugCache) return plugCache[id];
  const a = geo.attributes.position.array; let y = Infinity;
  for (let i = 0; i < a.length; i += 3) if (a[i] < 0.6 || a[i] > lw - 0.6) y = Math.min(y, a[i + 1]);
  return (plugCache[id] = Number.isFinite(y) && y < 15 ? y : 0);
}
/* where things go, read from the models themselves (cached per file) */
const featCache = {};
// runs along x where the top edge of a (turned-over) mesh dips: back-wall hinge notches, facade lock pockets
function topDips(id, geo, W, H, zMax, depth) {
  const k = id + '|dips|' + zMax;
  if (featCache[k]) return featCache[k];
  const a = geo.attributes.position.array, n = Math.ceil(W / 2) + 1, top = new Float32Array(n).fill(-1);
  for (let i = 0; i < a.length; i += 3) { if (a[i + 2] > zMax) continue; const b = Math.floor(a[i] / 2); if (a[i + 1] > top[b]) top[b] = a[i + 1]; }
  const out = []; let s0 = -1, lo = Infinity;
  for (let b = 0; b <= n; b++) {
    const dip = b < n && top[b] >= 0 && top[b] < H - depth;
    if (dip) { if (s0 < 0) { s0 = b; lo = Infinity; } lo = Math.min(lo, top[b]); }
    else if (s0 >= 0) { if (b - s0 >= 5) out.push({ x: (s0 + b) , w: (b - s0) * 2, bottom: lo }); s0 = -1; }
  }
  return (featCache[k] = out);
}
// a hinge file holds a pair of leaves; keep one (split at the empty gap between them), turned by fn
function leafGeo(id, key, fn, side = 'lo') {
  const k = id + '|leaf|' + key + side;
  if (featCache[k]) return featCache[k];
  const mc = meshCache[id]; if (!mc || !mc.geo) return null;
  const pos = mc.geo.attributes.position.array, idx = mc.geo.index.array;
  let axis = -1, cut = 0;
  for (let a = 0; a < 3 && axis < 0; a++) {
    const n = Math.ceil(mc.dims[a]) + 1, c = new Uint32Array(n);
    for (let i = a; i < pos.length; i += 3) c[Math.floor(pos[i])]++;
    for (let b = 3; b < n - 3; b++) if (!c[b]) { axis = a; cut = b + 0.5; break; }
  }
  const keep = [];
  for (let t = 0; t < idx.length; t += 3) {
    const cen = axis < 0 ? 0 : (pos[idx[t] * 3 + axis] + pos[idx[t + 1] * 3 + axis] + pos[idx[t + 2] * 3 + axis]) / 3;
    if (axis < 0 || (side === 'lo') === (cen < cut)) keep.push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const b = new Float32Array(pos.length); const mn = [Infinity, Infinity, Infinity];
  for (let i = 0; i < pos.length; i += 3) { const v = fn(pos[i], pos[i + 1], pos[i + 2]); b[i] = v[0]; b[i + 1] = v[1]; b[i + 2] = v[2]; }
  for (const v of keep) for (let j = 0; j < 3; j++) mn[j] = Math.min(mn[j], b[v * 3 + j]);
  for (let i = 0; i < b.length; i += 3) { b[i] -= mn[0]; b[i + 1] -= mn[1]; b[i + 2] -= mn[2]; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(b, 3)); g.setIndex(keep);
  g.computeBoundingBox();
  return (featCache[k] = g);
}
// centre of the knuckle (the rod's axis) of a leaf: the verts in the outermost `dia` mm along `dir`
function knuckle(geo, dir) {
  const a = geo.attributes.position.array, bb = geo.boundingBox; const ax = dir[0], sg = dir[1];
  const lim = sg > 0 ? bb.max.getComponent(ax) - 13 : bb.min.getComponent(ax) + 13;
  let n = 0, y = 0, z = 0, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < a.length; i += 3) {
    const v = a[i + ax]; if (sg > 0 ? v < lim : v > lim) continue;
    n++; y0 = Math.min(y0, a[i + 1]); y1 = Math.max(y1, a[i + 1]); z0 = Math.min(z0, a[i + 2]); z1 = Math.max(z1, a[i + 2]);
  }
  return n ? { y: (y0 + y1) / 2, z: (z0 + z1) / 2 } : null;
}
function addCaseParts(g, p, ghost, tint, mc) {
  const [W, , D] = dimsOf(p);
  const pitch = mc ? mc.dims[1] : pitchOf(p);   // top of the box walls (2F/4F boxes are lower than the stacking pitch; the lid makes up the rest)
  const c = caseParts(p);
  [c.facade, c.lid, c.top, c.bot, c.latch].forEach((x) => { if (x && !meshCache[x.id]) loadMesh(x.id); });
  const ready = (x) => x && meshCache[x.id] && meshCache[x.id].geo;
  const mk = (geo, color, x, y, z, parent = g, toggle = true) => { const m = new THREE.Mesh(geo, partMat(tint ?? color, ghost, 0.5)); m.position.set(x, y, z); m.userData.toggle = toggle; m.userData.part = tagNow; tagNow = null; parent.add(m); return m; };
  const size = (geo) => { geo.computeBoundingBox(); const b = geo.boundingBox; return [b.max.x, b.max.y, b.max.z]; };
  const dark = hexFor('small', p, 0x30343c);
  const hinged = (p.lid ?? 'hinge') === 'hinge';
  const above = stackedOn(p);
  const open = (!!p.open || (divEd && divEd.uid === p.uid)) && !above && hinged;
  // hinge positions = notches in the top of the back wall
  const modG = mc && rotated(moduleFor(p).id, 'susFlip', MAP.lid);
  let notches = modG ? topDips(moduleFor(p).id, modG, W, pitch, 14, 3) : [];
  if (!notches.length) notches = (c.k === 1 ? [0.5] : [0.25, 0.75]).map((f) => ({ x: W * f, w: 38, bottom: pitch - 7 }));
  const nb = notches[0].bottom;               // notch floor
  // the hinge rod axis: over the back wall, in the notch
  const axis = { y: nb + 6.5, z: 2.5 };
  let front = D, pockets = [];
  if (ready(c.facade)) {
    const fb = meshCache[c.facade.id].dims;
    const fg = rotated(c.facade.id, 'susFlip', MAP.lid);   // exported upside down like the module (lock pockets go to the top edge)
    const fx = (W - fb[0]) / 2, fy = (pitch - fb[1]) / 2;
    (tagNow = 'casefacade', mk)(fg, hexFor('facade', p, studio ? 0xcfd2d6 : 0xf2f2f2), fx, fy, D + 0.5, g, false).userData.ex = [0, 0, 60];
    front = D + 0.5 + fb[2];
    pockets = topDips(c.facade.id, fg, fb[0], fb[1], 99, 8).map((d) => fx + d.x);
  }
  if (!pockets.length) pockets = (c.k === 1 ? [0.5] : [0.25, 0.75]).map((f) => W * f);
  let lidTop = pitch;
  if (hinged && ready(c.lid)) {   // every case has its own lid; whatever is stacked sits on it
    const lg = rotated(c.lid.id, 'roofFlip', MAP.lid); const [lw, lh] = size(lg);
    const plug = lidPlug(c.lid.id, lg, lw);   // the underside plug drops into the box; the flange rests on the walls
    // the lid turns about the hinge rod
    const piv = new THREE.Group(); piv.position.set(0, axis.y, axis.z); g.add(piv);
    const lidG = new THREE.Group(); lidG.position.set(0, pitch - plug - axis.y, -axis.z); piv.add(lidG);
    (tagNow = 'lid', mk)(lg, hexFor('roof', p, (studio ? STUDIO_COLORS : COLORS).roof), (W - lw) / 2, 0, 0, lidG).userData.ex = [0, 60, 0];
    lidTop = pitch - plug + lh;
    // the Grid roof stacks on the lid like another module (and swings with it)
    const gr = above ? null : caseGridRoof(p);
    if (gr && !meshCache[gr.id]) loadMesh(gr.id);
    let handleY = lh;
    if (gr && ready(gr)) {
      const rg = rotated(gr.id, 'susFlip', MAP.lid); const [rw, rh, rd] = size(rg);
      const y = p.floors * PITCH - (pitch - plug);
      (tagNow = 'groof', mk)(rg, hexFor('roof', p, (studio ? STUDIO_COLORS : COLORS).roof), (W - rw) / 2, y, (D - rd) / 2, lidG).userData.ex = [0, 100, 0];
      handleY = y + rh;
    }
    // handle: the Top Handle sits on the Grid roof, the heavyweight one on the lid; hidden when something is stacked on the case
    const hp = (p.chandle ?? 'top') === 'top' ? (gr && ready(gr) ? uni(/^Top Handle/i) : null) : (p.chandle === 'heavy' ? uni(/^Heawyweight Roof Handle/i) : null);
    if (hp && !meshCache[hp.id]) loadMesh(hp.id);
    if (hp && !above && ready(hp)) {
      const hg = p.chandle === 'heavy' ? meshCache[hp.id].geo : rotated(hp.id, 'handle3', (x, y, z) => [-z, -x, y]);
      const [hw, , hd] = size(hg); const ld = lg.boundingBox.max.z;
      (tagNow = 'chandle', mk)(hg, dark, (W - hw) / 2, handleY, gr ? (D - hd) / 2 : (ld - hd) / 2, lidG).userData.ex = [0, 160, 0];
    }
    if (ready(c.top) && (FAM_BASE[p.family] === 'L' || FAM_BASE[p.family] === 'XL')) {
      // top leaf (one of the pair in the file): plate under the lid, knuckle on the rod
      const tg = leafGeo(c.top.id, 'top', MAP.top); const kn = knuckle(tg, [2, -1]);
      if (kn) notches.forEach((nt) => { const m = (tagNow = 'hingeTop', mk)(tg, dark, 0, 0, 0, piv); m.position.set(nt.x - tg.boundingBox.max.x / 2, -kn.y, -kn.z); m.userData.ex = [0, 60, -40]; });
    }
    if (!ghost) animate(p.uid, open ? 1 : 0, (t) => { piv.rotation.x = -THREE.MathUtils.degToRad(105) * t; });
  }
  // inside the case: Gridfinity plate on the floor, then the dividers (slot positions are read from the divider files)
  const sd = p.sdiv || {};
  if (!ghost) {
    const fb = FAM_BASE[p.family], fs = p.floors === 1 ? '1F' : p.floors === 2 ? '2F' : '4F';
    const color = hexFor('box', p, 0x9db8d8), cx = W / 2, z0 = 7, z1 = D - 3, cz = (z0 + z1) / 2;
    let y0 = 3;
    if (p.baseplate) {
      const bps = caseBaseplates(p, W);
      const sideBySide = bps.reduce((n, b) => n + b.s[0], 0) <= W;
      let off = -bps.reduce((n, b) => n + b.s[sideBySide ? 0 : 2], 0) / 2;
      bps.forEach((b) => {
        const x = sideBySide ? cx + off : cx - b.s[0] / 2, z = sideBySide ? cz - b.s[2] / 2 : cz + off;
        (tagNow = 'baseplate', mk)(b.g, color, x, y0, z).userData.ex = [0, 45, 0];
        off += b.s[sideBySide ? 0 : 2];
      });
      if (bps.length) y0 += bps[0].s[1];
    }
    const put = (part, pose, x, z) => {
      const geo = posed(part, pose); if (!geo) return 0;
      const [w, , d] = sizeOf(geo);
      (tagNow = 'divider', mk)(geo, color, x - w / 2, y0, z - d / 2).userData.ex = [0, 90, 0];
      return w;
    };
    const one = (re) => suni(re, 'Dividers');
    if (fb === 'S' || fb === 'M') {
      spread(sd.w || 0, z1 - z0).forEach((z) => put(one(new RegExp(`^${fb}${fs} Divider`, 'i')), 'flat', cx, cz + z));
    } else {
      const across = fb === 'L' ? one(new RegExp(`^L-${fs} Width Divider`, 'i')) : one(/^XL Width Divider/i);
      const deep = one(new RegExp(fb === 'L' ? `^L${p.n}-${fs} Depth Divider` : `^XL${p.n} Depth Divider`, 'i'));
      if (sd.w || sd.d) {
        const xs = spread(sd.d || 0, W - 12, sd.d && readyGeo(across) ? slotsOf(across, 'flat', 0) : []);
        const zs = spread(sd.w || 0, z1 - z0, sd.w && readyGeo(deep) ? slotsOf(deep, 'deep', 2) : []);
        xs.forEach((x) => put(deep, 'deep', cx + x, cz));
        zs.forEach((z) => put(across, 'flat', cx, cz + z));
      }
      spread(sd.seal || 0, z1 - z0).forEach((z) => {      // one group = one row of boards across the case
        if (fb === 'L') {
          const part = one(new RegExp(`^L-${fs} Seal Divider`, 'i'));
          [-1, 1].forEach((side) => put(part, 'flat', cx + (side * W) / 4, cz + z));
        } else {
          const mid = one(/^XL Seal Divider \(Center\)/i), end = one(/^XL Seal Divider \(Sides\)/i);
          const w = put(mid, 'flat', cx, cz + z), s = readyGeo(end) ? sizeOf(posed(end, 'flat'))[0] : 0;
          if (w && s) [-1, 1].forEach((side) => put(end, 'flat', cx + side * (w / 2 + s / 2 + 2), cz + z));
        }
      });
    }
  }
  if (hinged && ready(c.bot)) {
    // bottom leaf: plate down the inside of the back wall, knuckle up in the notch, on the rod
    const bg = leafGeo(c.bot.id, p.floors === 1 ? 'bot1' : 'bot24b', p.floors === 1 ? MAP.bot1 : MAP.bot24); const kn = knuckle(bg, [1, 1]);
    if (kn) notches.forEach((nt) => { (tagNow = 'hingeBot', mk)(bg, dark, nt.x - bg.boundingBox.max.x / 2, axis.y - kn.y, axis.z - kn.z, g, false).userData.ex = [0, 0, -50]; });
  }
  if (hinged && notches.length) {
    // the two hinge rods, pushed through the knuckles from both outer ends (Sustainers Assembly 8), heads outermost
    const fb = FAM_BASE[p.family];
    const rods = rodGeos(suni(fb === 'S' || fb === 'M' ? /^S-M Rods/i : /^L-XL Rods/i, 'Rods'));
    const ends = [notches[0], notches[notches.length - 1]], rm = partMat(tint ?? hexFor('small', p, 0xf0892e), ghost, 0.5);
    if (rods.length === 2) [[ends[0].x - ends[0].w / 2 - 4, 1, [-70, 0, 0]], [ends[1].x + ends[1].w / 2 + 4, -1, [70, 0, 0]]].forEach(([x, dir, ex], i) => {
      const m = new THREE.Mesh(rods[i], rm); m.position.set(x, axis.y, axis.z); if (dir < 0) m.rotation.y = Math.PI;
      m.userData.part = 'rod'; m.userData.toggle = false; m.userData.ex = ex; g.add(m);
    });
  }
  if (p.facade && p.lock !== false && ready(c.latch)) {
    const ag = rotated(c.latch.id, 'caseLatch', MAP.latch); const [aw, ah, ad] = size(ag);
    pockets.forEach((x) => {
      // pivot at the bottom front of the latch; closed it hooks over the lid's front edge
      const lp = new THREE.Group(); lp.position.set(x, lidTop + 1 - ah, front + 6); g.add(lp);
      (tagNow = 'latch', mk)(ag, dark, -aw / 2, 0, -ad, lp).userData.ex = [0, 0, 90];
      if (!ghost) animate(p.uid, open ? 1 : 0, (t) => { lp.rotation.x = THREE.MathUtils.degToRad(160) * t; });
    });
  }
}
function pieceObject(p, ghost = false, tint = null) {
  const g = new THREE.Group();
  const [w, h, d] = dimsOf(p);
  const color = tint ?? hexFor(p.type === 'roof' ? 'roof' : 'shell', p, (studio ? STUDIO_COLORS : COLORS)[p.type]);
  const m = moduleFor(p);
  const mc = m && meshCache[m.id];
  const mat = partMat(color, ghost);
  if (p.type === 'roof' && !ghost && hingedBelow(p)) return g;   // drawn as that case's own (openable) lid
  if (divEd && !ghost && hiddenByEditor(p)) return g;
  if (mc && mc.geo && p.type === 'roof') {
    const [mw, , md] = mc.dims;
    // the column roof is modelled lip-up in the file: turn it over (180° about the depth axis) so the lip hugs the module
    const geo = rotated(m.id, 'roofFlip', (x, y, z) => [-x, -y, z]) || mc.geo;
    const me = new THREE.Mesh(geo, mat); me.userData.part = 'module'; me.position.set((w - mw) / 2, 0, (d - md) / 2); g.add(me);
  } else if (mc && mc.geo) { const mm = new THREE.Mesh((p.type === 'sustainer' || p.type === 'drawer') ? rotated(m.id, 'susFlip', MAP.lid) : mc.geo, mat); mm.userData.part = 'module'; g.add(mm); if (divEd && divEd.uid === p.uid && p.type === 'drawer' && !ghost) { mm.material = partMat(color, true); mm.material.transparent = true; mm.material.opacity = 0.12; mm.material.depthWrite = false; }   /* look into the box while editing its dividers */ /* module files are exported upside down */ if (p.type === 'drawer') addDrawerParts(g, p, mc, ghost, tint); if (p.type === 'sustainer') addCaseParts(g, p, ghost, tint, mc); }
  else {
    if (m && !mc) loadMesh(m.id);
    const bg = new THREE.BoxGeometry(w, h, d).translate(w / 2, h / 2, d / 2);
    mat.transparent = true; mat.opacity = ghost ? 0.4 : (p.type === 'roof' ? 0.95 : 0.6);
    g.add(new THREE.Mesh(bg, mat));
    g.add(new THREE.LineSegments(new THREE.EdgesGeometry(bg), new THREE.LineBasicMaterial({ color: 0x20242e })));
  }
  return g;
}
function outline(p, color) {
  const [w, h, d] = dimsOf(p);
  const bg = new THREE.BoxGeometry(w + 2, pitchOf(p) + (p.type === 'roof' ? 0 : 6) + 2, d + 2).translate(w / 2, (pitchOf(p) + 6) / 2, d / 2);
  const o = new THREE.LineSegments(new THREE.EdgesGeometry(bg), new THREE.LineBasicMaterial({ color }));
  return o;
}
/* overall dimensions of the cabinet, drawn as lines + labels */
function drawDims() {
  dimGroup.clear(); dimLabels.splice(0).forEach((l) => l.el.remove());
  if (!showDims || !pieces.length) return;
  let x0 = Infinity, x1 = -Infinity, y1 = 0, z0 = Infinity, z1 = -Infinity;
  pieces.forEach((p) => { const b = boxOf(p), [, h] = dimsOf(p); x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, p.pos[1] + h); z0 = Math.min(z0, b.z0); z1 = Math.max(z1, b.z1); });
  const o = 40, mat = new THREE.LineBasicMaterial({ color: studio ? 0x4a5160 : 0xffd166 });
  const seg = (pts) => { const g = new THREE.BufferGeometry().setFromPoints(pts.map((v) => new THREE.Vector3(...v))); dimGroup.add(new THREE.LineSegments(g, mat)); };
  seg([[x0, 0, z1 + o], [x1, 0, z1 + o], [x0, 0, z1 + o - 10], [x0, 0, z1 + o + 10], [x1, 0, z1 + o - 10], [x1, 0, z1 + o + 10]]);
  seg([[x0 - o, 0, z1], [x0 - o, y1, z1], [x0 - o - 10, 0, z1], [x0 - o + 10, 0, z1], [x0 - o - 10, y1, z1], [x0 - o + 10, y1, z1]]);
  seg([[x1 + o, 0, z0], [x1 + o, 0, z1], [x1 + o - 10, 0, z0], [x1 + o + 10, 0, z0], [x1 + o - 10, 0, z1], [x1 + o + 10, 0, z1]]);
  const lab = (t, v) => { const el = document.createElement('div'); el.className = 'dimLabel'; el.textContent = t; view.append(el); dimLabels.push({ el, v: new THREE.Vector3(...v) }); };
  lab(_t`宽 ${(x1 - x0).toFixed(0)} mm`, [(x0 + x1) / 2, 0, z1 + o + 22]);
  lab(_t`高 ${y1.toFixed(0)} mm`, [x0 - o - 10, y1 / 2, z1]);
  lab(_t`深 ${(z1 - z0).toFixed(0)} mm`, [x1 + o + 22, 0, (z0 + z1) / 2]);
}
const bedGroup = new THREE.Group(); scene.add(bedGroup);
let showBed = true;
function drawBedRef() {
  bedGroup.clear();
  if (!showBed) return;
  const [X, Y, Z] = settings.bed;
  let x0 = 0, z0 = 0;
  if (pieces.length) { x0 = Math.min(...pieces.map((p) => boxOf(p).x0)); z0 = Math.min(...pieces.map((p) => boxOf(p).z0)); }
  const bx = x0 - X - 160, bz = z0;
  const plate = new THREE.Mesh(new THREE.BoxGeometry(X, 4, Y).translate(bx + X / 2, -2, bz + Y / 2), new THREE.MeshStandardMaterial({ color: 0x23262c, roughness: 0.9 }));
  bedGroup.add(plate);
  const pts = [];
  for (let v = 0; v <= X; v += 50) pts.push(bx + v, 0.3, bz, bx + v, 0.3, bz + Y);
  for (let v = 0; v <= Y; v += 50) pts.push(bx, 0.3, bz + v, bx + X, 0.3, bz + v);
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  bedGroup.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x59606c })));
  const vol = new THREE.BoxGeometry(X, Z, Y).translate(bx + X / 2, Z / 2, bz + Y / 2);
  bedGroup.add(new THREE.Mesh(vol, new THREE.MeshBasicMaterial({ color: 0x5b8cff, transparent: true, opacity: 0.06, depthWrite: false })));
  bedGroup.add(new THREE.LineSegments(new THREE.EdgesGeometry(vol), new THREE.LineBasicMaterial({ color: 0x7fa2ff })));
  const lab = (t, v) => { const el = document.createElement('div'); el.className = 'dimLabel bedLabel'; el.textContent = t; view.append(el); dimLabels.push({ el, v: new THREE.Vector3(...v) }); };
  lab(_t`${printerName()} 打印空间 ${X}×${Y}×${Z} mm`, [bx + X / 2, Z + 18, bz + Y / 2]);
}
function placeDimLabels() {
  if (!renderer) return;
  dimLabels.forEach((l) => {
    const s = toScreen(l.v);
    l.el.style.display = s.behind ? 'none' : '';
    l.el.style.transform = `translate(-50%,-50%) translate(${s.x}px,${s.y}px)`;
  });
}
function rebuild() {
  drawDims(); drawBedRef();
  pieceGroup.clear(); animList = [];
  pieces.forEach((p) => {
    if (placing && placing.from === p.uid) return;
    const o = pieceObject(p);
    o.position.set(...p.pos);
    // exploded view: stacked pieces move apart, parts move off their module
    const by = p.pos[1];
    animate('explode', exploded ? 1 : 0, (t) => { o.position.y = by * (1 + 1.3 * t); });
    o.traverse((m) => { if (m.userData.ex) { const b = m.position.clone(), e = m.userData.ex; animate('explode', exploded ? 1 : 0, (t) => m.position.set(b.x + e[0] * t, b.y + e[1] * t, b.z + e[2] * t)); } });
    o.userData.uid = p.uid;
    if (p.uid === selectedUid) o.add(outline(p, 0xff7a2f));
    pieceGroup.add(o);
  });
  if (studio) pieceGroup.traverse((m) => { if (m.isMesh && !m.material.transparent) { m.castShadow = true; m.receiveShadow = true; } });
  fitStudio();
  refreshGhost();
}
applyLook();

/* ---------- placement: ghost + snapping ---------- */
let pointer = null;      // {x, y} in CSS px inside canvas, null when outside
let ghostPos = null, ghostOk = false;
const others = () => pieces.filter((p) => !(placing && placing.from === p.uid));

function candidates(proto) {
  const [gw, , gd] = dimsOf(proto), gp = pitchOf(proto);
  const out = [];
  others().forEach((P) => {
    const [pw, , pd] = dimsOf(P), pp = pitchOf(P);
    const [px, py, pz] = P.pos;
    const cx = px + (pw - gw) / 2;
    out.push({ pos: [cx, py + pp, pz], node: [px + pw / 2, py + pp, pz + pd / 2] });                       // on top
    if (proto.type !== 'roof') {
      if (py - gp >= 0) out.push({ pos: [cx, py - gp, pz], node: [px + pw / 2, py, pz + pd / 2] });        // underneath
      out.push({ pos: [px - gw - GAP, py, pz], node: [px, py + pp / 2, pz + pd / 2] });                     // left
      out.push({ pos: [px + pw + GAP, py, pz], node: [px + pw, py + pp / 2, pz + pd / 2] });                // right
    }
  });
  const box = (pos) => boxOf(proto, pos);
  return out.filter((c) => !others().some((o) => overlaps(box(c.pos), boxOf(o))));
}
function toScreen(v) {
  const p = v.clone().project(camera);
  const r = renderer.domElement.getBoundingClientRect();
  return { x: (p.x * 0.5 + 0.5) * r.width, y: (-p.y * 0.5 + 0.5) * r.height, behind: p.z > 1 };
}
function updateGhostPos() {
  ghostPos = null; ghostOk = false;
  if (!placing || !pointer || !renderer) return [];
  const proto = placing.proto;
  const cands = candidates(proto);
  let best = null, bd = 90;
  cands.forEach((c) => {
    const s = toScreen(new THREE.Vector3(...c.node));
    if (s.behind) return;
    const d = Math.hypot(s.x - pointer.x, s.y - pointer.y);
    if (d < bd) { bd = d; best = c; }
  });
  if (best) { ghostPos = best.pos; ghostOk = true; return cands; }
  if (proto.type !== 'roof' || !pieces.length) {
    const r = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2((pointer.x / r.width) * 2 - 1, -(pointer.y / r.height) * 2 + 1), camera);
    const hit = raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (hit && proto.type !== 'roof') {
      const [gw, , gd] = dimsOf(proto);
      const pos = [Math.round((hit.x - gw / 2) / 10) * 10, 0, Math.round((hit.z - gd / 2) / 10) * 10];
      ghostPos = pos;
      ghostOk = !others().some((o) => overlaps(boxOf(proto, pos), boxOf(o)));
    }
  }
  return cands;
}
function refreshGhost() {
  ghostGroup.clear(); nodeGroup.clear();
  if (!placing || !renderer) return;
  const cands = updateGhostPos();
  const dot = new THREE.SphereGeometry(7, 10, 8);
  cands.slice(0, 60).forEach((c) => {
    const m = new THREE.Mesh(dot, new THREE.MeshBasicMaterial({ color: 0x3ddc84, depthTest: false }));
    m.position.set(...c.node); m.renderOrder = 10; nodeGroup.add(m);
  });
  if (ghostPos) {
    const o = pieceObject(placing.proto, true, ghostOk ? 0x58d68d : 0xe05252);
    o.position.set(...ghostPos);
    ghostGroup.add(o);
  }
  $('#viewMsg').textContent = ghostPos ? (ghostOk ? _t('点击放下 · Esc 取消') : _t('位置被占用')) : _t('把鼠标移到场景里，靠近绿点会吸附');
}

function startPlacing(proto, from = null) {
  placing = { proto, from };
  renderPalette(); rebuild();
}
function stopPlacing() { placing = null; ghostPos = null; ghostGroup.clear(); nodeGroup.clear(); renderPalette(); rebuild(); $('#viewMsg').textContent = ''; }

/* ---------- pointer interaction ---------- */
let downAt = null;
if (renderer) {
  const el = renderer.domElement;
  const local = (e) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  el.addEventListener('pointermove', (e) => { pointer = local(e); if (placing) refreshGhost(); });
  el.addEventListener('pointerleave', () => { pointer = null; if (placing) refreshGhost(); });
  el.addEventListener('pointerdown', (e) => { downAt = { ...local(e), b: e.button }; });
  el.addEventListener('pointerup', (e) => {
    const p = local(e);
    if (!downAt || downAt.b !== 0 || Math.hypot(p.x - downAt.x, p.y - downAt.y) > 5) return;
    if (placing) placeHere(); else pick(p);
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
function placeHere() {
  if (!ghostPos || !ghostOk) return;
  const { proto, from } = placing;
  let uid;
  if (from) { const p = pieces.find((x) => x.uid === from); if (p) { p.pos = [...ghostPos]; uid = from; } }
  if (!uid) { uid = uidSeq++; pieces.push({ ...JSON.parse(JSON.stringify(proto)), uid, pos: [...ghostPos] }); }
  selectedUid = uid;
  commit();
  if (from) stopPlacing(); else refreshGhost();    // keep placing more of the same, VAB style
}
function pick(p) {
  const r = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2((p.x / r.width) * 2 - 1, -(p.y / r.height) * 2 + 1), camera);
  const hit = raycaster.intersectObjects(pieceGroup.children, true)[0];
  let o = hit && hit.object;
  const toggle = o && o.userData.toggle;
  while (o && o.userData.uid === undefined) o = o.parent;
  selectedUid = o ? o.userData.uid : null;
  // clicking a drawer front, a lid or a latch pulls it open / shuts it (view only, not part of undo)
  const piece = toggle && pieces.find((q) => q.uid === selectedUid);
  if (piece && (piece.type === 'drawer' || piece.type === 'sustainer')) { piece.open = !piece.open; changed(); }
  renderInspector(); rebuild();
}
window.addEventListener('keyup', (e) => keysDown.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => keysDown.clear());
window.addEventListener('keydown', (e) => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (divEd) {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); divLayer(e.key === 'ArrowUp' ? 1 : -1); return; }
    if (e.key === 'Escape') { closeDivEditor(); return; }
  }
  const sel = pieces.find((p) => p.uid === selectedUid);
  if (e.key === 'Escape') { if (placing) stopPlacing(); else { selectedUid = null; renderInspector(); rebuild(); } }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) removeSelected();
  else if ((e.key === 'm' || e.key === 'M') && sel) startPlacing(strip(sel), sel.uid);
  else if (settings.wasd && 'wasdqe'.includes(e.key.toLowerCase()) && !e.ctrlKey && !e.metaKey && !(e.shiftKey && e.key.toLowerCase() === 'd')) { keysDown.add(e.key.toLowerCase()); }
  else if ((e.key === 'd' || e.key === 'D') && sel) startPlacing(strip(sel));
  else if (e.key === 'f' || e.key === 'F') fitView();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
});
const strip = (p) => { const { uid, pos, ...rest } = JSON.parse(JSON.stringify(p)); return rest; };
/* ---------- top-down divider editor ---------- */
let divEd = null;   // {uid, cam:[pos,target]}
function divSummary(p) {
  if (p.type === 'drawer') { const d = p.div || {}; return d.h && d.h !== 'none' && (d.across || d.along) ? _t`${d.h} mm 高 · 横 ${d.across || 0} 条 · 竖 ${d.along || 0} 条 → ${((+d.across || 0) + 1) * ((+d.along || 0) + 1)} 格` : _t('不分格'); }
  const d = p.sdiv || {}; return d.w || d.d ? _t`横 ${d.w || 0} 片 · 竖 ${d.d || 0} 片${d.seal ? _t` · 密封 ${d.seal} 组` : ''} → ${((d.w || 0) + 1) * ((d.d || 0) + 1)} 格` : _t('不分格');
}
const sameColumn = (a, b) => Math.abs(a.pos[0] - b.pos[0]) < 20 && Math.abs(a.pos[2] - b.pos[2]) < 20;
const columnOf = (p) => pieces.filter((q) => (q.type === 'drawer' || q.type === 'sustainer') && sameColumn(q, p)).sort((a, b) => a.pos[1] - b.pos[1]);
function hiddenByEditor(q) { const p = pieces.find((x) => x.uid === divEd.uid); return p && q !== p && q.pos[1] > p.pos[1] + 1 && Math.abs(q.pos[0] - p.pos[0]) < dimsOf(p)[0] && Math.abs(q.pos[2] - p.pos[2]) < dimsOf(p)[2]; }
function divCamera() {
  const p = pieces.find((x) => x.uid === divEd.uid); if (!p) return;
  const [W, , D] = dimsOf(p);
  const c = new THREE.Vector3(p.pos[0] + W / 2, p.pos[1], p.pos[2] + D / 2);
  controls.target.copy(c);
  camera.position.set(c.x, c.y + Math.max(W, D) * 2.6, c.z + 0.5);   // straight down, front of the drawer at the bottom of the screen
}
function openDivEditor(uid) {
  if (!divEd) divEd = { cam: [camera.position.clone(), controls.target.clone()] };
  divEd.uid = uid; selectedUid = uid;
  controls.enableRotate = false;
  renderDivPanel(); renderInspector(); rebuild(); divCamera();
}
function closeDivEditor() {
  if (!divEd) return;
  camera.position.copy(divEd.cam[0]); controls.target.copy(divEd.cam[1]);
  divEd = null; controls.enableRotate = true;
  const el = document.getElementById('divPanel'); if (el) el.remove();
  rebuild(); renderInspector();
}
function divLayer(dir) {
  const p = pieces.find((x) => x.uid === divEd.uid); if (!p) return;
  const col = columnOf(p), i = col.indexOf(p), q = col[i + dir];
  if (q) openDivEditor(q.uid);
}
function renderDivPanel() {
  const p = pieces.find((x) => x.uid === divEd.uid); if (!p) return;
  let el = document.getElementById('divPanel');
  if (!el) { el = document.createElement('div'); el.id = 'divPanel'; document.getElementById('view').append(el); }
  const col = columnOf(p), i = col.indexOf(p);
  const step = (k, v) => _t`<span class="stp"><button data-d="${k}" data-v="-1">−</button><b>${v}</b><button data-d="${k}" data-v="1">＋</button></span>`;
  let body;
  if (p.type === 'drawer') {
    const d = { h: 'none', across: 0, along: 0, ...(p.div || {}) };
    const hs = [['none', _t('不分格')], ['20', _t('20 mm 矮隔板')], ['34.5', _t('34.5 mm（1F 满高）')], ['82.5', _t('82.5 mm（2F 满高）')]].filter(([v]) => v === 'none' || +v <= p.floors * 50.8 - 10);
    body = _t`<label>隔板高度 <select data-d="h">${opt(hs, d.h)}</select></label>
      <div class="row2">横向（满宽，前后分段）${step('across', d.across)}</div>
      <div class="row2">纵向（前后方向）${step('along', d.along)}</div>`;
  } else {
    const d = { w: 0, d: 0, seal: 0, ...(p.sdiv || {}) };
    body = _t`<div class="row2">横向${step('w', d.w)}</div><div class="row2">纵向${step('d', d.d)}</div>
      ${['L', 'XL'].includes(FAM_BASE[p.family]) ? _t`<div class="row2">密封分隔${step('seal', d.seal)}</div>` : ''}`;
  }
  el.innerHTML = _t`<div class="hd"><b>分格 · #${pieces.indexOf(p) + 1} ${esc(pieceLabel(p))}</b><button data-a="close" title="Esc">完成</button></div>
    <div class="lay"><button data-a="up" ${col[i + 1] ? '' : 'disabled'}>↑ 上一层</button><span>第 ${i + 1} / ${col.length} 层</span><button data-a="down" ${col[i - 1] ? '' : 'disabled'}>↓ 下一层</button></div>
    ${body}<p class="hint">${divSummary(p)}。俯视图里正面朝下；键盘 ↑ ↓ 切换层，Esc 完成。</p>`;
  el.querySelector('[data-a=close]').onclick = closeDivEditor;
  el.querySelector('[data-a=up]').onclick = () => divLayer(1);
  el.querySelector('[data-a=down]').onclick = () => divLayer(-1);
  el.querySelectorAll('button[data-d]').forEach((b) => { b.onclick = () => setDiv(p, b.dataset.d, +b.dataset.v, true); });
  const hs = el.querySelector('select[data-d=h]'); if (hs) hs.onchange = () => setDiv(p, 'h', hs.value);
}
function setDiv(p, k, v, delta = false) {
  if (p.type === 'drawer') {
    const d = { h: 'none', across: 0, along: 0, ...(p.div || {}) };
    if (k === 'h') d.h = v; else { d[k] = Math.max(0, Math.min(8, (delta ? +d[k] || 0 : 0) + v)); if (d.h === 'none' && d[k]) d.h = p.floors === 1 ? '34.5' : '82.5'; }
    p.div = d;
  } else {
    const d = { w: 0, d: 0, seal: 0, ...(p.sdiv || {}) };
    d[k] = Math.max(0, Math.min(12, (delta ? +d[k] || 0 : 0) + v)); p.sdiv = d;
  }
  commit(); renderDivPanel();
}
function setInside(p, kind) {
  if (p.type === 'drawer') {
    if (kind === 'grid') {
      if (!hasDividers(p)) p.div = { h: p.floors === 1 ? '34.5' : '82.5', across: 1, along: 1 };
      p.baseplate = 'none';                 // the dividers plug into the holes of the box floor
      return;
    }
    p.div = { h: 'none', across: 0, along: 0 };
    p.baseplate = kind === 'empty' ? 'none' : BASE_OPTS.find((b) => b[0] !== 'none' && baseplatesOf(p, b[0]).length)?.[0] || 'plain';
    return;
  }
  const variants = find({ source: 'sustainer', kind: 'module', family: p.family, n: p.n, floors: p.floors }).map((m) => m.variant);
  const pick = (re) => variants.find((v) => re.test(v)), wide = ['L', 'XL'].includes(FAM_BASE[p.family]);
  p.variant = (kind === 'sealed' ? pick(/sealed/i) : kind === 'dividers' ? pick(/dividers/i) : pick(/flat/i)) ?? pick(/^$/) ?? variants[0] ?? '';
  p.baseplate = kind === 'gridfinity';
  p.sdiv = kind === 'dividers' ? { w: 2, d: wide ? 2 : 0, seal: 0 } : kind === 'sealed' ? { w: 0, d: 0, seal: 1 } : { w: 0, d: 0, seal: 0 };
}
function removeSelected() { pieces = pieces.filter((p) => p.uid !== selectedUid); selectedUid = null; settle(); commit(); }
function fitView() {
  if (!pieces.length) { controls.target.set(150, 150, 100); camera.position.set(700, 500, 1300); return; }
  const b = new THREE.Box3();
  pieces.forEach((p) => { const bb = boxOf(p); b.expandByPoint(new THREE.Vector3(bb.x0, bb.y0, bb.z0)); b.expandByPoint(new THREE.Vector3(bb.x1, bb.y1, bb.z1)); });
  if (showBed) b.union(new THREE.Box3().setFromObject(bedGroup));
  const c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3());
  const r = Math.max(s.x, s.y, s.z, 250) * 1.9;
  controls.target.copy(c);
  camera.position.set(c.x + r * 0.55, c.y + r * 0.4, c.z + r * 0.9);
}

/* ---------- palette & inspector ---------- */
let palFam = 'M', palN = 5;
function opt(vals, cur) { return vals.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(t)}</option>`).join(''); }
function setupPaletteSelectors() {
  const fams = [...new Set(parts.filter((p) => p.n && p.family).map((p) => p.family))].sort((a, b) => FAM_ORDER.indexOf(a) - FAM_ORDER.indexOf(b));
  $('#palFamily').innerHTML = opt(fams.map((f) => [f, FAM_LABEL[f] + _t(' 系列')]), palFam);
  $('#palWidth').innerHTML = opt([3, 4, 5, 6, 7].map((n) => [n, _t('深度 ') + n]), palN);
  $('#palFamily').onchange = (e) => { palFam = e.target.value; renderPalette(); };
  $('#palWidth').onchange = (e) => { palN = +e.target.value; renderPalette(); };
}
function renderPalette() {
  const host = $('#palette');
  host.innerHTML = '';
  const armed = (p) => placing && !placing.from && placing.proto.type === p.type && placing.proto.family === p.family && placing.proto.n === p.n && placing.proto.floors === p.floors && (placing.proto.variant || '') === (p.variant || '');
  const group = (title, protos) => {
    const g = document.createElement('div'); g.className = 'grp';
    g.innerHTML = `<b>${title}</b><div class="btns"></div>`;
    protos.forEach(([label, proto]) => {
      const b = document.createElement('button');
      b.textContent = label;
      const ok = proto.type === 'roof' ? find({ source: 'sustainer', kind: 'roof', family: proto.family, n: proto.n }).length > 0 : !!moduleFor(proto);
      b.disabled = !ok;
      if (!ok) b.title = _t('这个规格在目录里没有对应零件');
      if (armed(proto)) b.className = 'armed';
      b.onclick = () => { if (armed(proto)) stopPlacing(); else startPlacing(JSON.parse(JSON.stringify(proto))); };
      g.querySelector('.btns').append(b);
    });
    host.append(g);
  };
  const pw = FAM_WIDTH[palFam], pd = palN * 42 + 20;
  const hint = document.createElement('p'); hint.className = 'hint';
  hint.textContent = _t`${FAM_LABEL[palFam]}${palN}：宽约 ${pw} mm × 深约 ${pd} mm；1F 高约 ${(PITCH + 6).toFixed(0)} mm，每多一层 +${PITCH} mm`;
  host.append(hint);
  group(_t('抽屉（外壳模块 + 抽屉盒 + 配件）'), FLOORS.map((f) => [`${f}F`, protoDrawer(palFam, palN, f)]));
  const svs = [...new Set(find({ source: 'sustainer', kind: 'module', family: palFam, n: palN }).map((m) => m.variant))];
  group(_t('固定格（Sustainer 模块）'), FLOORS.flatMap((f) => (svs.length ? svs : ['']).map((v) => [`${f}F${v ? ' ' + v : ''}`, protoSustainer(palFam, palN, f, v)])));
  group(_t('列顶盖'), [[_t('顶盖'), protoRoof(palFam, palN)]]);
}
function renderInspector() {
  const host = $('#inspector');
  const p = pieces.find((x) => x.uid === selectedUid);
  if (!p) { host.className = 'hint'; host.textContent = _t('点击 3D 里的零件进行选择。'); return; }
  host.className = '';
  const roofs = [...new Set(find({ source: 'drawer', kind: 'roof', family: p.family, n: p.n }).map((r) => r.variant))].filter(Boolean);
  const [dw, dh, dd] = dimsOf(p);
  let html = _t`<div class="row"><b>#${pieces.indexOf(p) + 1} ${pieceLabel(p)}</b></div>
    <div class="row hint">外形 宽 ${dw.toFixed(0)} × 高 ${dh.toFixed(0)} × 深 ${dd.toFixed(0)} mm</div>`;
  if (p.type !== 'roof' && filaments.length) {
    html += _t`<div class="row"><label>门板颜色 <select data-k="facadeColor">${opt([['', _t('跟随配色方案')], ...filaments.map((f) => [f.id, f.name])], p.facadeColor || '')}</select></label></div>`;
  }
  if (p.type === 'drawer') {
    const inside = hasDividers(p) ? 'grid' : p.baseplate === 'none' ? 'empty' : 'gridfinity';
    const plates = BASE_OPTS.filter((b) => b[0] !== 'none' && baseplatesOf(p, b[0]).length).map((b) => [b[0], b[1]]);
    html += _t`<div class="row"><label>内部配置 <select data-inside>${opt([['empty', _t('空抽屉')], ['gridfinity', _t('Gridfinity 底板')], ['grid', _t('网格分隔板')]], inside)}</select></label></div>`;
    html += _t`<div class="row">${inside === 'gridfinity' && plates.length > 1 ? `<select data-k="baseplate">${opt(plates, p.baseplate || 'plain')}</select>` : ''}
      ${pieceAbove(p) ? '' : _t`<select data-k="roof" title="装在这一列最上面">${opt([...roofs.map((r) => [r, ROOF_DESC[r] || r + _t(' 顶盖')]), ['none', _t('无顶盖')]], p.roof)}</select>`}
      <select data-k="lock">${opt([['key', _t('旋钮 Key（拉手，转一下可锁）')], ['hidden', _t('隐藏钥匙（拔掉钥匙才锁住）')], ['none', _t('不装旋钮（门板孔空着，没法拉）')]], p.lock)}</select></div>
      <div class="row"><label><input type="checkbox" data-k="handle" ${p.handle ? 'checked' : ''}>顶部把手${p.handle && !handleFits(p) ? _t` <small class="hint">（${pieceAbove(p) ? (pieceAbove(p).type === 'roof' ? _t('上面是列顶盖') : _t('上面压着模块')) : _t('要装在 Grid 顶盖上')}，不装）</small>` : ''}</label>
      <label><input type="checkbox" data-k="label" ${p.label ? 'checked' : ''}>标签</label>
      <label><input type="checkbox" data-k="facade" ${p.facade ? 'checked' : ''}>门板</label>
      <label><input type="checkbox" data-k="open" ${p.open ? 'checked' : ''}>3D 里拉开（也可直接点门板）</label></div>
      <div class="sub"><b>抽屉内部件</b>${INNER.map(([k, t]) => `<label><input type="checkbox" data-inner="${k}" ${innerOn(p, k) ? 'checked' : ''}>${t}</label>`).join('')}</div>
      <div class="sub"><b>抽屉内分格</b>
        <p class="hint">${divSummary(p)}</p>
        <button data-a="divEdit">编辑分格（俯视）…</button></div>
      <div class="row"><button data-a="applyAll" title="把底板、顶盖、锁、内部件和分隔板设置复制到同系列同深度的所有抽屉">应用到同规格抽屉</button></div>`;
  } else if (p.type === 'sustainer') {
    const vs = [...new Set(find({ source: 'sustainer', kind: 'module', family: p.family, n: p.n, floors: p.floors }).map((m) => m.variant))];
    const filled = !!(p.sdiv && (p.sdiv.w || p.sdiv.d || p.sdiv.seal));
    const inside = /sealed/i.test(p.variant) || p.sdiv?.seal ? 'sealed' : /dividers/i.test(p.variant) || filled ? 'dividers' : p.baseplate ? 'gridfinity' : 'flat';
    const kinds = [['flat', _t('平底（空箱）')], ['gridfinity', _t('Gridfinity 底板')], ['dividers', _t('分隔式')], ...(vs.some((v) => /sealed/i.test(v)) ? [['sealed', _t('密封式')]] : [])];
    html += _t`<div class="row"><label>内部配置 <select data-inside>${opt(kinds, inside)}</select></label></div>`;
    html += _t`<div class="row">
      <label><input type="checkbox" data-k="facade" ${p.facade ? 'checked' : ''}>门板</label></div>
      <div class="sub"><b>翻盖箱（Sustainer）</b>
        <label>顶盖 <select data-k="lid">${opt([['hinge', _t('铰链翻盖（向上掀开）')], ['none', _t('不要盖（上面叠别的模块）')]], p.lid ?? 'hinge')}</select></label>
        ${find({ source: 'sustainer', kind: 'roof', family: FAM_BASE[p.family], n: p.n }).some((r) => /Whole/i.test(r.name)) ? _t`<label>盖板 <select data-k="roofMode">${opt([['whole', _t('整体')], ['split', _t('分体（两半 + 连接件）')]], p.roofMode)}</select></label>` : ''}
        <label><input type="checkbox" data-k="open" ${p.open ? 'checked' : ''}>3D 里打开翻盖（也可直接点盖子/搭扣）</label>
        <label><input type="checkbox" data-k="lock" ${p.lock !== false ? 'checked' : ''}>门板搭扣锁 ×${caseCount(FAM_BASE[p.family])}</label>
        <label><input type="checkbox" data-k="groof" ${p.groof !== false ? 'checked' : ''}>盖上叠 Grid 顶盖（Top Handle 装在它上面）</label>
        <label>盖上把手 <select data-k="chandle">${opt([['top', _t('Top Handle（同抽屉）')], ['heavy', _t('重型把手（另需 M6×50 ×2）')], ['none', _t('不要')]], p.chandle ?? 'top')}</select></label>
        <label><input type="checkbox" data-k="label" ${p.label !== false ? 'checked' : ''}>标签</label>
        <p class="hint">铰链（一对上铰链 + 一对下铰链 + 铰链销）随翻盖自动加入。</p></div>
      <div class="sub"><b>分隔板</b>
        <p class="hint">${divSummary(p)}${p.variant ? _t` · 当前模块：${esc(p.variant)}` : ''}</p>
        <button data-a="divEdit">编辑分格（俯视）…</button></div>`;
  } else if (find({ source: 'sustainer', kind: 'roof', family: p.family, n: p.n }).some((r) => /Whole/i.test(r.name))) {
    html += `<div class="row"><select data-k="roofMode">${opt([['whole', _t('整体顶盖')], ['split', _t('分体顶盖（两半 + 连接件）')]], p.roofMode)}</select></div>`;
  }
  html += _t('<div class="row"><button data-a="move">移动 (M)</button><button data-a="dup">复制 (D)</button><button data-a="del">删除</button></div>');
  host.innerHTML = html;
  host.querySelectorAll('[data-k]').forEach((el) => {
    el.onchange = () => {
      const k = el.dataset.k; p[k] = el.type === 'checkbox' ? el.checked : el.value;
      commit(); renderInspector();
    };
  });
  const insideEl = host.querySelector('[data-inside]');
  if (insideEl) insideEl.onchange = () => { setInside(p, insideEl.value); commit(); renderInspector(); };
  host.querySelectorAll('[data-sd]').forEach((el) => {
    el.onchange = () => { p.sdiv = { w: 0, d: 0, seal: 0, ...(p.sdiv || {}), [el.dataset.sd]: Math.max(0, Math.min(12, +el.value || 0)) }; commit(); renderInspector(); };
  });
  host.querySelectorAll('[data-inner]').forEach((el) => {
    el.onchange = () => { p.inner = { ...INNER_DEFAULT, ...(p.inner || {}), [el.dataset.inner]: el.checked }; commit(); renderInspector(); };
  });
  host.querySelectorAll('[data-div]').forEach((el) => {
    el.onchange = () => { const k = el.dataset.div; p.div = { h: 'none', across: 0, along: 0, ...(p.div || {}), [k]: k === 'h' ? el.value : Math.max(0, Math.min(8, +el.value || 0)) }; commit(); renderInspector(); };
  });
  const de = host.querySelector('[data-a=divEdit]'); if (de) de.onclick = () => openDivEditor(p.uid);
  const ap = host.querySelector('[data-a=applyAll]');
  if (ap) ap.onclick = () => {
    let n = 0;
    pieces.forEach((q) => { if (q !== p && q.type === 'drawer' && q.family === p.family && q.n === p.n) {
      Object.assign(q, { baseplate: p.baseplate, roof: p.roof, lock: p.lock, handle: p.handle, label: p.label, inner: { ...(p.inner || INNER_DEFAULT) }, div: { ...(p.div || {}) } });
      if (q.floors !== p.floors && q.div && q.div.h === (p.floors === 1 ? '34.5' : '82.5')) q.div.h = q.floors === 1 ? '34.5' : q.floors === 2 ? '82.5' : '20';
      n++; } });
    commit(); renderInspector(); $('#viewMsg').textContent = _t`已应用到 ${n} 个抽屉`;
  };
  host.querySelector('[data-a=move]').onclick = () => startPlacing(strip(p), p.uid);
  host.querySelector('[data-a=dup]').onclick = () => startPlacing(strip(p));
  host.querySelector('[data-a=del]').onclick = removeSelected;
}

/* ---------- export ---------- */
function bomRows() {
  return bom.list.map((r) => {
    const d = printDims(r.p.id), m = massG(r.p.id, r.qty, r.fil);
    return { group: _t(r.group), name: r.p.name, color: r.fil ? `${r.fil.name} ${r.fil.material || ''}`.trim() : '', qty: r.qty, path: r.p.id, mb: fmtMB(r.p.bytes),
      dims: d ? d.map((v) => v.toFixed(1)).join('x') : '', mass: m === null ? '' : m.toFixed(1), used: r.why.join(' | ') };
  });
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const csvCell = (v) => '"' + String(v).replace(/"/g, '""') + '"';
$('#btnCsv').onclick = () => {
  const head = [_t('分组'), _t('零件'), _t('颜色'), _t('数量'), _t('文件路径'), _t('文件大小MB'), _t('尺寸mm'), _t('估重g(合计)'), _t('用于')];
  const lines = [head.map(csvCell).join(',')].concat(bomRows().map((r) => [r.group, r.name, r.color, r.qty, r.path, r.mb, r.dims, r.mass, r.used].map(csvCell).join(',')));
  download(`${cabName || 'vault'}_BoM.csv`, '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
};
$('#btnCopy').onclick = async () => {
  const t = bom.list.map((r) => `${r.qty}\t${r.p.id}`).join('\n');
  try { await navigator.clipboard.writeText(t); $('#viewMsg').textContent = _t('已复制'); } catch { download('stl_paths.txt', t, 'text/plain'); }
};
$('#btnPrint').onclick = () => window.print();

/* ---------- save / load ---------- */
// plans and spool lists can come from other people (shared files): keep only well-formed values
const stripTags = (v) => (typeof v === 'string' ? v.replace(/[<>"]/g, '') : Array.isArray(v) ? v.map(stripTags)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, stripTags(x)])) : v);
const num = (v, d) => (v !== null && v !== '' && Number.isFinite(+v) ? +v : d);
const cleanFilaments = (list) => (Array.isArray(list) ? list : []).filter((f) => f && /^[\w-]+$/.test(f.id)).map((f) => ({
  ...f, name: String(f.name ?? ''), hex: /^#[0-9a-f]{6}$/i.test(f.hex) ? f.hex : '#888888',
  material: MATERIALS.includes(f.material) ? f.material : 'PETG', grams: num(f.grams, null),
}));
function cleanPlan(raw) {
  const s = stripTags(raw);
  const pieces_ = (Array.isArray(s.pieces) ? s.pieces : [])
    .filter((p) => p && ['drawer', 'sustainer', 'roof'].includes(p.type) && FAM_ORDER.includes(p.family) && Array.isArray(p.pos))
    .map((p, i) => ({ ...p, n: num(p.n, 5), floors: num(p.floors, 0), uid: num(p.uid, i + 1), pos: [0, 1, 2].map((k) => num(p.pos[k], 0)) }));
  const extras_ = (Array.isArray(s.extras) ? s.extras : []).filter((e) => e && typeof e.id === 'string')
    .map((e) => ({ id: e.id.replace(/\\/g, '/'), qty: Math.max(1, num(e.qty, 1)) }));
  let st = null;
  if (s.settings && typeof s.settings === 'object') {
    st = { ...s.settings };
    ['density', 'fill', 'price', 'uqV'].forEach((k) => { if (k in st) st[k] = num(st[k], settings[k]); });
    if ('bed' in st) st.bed = [0, 1, 2].map((k) => num(st.bed?.[k], settings.bed[k]));
    if ('printer' in st && st.printer !== 'custom' && !Object.prototype.hasOwnProperty.call(PRINTERS, st.printer)) st.printer = 'custom';
    st.uniQty = Object.fromEntries(Object.keys(DEFAULT_UNI_QTY).map((k) => [k, Math.max(0, num(st.uniQty?.[k], DEFAULT_UNI_QTY[k]))]));
  }
  return { ...s, name: String(s.name || ''), pieces: pieces_, extras: extras_, settings: st, filaments: cleanFilaments(raw.filaments) };
}
// a plan carries the spools its colour scheme uses, so it still looks the same after the spool list changes
const planFilaments = () => {
  const c = settings.colors || {};
  const ids = new Set([...Object.values(c.roles || {}), ...(c.cycle || []), ...pieces.map((p) => p.facadeColor)]);
  return filaments.filter((f) => ids.has(f.id)).map(({ id, name, hex, material }) => ({ id, name, hex, material }));
};
const project = () => ({ v: 2, name: cabName, pieces, extras, settings, filaments: planFilaments() });
// match the plan's spools to today's list: same id, else same colour and material, else add it back
function adoptFilaments(saved) {
  const map = {}; let added = 0;
  (saved || []).forEach((f) => {
    if (filById(f.id)) return;
    const same = filaments.find((x) => x.material === f.material && x.hex.toLowerCase() === f.hex.toLowerCase());
    if (same) map[f.id] = same.id; else { filaments.push({ ...f, grams: null }); added++; }
  });
  const to = (id) => map[id] || id;
  if (settings.colors) {
    const c = settings.colors;
    settings.colors = { ...c, roles: Object.fromEntries(Object.entries(c.roles || {}).map(([k, id]) => [k, to(id)])), cycle: c.cycle ? c.cycle.map(to) : null };
  }
  pieces.forEach((p) => { if (p.facadeColor) p.facadeColor = to(p.facadeColor); });
  if (added) { saveFilaments(); renderFilaments(); }
}
function restore(s) {
  if (s.v !== 2) { $('#viewMsg').textContent = _t('方案文件版本不对'); return; }
  s = cleanPlan(s);
  pieces = s.pieces; extras = s.extras; cabName = s.name;
  uidSeq = pieces.reduce((m, p) => Math.max(m, p.uid), 0) + 1;
  if (s.settings) {
    Object.assign(settings, { colors: null }, s.settings, { uniQty: { ...DEFAULT_UNI_QTY, ...(s.settings.uniQty || {}) } });
    // plans saved before v2 counted one stopper per drawer
    if ((s.settings.uqV || 0) < 2 && settings.uniQty['Runner Stopper'] === 1) settings.uniQty['Runner Stopper'] = 2;
    settings.uqV = 2;
  }
  if (!settings.printer) settings.printer = 'A1';
  adoptFilaments(s.filaments);
  renderRoles();
  $('#cabName').value = cabName; selectedUid = null; stopPlacing(); syncSettingsUI(); renderExtras(); commit(); fitView();
}
// typing a name is not an undo step, but the current state must know it
$('#cabName').oninput = (e) => { cabName = e.target.value; lastSnap = snapshot(); autosave(); };
async function refreshPlans() {
  try {
    const r = await (await fetch('/api/plans')).json();
    $('#planSel').innerHTML = _t('<option value="">载入已保存…</option>') + r.plans.map((p) =>
      _t`<option value="${esc(p.name)}">${esc(p.name)}（${new Date(p.mtime * 1000).toLocaleString()}）</option>`).join('');
  } catch { /* server without plans API */ }
}
$('#btnSave').onclick = async () => {
  if (!cabName.trim()) { $('#viewMsg').textContent = _t('请先在顶栏填写方案名称'); return; }
  const exists = [...$('#planSel').options].some((o) => o.value === cabName);
  if (exists && !confirm(_t`已有名为“${cabName}”的方案，覆盖吗？`)) return;
  try {
    const r = await fetch('/api/plans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project()) });
    const j = await r.json();
    $('#viewMsg').textContent = r.ok ? _t`已保存：${j.name}` : _t('保存失败：') + j.error;
    refreshPlans();
  } catch { $('#viewMsg').textContent = _t('保存失败（连不上服务）'); }
};
$('#planSel').onchange = async (e) => {
  const name = e.target.value; e.target.value = '';
  if (!name) return;
  try {
    const r = await fetch('/api/plans?name=' + encodeURIComponent(name));
    if (!r.ok) { $('#viewMsg').textContent = _t('读取失败'); return; }
    restore(await r.json()); $('#viewMsg').textContent = _t('已载入：') + name;
  } catch { $('#viewMsg').textContent = _t('读取失败'); }
};
$('#btnDelPlan').onclick = async () => {
  const exists = [...$('#planSel').options].some((o) => o.value === cabName);
  if (!exists) { $('#viewMsg').textContent = _t`没有名为“${cabName}”的已保存方案`; return; }
  if (!confirm(_t`删除已保存的方案“${cabName}”？（当前画面不受影响）`)) return;
  const r = await fetch('/api/plans?name=' + encodeURIComponent(cabName), { method: 'DELETE' });
  $('#viewMsg').textContent = r.ok ? _t('已删除') : _t('删除失败');
  refreshPlans();
};
// one-time migration: plans saved in this browser by the old version get a "load" entry
(() => { try { const s = localStorage.getItem('vault-planner-v2'); if (s && !localStorage.getItem('vault-planner-v2-migrated')) {
  const p = JSON.parse(s); p.name = (p.name || _t('浏览器旧方案'));
  fetch('/api/plans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) })
    .then((r) => { if (r.ok) { localStorage.setItem('vault-planner-v2-migrated', '1'); refreshPlans(); } });
} } catch { /* ignore */ } })();
$('#btnExportJson').onclick = () => download(`${cabName || 'vault'}.json`, JSON.stringify(project(), null, 2), 'application/json');
$('#btnImportJson').onclick = () => $('#fileJson').click();
async function importPlan(f) {
  try {
    const plan = JSON.parse(await f.text());
    if (plan?.v !== 2) { $('#viewMsg').textContent = _t('不是方案文件：') + f.name; return; }
    restore(plan); $('#viewMsg').textContent = _t('已导入：') + f.name;
  } catch { $('#viewMsg').textContent = _t('文件格式不对：') + f.name; }
}
$('#fileJson').onchange = async (e) => { const f = e.target.files[0]; if (f) await importPlan(f); e.target.value = ''; };
// drop an exported plan anywhere on the page to open it
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
let dragDepth = 0;   // dragenter/leave also fire when moving between elements
const dropHint = (n) => { dragDepth = Math.max(0, n); document.body.classList.toggle('dropping', dragDepth > 0); };
window.addEventListener('dragenter', (e) => { if (isFileDrag(e)) { e.preventDefault(); dropHint(dragDepth + 1); } });
window.addEventListener('dragover', (e) => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('dragleave', (e) => { if (isFileDrag(e)) dropHint(dragDepth - 1); });
window.addEventListener('drop', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); dropHint(0);
  const f = e.dataTransfer.files[0];
  if (f) importPlan(f);
});
$('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
$('#btnClear').onclick = () => { if (pieces.length) { pieces = []; selectedUid = null; commit(); } };

/* ---------- presets ---------- */
// column = [family, depth n, [units], roof?]; unit = ['d', floors, {opts}] drawer | ['s', floors, variant] fixed cell
const cells = (floors, across, along, h = floors === 2 ? '82.5' : '34.5', open = false) => ['d', floors, { baseplate: 'none', open, div: { h, across, along } }];
const PRESETS = [
  { id: 'desk3', name: _t('桌面小抽屉柜（M5，3 个 1F）'), cols: [['M', 5, [['d', 1], ['d', 1], ['d', 1]], true]] },
  { id: 'tool', name: _t('工具柜（M5 + L5，含钥匙锁）'), cols: [
    ['M', 5, [['d', 2, { lock: 'key' }], ['d', 2], ['d', 1], ['d', 1]], true],
    ['L', 5, [['d', 2], ['d', 2, { roof: 'Bowl' }]], true]] },
  { id: 'small', name: _t('小零件墙（S5 × 3 列，每列 4 个 1F）'), cols: [
    ['S', 5, [['d', 1], ['d', 1], ['d', 1], ['d', 1]], true],
    ['S', 5, [['d', 1], ['d', 1], ['d', 1], ['d', 1]], true],
    ['S', 5, [['d', 1], ['d', 1], ['d', 1], ['d', 1]], true]] },
  { id: 'mix', name: _t('混合柜（抽屉 + 固定格）'), cols: [
    ['L', 5, [['s', 1, 'Dividers'], ['s', 1, 'Dividers'], ['s', 2, 'Sealed'], ['d', 4]], true],
    ['M', 5, [['d', 1], ['d', 2], ['s', 1, '']], true]] },
  { id: 'deep', name: _t('深抽屉组（M7，2F + 4F）'), cols: [['M', 7, [['d', 4], ['d', 2], ['d', 2]], true]] },
  // bottom -> top: bottles, first aid, everyday medicine, prescription (hidden key, out of children's reach)
  { id: 'med', name: _t('家用药箱（M5，4 个抽屉，白 + 急救红）'), cols: [['M', 5, [
    ['d', 4], ['d', 2, { paint: '#c12e1f' }], ['d', 1], ['d', 1, { lock: 'hidden', paint: '#8e9089' }]], true]],
  colors: { name: _t('药箱：白色柜身 · 急救抽屉红色'), shell: '#f4f4f1', facade: '#f4f4f1', box: '#f4f4f1', roof: '#f4f4f1', small: '#c12e1f', inner: '#f4f4f1' } },
  // divider demos, bottom -> top: cells(drawer floors, across, along, height); no baseplate, the dividers use its holes
  // the seven inside configurations: four cases in the back row, three drawers pulled out in front (rows: z in the column)
  { id: 'seven', name: _t('七种内部配置（4 种翻盖箱 + 3 种抽屉）'), rows: [
    { z: -460, cols: [
      ['M', 5, [['s', 2, '', { open: true }]], false],
      ['M', 5, [['s', 1, '', { baseplate: true, open: true }]], false],
      ['L', 5, [['s', 1, 'Dividers', { sdiv: { w: 2, d: 2, seal: 0 }, open: true }]], false],
      ['L', 5, [['s', 1, 'Sealed', { sdiv: { w: 0, d: 0, seal: 1 }, open: true }]], false]] },
    { z: 0, cols: [
      ['M', 5, [['d', 1, { baseplate: 'none', open: true }]], false],
      ['M', 5, [['d', 1, { open: true }]], false],
      ['M', 5, [['d', 1, { baseplate: 'none', div: { h: '34.5', across: 1, along: 2 }, open: true }]], false]] }] },
  { id: 'divDesk', name: _t('分格示例：文具抽屉（M5，3 个 1F）'), cols: [['M', 5, [cells(1, 1, 2), cells(1, 1, 1), cells(1, 0, 3, '20', true)], true]] },
  { id: 'divParts', name: _t('分格示例：小零件（M5，6 / 8 / 10 格）'), cols: [['M', 5, [cells(1, 1, 4), cells(1, 1, 3), cells(1, 1, 2, '34.5', true)], true]] },
  { id: 'divTools', name: _t('分格示例：工具（M5，长条槽）'), cols: [['M', 5, [cells(2, 0, 2), cells(1, 1, 1), cells(1, 0, 4, '34.5', true)], true]] },
  { id: 'divTall', name: _t('分格示例：瓶罐线材（M5，2F 高隔板）'), cols: [['M', 5, [cells(2, 1, 1), cells(2, 0, 2, '82.5', true)], true]] },
];
// a preset names colours as hex; use whichever of the user's spools is closest
function nearestFil(hex) {
  const t = lab(hex);
  return filaments.reduce((best, f) => (!best || deltaE(lab(f.hex), t) < deltaE(lab(best.hex), t) ? f : best), null)?.id || null;
}
function buildPreset(spec) {
  const out = [];
  let uid = 1;
  (spec.rows || [{ z: 0, cols: spec.cols }]).forEach(({ z, cols }) => { let x = 0; cols.forEach(([fam, n, units, roof]) => {
    let y = 0;
    units.forEach(([t, fl, o, more]) => {
      const { paint, ...extra } = t === 'd' ? o || {} : {};
      const proto = t === 'd' ? { ...protoDrawer(fam, n, fl), ...extra, ...(paint && filaments.length ? { facadeColor: nearestFil(paint) } : {}) } : { ...protoSustainer(fam, n, fl, o || ''), ...more };
      out.push({ ...proto, uid: uid++, pos: [x, y, z] });
      y += fl * PITCH;
    });
    // drawers on top keep their own roof (the handle goes on it); the separate column roof is the Sustainer lid
    if (roof && units.at(-1)[0] === 's' && find({ source: 'sustainer', kind: 'roof', family: fam, n }).length) out.push({ ...protoRoof(fam, n), uid: uid++, pos: [x, y, z] });
    x += FAM_WIDTH[fam] + GAP;
  }); });
  return out;
}
$('#presetSel').innerHTML += PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
$('#presetSel').onchange = (e) => {
  const spec = PRESETS.find((p) => p.id === e.target.value);
  e.target.value = '';
  if (!spec) return;
  stopPlacing();
  pieces = buildPreset(spec);
  uidSeq = pieces.length + 1; selectedUid = null; cabName = spec.name.split(/[（(]/)[0].trim();
  $('#cabName').value = cabName;
  if (spec.colors && filaments.length) {
    const { name, ...want } = spec.colors;
    settings.colors = { name, roles: Object.fromEntries(Object.entries(want).map(([k, hex]) => [k, nearestFil(hex)])), cycle: null };
    renderRoles(); syncSettingsUI();
  }
  commit(); fitView();
};

/* ---------- extras tab ---------- */
function renderExtras() {
  const q = $('#extraSearch').value.trim().toLowerCase();
  const host = $('#extraResults'); host.innerHTML = '';
  if (q.length >= 2) {
    parts.filter((p) => (p.id + ' ' + p.name).toLowerCase().includes(q)).slice(0, 60).forEach((p) => {
      const d = document.createElement('div'); d.className = 'item';
      d.innerHTML = _t`<span class="t">${esc(p.name)}<div class="path hint">${esc(p.id)}</div></span><button class="sm">＋</button>`;
      d.querySelector('button').onclick = () => { const e = extras.find((x) => x.id === p.id); if (e) e.qty++; else extras.push({ id: p.id, qty: 1 }); renderExtras(); commit(); };
      host.append(d);
    });
  }
  const list = $('#extraList'); list.innerHTML = '';
  extras.forEach((e, i) => {
    const d = document.createElement('div'); d.className = 'item';
    d.innerHTML = _t`<span class="t">${esc(e.id)}</span><input type="number" min="1" value="${e.qty}"><button class="sm">删除</button>`;
    d.querySelector('input').onchange = (ev) => { e.qty = Math.max(1, +ev.target.value || 1); commit(); };
    d.querySelector('button').onclick = () => { extras.splice(i, 1); renderExtras(); commit(); };
    list.append(d);
  });
}
$('#extraSearch').oninput = renderExtras;

/* ---------- modifications kit (Modifications PDF): base + wheels, feet, backbones, handles, pegboard ---------- */
function modKit() {
  const F = $('#modFam').value, n = +$('#modN').value, out = [], miss = [];
  const put = (p, qty, what) => { if (!qty) return; if (p) out.push([p.id, qty]); else miss.push(what); };
  const num = (id) => Math.max(0, +$(id).value || 0);
  if ($('#modBase').checked) {
    const whole = mod(new RegExp(`^${F}${n} Base( Whole)?$`, 'i'), 'Base');
    const split = $('#modSplit').checked && mod(new RegExp(`^${F}${n} Base Part 1`, 'i'), 'Base');
    if (split) { put(split, 1); put(mod(new RegExp(`^${F}${n} Base Part 2`, 'i'), 'Base'), 1, `${F}${n} Base Part 2`); put(mod(/^Base Connector/i, 'Base'), 1, 'Base Connector'); }
    else put(whole, 1, `${F}${n} Base`);
    put(mod(new RegExp(`^${F} Feet`, 'i'), 'Feet'), 1, `${F} Feet`);
    ['Disk', 'Bushing', 'Cover', 'Tyre'].forEach((w) => put(mod(new RegExp(`^${w}`, 'i'), 'Wheels'), 2, w));
    put(mod(/^Jig/i, 'Wheels'), 1, 'Jig');
  }
  put(mod(new RegExp(`^${F}1F Backbone`, 'i'), 'Backbone'), num('#modBb1'), `${F}1F Backbone`);
  put(mod(new RegExp(`^${F}2F Backbone`, 'i'), 'Backbone'), num('#modBb2'), `${F}2F Backbone`);
  put(mod(/^Connector for Modules 1F/i, 'Backbone'), num('#modCn1'), 'Connector for Modules 1F');
  put(mod(/^Connector for Modules 2F/i, 'Backbone'), num('#modCn2'), 'Connector for Modules 2F');
  if ($('#modPull').checked) {
    put(mod(new RegExp(`^${F} Pull-out Handle$`, 'i'), 'Pull-out Handle'), 1, `${F} Pull-out Handle`);
    put(mod(new RegExp(`^${F} Pull-out Handle Lock$`, 'i'), 'Backbone'), 1, `${F} Pull-out Handle Lock`);
    if (F === 'S') put(mod(/^S Pull-out Handle Lock Part 2/i, 'Backbone'), 1, 'S Pull-out Handle Lock Part 2');
    put(mod(/^Handle Lock Knob Part 1/i, 'Backbone'), 2, 'Handle Lock Knob Part 1');
    put(mod(/^Handle Lock Knob Part 2/i, 'Backbone'), 2, 'Handle Lock Knob Part 2');
  }
  if ($('#modStat').checked) put(mod(new RegExp(`^${F} Stationary Handle`, 'i'), 'Stationary Handle'), 1, `${F} Stationary Handle`);
  const pg = $('#modPeg').value;
  if (pg !== 'none') {
    const pick = (fl) => parts.find((p) => p.source === 'mod' && p.id.includes(pg === 'ikea' ? 'IKEA Skadis' : 'USSA Pegboard') && p.name === `${F}${fl}`);
    put(pick('1F'), num('#modPeg1'), _t`${F}1F 洞洞板挂件`); put(pick('2F'), num('#modPeg2'), _t`${F}2F 洞洞板挂件`);
  }
  out.forEach(([id, qty]) => { const e = extras.find((x) => x.id === id); if (e) e.qty += qty; else extras.push({ id, qty }); });
  renderExtras(); commit();
  $('#modMsg').textContent = _t`已加入 ${out.length} 种零件到下面的列表${miss.length ? _t`；没找到：${miss.join(_t('、'))}` : ''}`;
}
if ($('#modAdd')) $('#modAdd').onclick = modKit;

/* ---------- settings ---------- */
function syncSettingsUI() {
  if ($('#setWasd')) $('#setWasd').checked = settings.wasd !== false;
  $('#setPrinter').value = PRINTERS[settings.printer] ? settings.printer : 'custom';
  if ($('#setSlinger')) { $('#setSlinger').checked = !!settings.slinger; $('#rowSlinger').hidden = !!PRINTERS[settings.printer]; }
  $('#setDensity').value = settings.density; $('#setFill').value = settings.fill; $('#setPrice').value = settings.price;
  [$('#setBedX'), $('#setBedY'), $('#setBedZ')].forEach((el, i) => { el.value = settings.bed[i]; });
  const host = $('#uniQty'); host.innerHTML = '';
  Object.keys(DEFAULT_UNI_QTY).forEach((k) => {
    const l = document.createElement('label'); l.innerHTML = `${k} <input type="number" min="0" value="${settings.uniQty[k]}">`;
    l.querySelector('input').onchange = (e) => { settings.uniQty[k] = Math.max(0, +e.target.value || 0); changed(); };
    host.append(l);
  });
}
[['#setDensity', (v) => (settings.density = v)], ['#setFill', (v) => (settings.fill = v)], ['#setPrice', (v) => (settings.price = v)],
  ['#setBedX', (v) => (settings.bed[0] = v)], ['#setBedY', (v) => (settings.bed[1] = v)], ['#setBedZ', (v) => (settings.bed[2] = v)]]
  .forEach(([s, fn]) => { $(s).onchange = (e) => { const v = +e.target.value; if (s.startsWith('#setBed')) { if (v >= 50 && v <= 2000) { fn(Math.round(v)); settings.printer = 'custom'; rememberPrinter(); } syncSettingsUI(); } else if (v > 0) fn(v); changed(); }; });
$('#setPrinter').innerHTML = PRINTER_GROUPS.map(([brand, list]) => `<optgroup label="${brand}">${Object.keys(list).map((k) => `<option value="${k}">${PRINTERS[k].full}（${PRINTERS[k].bed.join('×')}）</option>`).join('')}</optgroup>`).join('')
  + `<option value="custom">${_t('自定义尺寸')}</option>`;
function rememberPrinter() {
  try { localStorage.setItem('vault-printer', JSON.stringify({ printer: settings.printer, bed: settings.bed, slinger: !!settings.slinger })); } catch { /* ignore */ }
}
if ($('#setWasd')) { $('#setWasd').checked = settings.wasd !== false; $('#setWasd').onchange = (e) => { settings.wasd = e.target.checked; changed(); }; }
$('#setPrinter').onchange = (e) => {
  settings.printer = e.target.value;
  if (PRINTERS[settings.printer]) settings.bed = [...PRINTERS[settings.printer].bed];
  rememberPrinter(); syncSettingsUI(); changed();
};
if ($('#setSlinger')) $('#setSlinger').onchange = (e) => { settings.slinger = e.target.checked; rememberPrinter(); changed(); };
try {                                     // the printer belongs to this browser; older versions stored only the key
  const raw = localStorage.getItem('vault-printer');
  const pr = raw && raw.startsWith('{') ? JSON.parse(raw) : { printer: raw };
  if (PRINTERS[pr.printer]) { settings.printer = pr.printer; settings.bed = [...PRINTERS[pr.printer].bed]; }
  else if (pr.printer === 'custom' && pr.bed?.length === 3 && pr.bed.every((v) => v >= 50 && v <= 2000)) Object.assign(settings, { printer: 'custom', bed: [...pr.bed], slinger: !!pr.slinger });
} catch { /* ignore */ }

/* ---------- filaments tab ---------- */
let saveFilTimer = null;
function saveFilaments() {
  clearTimeout(saveFilTimer);
  saveFilTimer = setTimeout(() => fetch('/api/filaments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filaments }) })
    .then((r) => { if (!r.ok) $('#viewMsg').textContent = _t('耗材保存失败'); }), 400);
}
const newId = () => 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function addFilament(name, hex) { filaments.push({ id: newId(), name, hex, material: 'PETG', grams: 1000 }); saveFilaments(); renderFilaments(); changed(); }
function renderFilaments() {
  const host = $('#filList'); host.innerHTML = '';
  if (!filaments.length) host.innerHTML = _t('<p class="hint">还没有耗材。用下面的“快速添加”选颜色，或点“自定义”。</p>');
  filaments.forEach((f, i) => {
    const d = document.createElement('div'); d.className = 'fil';
    d.innerHTML = _t`<input type="color" value="${f.hex}" title="颜色"><input class="nm" value="${esc(f.name)}" title="名称">
      <select title="材料">${opt(MATERIALS.map((m) => [m, m]), f.material)}</select>
      <input type="number" min="0" step="50" value="${f.grams ?? ''}" placeholder="剩余 g" title="剩余克数（可不填）"><button class="sm" title="删除">✕</button>`;
    const [col, nm, mat, gr] = d.querySelectorAll('input, select');
    col.oninput = () => { f.hex = col.value; saveFilaments(); changed(); renderRoles(); };
    nm.onchange = () => { f.name = nm.value.trim() || f.name; saveFilaments(); changed(); renderRoles(); };
    mat.onchange = () => { f.material = mat.value; saveFilaments(); changed(); };
    gr.onchange = () => { f.grams = gr.value === '' ? null : Math.max(0, +gr.value); saveFilaments(); changed(); };
    d.querySelector('button').onclick = () => { filaments.splice(i, 1); saveFilaments(); renderFilaments(); changed(); };
    host.append(d);
  });
  renderRoles();
}
$('#filQuick').innerHTML = _t('<option value="">快速添加颜色…</option>') + SWATCHES.map(([n, h]) => `<option value="${h}">${n}</option>`).join('');
$('#filQuick').onchange = (e) => { const h = e.target.value; e.target.value = ''; if (h) addFilament('PETG ' + SWATCHES.find((x) => x[1] === h)[0], h); };
$('#filAdd').onclick = () => addFilament(_t('新耗材'), '#888888');

function roleNeed() {                         // grams per colour role in the current BoM
  const need = {};
  buildBom().list.forEach((r) => { const k = GROUP_ROLE[r.group] || 'small'; need[k] = (need[k] || 0) + (massG(r.p.id, r.qty) || 0); });
  return need;
}
const swatch = (f, title = '') => (f ? `<span class="sw" style="background:${f.hex}" title="${esc(title + f.name)}"></span>` : _t('<span class="sw" title="未指定"></span>'));
$('#btnGen').onclick = () => {
  const host = $('#schemes');
  if (filaments.length < 1) { host.innerHTML = _t('<p class="warn">先添加至少 2 种耗材。</p>'); return; }
  if (!pieces.length) host.innerHTML = _t('<p class="hint">柜子还是空的，用量按 0 计算；搭好后再生成会检查耗材够不够。</p>');
  else host.innerHTML = '';
  const list = generateSchemes(filaments, roleNeed(), 6);
  list.forEach((c) => {
    const d = document.createElement('div'); d.className = 'scheme';
    const roles = ROLES.filter((r) => r.k !== 'inner').map((r) => r.k === 'facade' && c.cycle
      ? `<span class="rl">${r.label}</span>${c.cycle.map((id) => swatch(filById(id))).join('')}`
      : `<span class="rl">${r.label}</span>${swatch(filById(c.roles[r.k]), r.label + _t('：'))}`).join('');
    const use = Object.entries(c.use).filter(([, g]) => g > 0.5).map(([id, g]) => `${esc(filById(id).name)} ${g.toFixed(0)} g`).join(' · ');
    d.innerHTML = _t`<div class="hd"><span class="tag">${c.tag}</span><b>${esc(c.name)}</b><button class="sm primary">应用</button></div>
      <div class="roles">${roles}</div>
      <div class="hint">${use || _t('用量：搭好柜子后显示')}</div>
      ${c.short.length ? _t`<div class="bad">不够：${c.short.map((x) => _t`${esc(filById(x.id).name)} 差 ${x.g.toFixed(0)} g`).join(_t('，'))}</div>` : ''}`;
    d.querySelector('button').onclick = () => {
      settings.colors = { name: c.name, roles: { ...c.roles }, cycle: c.cycle ? [...c.cycle] : null };
      commit(); renderRoles();
      host.querySelectorAll('.scheme').forEach((x) => x.classList.toggle('on', x === d));
      $('#viewMsg').textContent = _t('已应用配色：') + c.name;
    };
    host.append(d);
  });
  if (!list.length) host.innerHTML += _t('<p class="hint">没有可用的组合。</p>');
};
$('#btnNoColors').onclick = () => { settings.colors = null; commit(); renderRoles(); };
function renderRoles() {
  const host = $('#roleEdit'); host.innerHTML = '';
  if (!filaments.length) return;
  const c = settings.colors || { roles: {}, cycle: null };
  ROLES.forEach((r) => {
    const l = document.createElement('label');
    if (r.k === 'facade' && c.cycle) {
      l.innerHTML = _t`${r.label} <span>按层轮换 ${c.cycle.map((id) => swatch(filById(id))).join('')} <button class="sm">改成单色</button></span>`;
      l.querySelector('button').onclick = () => { c.cycle = null; settings.colors = c; commit(); renderRoles(); };
    } else {
      l.innerHTML = `<span>${r.label}${r.hint ? ` <small class="hint">${r.hint}</small>` : ''}</span><select>${opt([['', '—'], ...filaments.map((f) => [f.id, f.name])], c.roles[r.k] || '')}</select>`;
      l.querySelector('select').onchange = (e) => { c.roles[r.k] = e.target.value || null; settings.colors = c; commit(); };
    }
    host.append(l);
  });
}

/* ---------- print plates ---------- */
async function showPlates(focus = null) {
  if (!bom.list.length) { $('#viewMsg').textContent = _t('清单是空的'); return; }
  const ids = [...new Set(bom.list.map((r) => r.p.id))];
  let n = 0;
  $('#viewMsg').textContent = _t`正在准备打印平台预览 0/${ids.length}…`;
  const tick = () => { $('#viewMsg').textContent = _t`正在准备打印平台预览 ${++n}/${ids.length}…`; };
  await Promise.all(ids.map((id) => (meshCache[id] && meshCache[id].geo ? tick() : loadMesh(id).then(tick))));
  $('#viewMsg').textContent = '';
  const roleLabel = (g) => (ROLES.find((x) => x.k === (GROUP_ROLE[g] || 'small')) || {}).label || g;
  const rows = bom.list.map((r) => ({ id: r.p.id, name: r.p.name, qty: r.qty, fil: r.fil ? r.fil.name : '', role: roleLabel(r.group), hex: r.fil ? r.fil.hex : null, fi: r.fil ? filaments.indexOf(r.fil) : null, g: massG(r.p.id, 1, r.fil) || 0, mb: fmtMB(r.p.bytes) }));
  openPlates({
    rows, bed: settings.bed, printer: printerName(), printerKey: settings.printer, focus, title: cabName || 'vault',
    filaments: filaments.map((f) => ({ name: f.name, hex: f.hex, material: f.material })),
    getDims: printDims, getGeo: (id) => (meshCache[id] && meshCache[id].geo) || null, getMeta: (id) => (meshCache[id] && meshCache[id].meta) || null,
    slinger: isSlinger(),
  });
  const hd = document.querySelector('#plateModal .mhd');
  if (hd && !hd.querySelector('[data-a=manual]')) {
    const b = document.createElement('button'); b.dataset.a = 'manual'; b.textContent = _t('下载装配说明 PDF'); b.title = _t('像宜家说明书一样，一步一图');
    b.onclick = () => downloadManual(b); hd.insertBefore(b, hd.querySelector('[data-a="3mf"]'));
  }
}
$('#btnPlates').onclick = () => showPlates();

/* ---------- assembly manual (PDF) ---------- */
async function downloadManual(btn) {
  const old = btn.textContent; btn.disabled = true;
  try {
    btn.textContent = _t('正在载入模型…');
    // build every piece once so all the files it uses start loading, then wait for them
    pieces.forEach((p) => pieceObject({ ...p, uid: -1 }));
    bom.list.forEach((r) => { if (!meshCache[r.p.id]) loadMesh(r.p.id); });
    for (let t = 0; t < 240 && Object.values(meshCache).some((v) => v === 'loading'); t++) await new Promise((r) => setTimeout(r, 500));
    const rowsOf = (p) => { const save = pieces; try { pieces = [JSON.parse(JSON.stringify(p))]; return buildBom().list; } finally { pieces = save; } };
    const hw = {};
    const addHw = (k, n) => { hw[k] = (hw[k] || 0) + n; };
    pieces.forEach((p) => {
      if (p.type === 'drawer') { addHw(_t('M4×14 螺丝'), p.floors === 1 ? 4 : 6); if (/heav|heaw/i.test(p.roof || '') && !pieceAbove(p)) addHw(_t('M6×50 螺丝'), 2); }
      if (p.type === 'sustainer') {
        // Required Hardware - Sustainers (an L case with 2 locks): M4×10 ×8 bottom hinges, M4×14 ×16 = top hinges 8 + 4 per lock, M4×20 ×7 facade
        const hinged = (p.lid ?? 'hinge') === 'hinge', locks = p.facade && p.lock !== false ? caseCount(FAM_BASE[p.family]) : 0;
        if (hinged) addHw(_t('M4×10 螺丝'), 8);
        if (hinged || locks) addHw(_t('M4×14 螺丝'), (hinged ? 8 : 0) + 4 * locks);
        if (p.facade) addHw(_t('M4×20 螺丝'), 7);
        if (hinged && p.chandle === 'heavy' && handleFits(p)) addHw(_t('M6×50 螺丝'), 2);
      }
    });
    const ctx = {
      title: cabName || 'Vault', pieces: JSON.parse(JSON.stringify(pieces.map((p) => (handleFits(p) ? p : { ...p, handle: false, chandle: 'none' })))),
      pieceObject: (p) => pieceObject(p), pieceLabel, rowsOf,
      getGeo: (id) => (meshCache[id] && meshCache[id].geo) || null,
      drawerParts: (p) => ({ ...drawerParts(p), module: moduleFor(p) }), caseParts, uni,
      drawerRoof: (p) => find({ source: 'drawer', kind: 'roof', family: p.family, n: p.n }).find((r) => (r.variant || '').toLowerCase() === String(p.roof).toLowerCase()) || null,
      bom: bom.list.map((r) => ({ id: r.p.id, name: r.p.name, qty: r.qty, hex: r.fil ? r.fil.hex : null })),
      kg: bom.list.reduce((s, r) => s + (massG(r.p.id, r.qty, r.fil) || 0), 0) / 1000,
      hardware: Object.entries(hw).map(([name, n]) => ({ name, n })),
    };
    // the manual's pieces are copies: they must not see the live ones as neighbours
    const blob = await makeManual(ctx, (m) => { btn.textContent = m; });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = _t`${cabName || 'vault'} 装配说明.pdf`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    btn.textContent = _t`已生成 ${(blob.size / 1048576).toFixed(1)} MB`;
  } catch (e) { console.error(e); alert(_t('生成失败：') + e.message); }
  setTimeout(() => { btn.disabled = false; btn.textContent = old; }, 3000);
  rebuild();
}

/* ---------- background preview progress ---------- */
async function pollProgress() {
  try {
    const r = await (await fetch('/api/progress')).json();
    const el = $('#prog');
    if (!r.prebuild && !r.running.length) el.textContent = '';   // previews are made when first needed
    else if (!r.prebuild) { el.textContent = _t`正在生成模型预览：${r.running.slice(0, 2).join(_t('、'))}`; }
    else if (r.done < r.total) { el.textContent = _t`正在生成模型预览 ${r.done}/${r.total}${r.running.length ? _t('：') + r.running.slice(0, 2).join(_t('、')) : ''}`; setTimeout(pollProgress, 4000); }
    else el.textContent = _t`模型预览已全部就绪（${r.total}）`;
    if (!r.prebuild) setTimeout(pollProgress, 3000);
  } catch { /* ignore */ }
}
$('#chkDims').onchange = (e) => { showDims = e.target.checked; rebuild(); };
$('#chkBed').onchange = (e) => { showBed = e.target.checked; rebuild(); };
$('#chkExplode').onchange = (e) => { exploded = e.target.checked; rebuild(); };
$('#chkStudio').checked = studio;
$('#chkStudio').onchange = (e) => { studio = e.target.checked; localStorage.setItem('vault-studio', studio ? '1' : '0'); view.classList.toggle('studio', studio); applyLook(); rebuild(); };
view.classList.toggle('studio', studio);
document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + b.dataset.tab));
});

/* ---------- main ---------- */
// the working design survives a reload (this browser only); "save" still writes it to the server
const AUTOSAVE = 'vault-autosave';
let autosaveOn = false;   // off until the previous session has been restored
function autosave() {
  if (!autosaveOn) return;
  try { localStorage.setItem(AUTOSAVE, JSON.stringify(project())); } catch { /* storage full or blocked */ }
}
function restoreAutosave() {
  try {
    const s = JSON.parse(localStorage.getItem(AUTOSAVE));
    if (s?.v === 2) {
      delete s.filaments;   // the server's spool list wins: don't bring back spools deleted since
      restore(s); undoStack.length = 0;
    }
  } catch { /* nothing usable saved */ }
  autosaveOn = true;
}
function changed() {
  autosave();
  const ids = renderBom();
  ensureStats(ids);
  renderInspector();
  rebuild();
}
(async function init() {
  translatePage();
  $('#cabName').value = cabName;
  $('#setLang').value = LANG; $('#setLang').onchange = (e) => setLang(e.target.value);
  const setup = await (await fetch('/api/setup')).json();
  if (!setup.ready) { showSetup(setup); return; }
  if (setup.canChoose) { $('#btnFolder').hidden = false; $('#btnFolder').onclick = () => showSetup(setup); }
  const cat = await (await fetch('/api/catalog')).json();
  parts = cat.parts; meshVersion = cat.meshVersion || '';
  try { const f = await (await fetch('/api/filaments')).json(); filaments = cleanFilaments(f.filaments); } catch { filaments = []; }
  setupPaletteSelectors(); renderPalette(); syncSettingsUI(); renderExtras(); renderFilaments(); changed(); resize(); restoreAutosave(); refreshPlans(); pollProgress();
  window.__vab = { pieceObject, holeCache, facadeHole, pieces: () => pieces, startPlacing, protoDrawer, protoSustainer, protoRoof, placeHere, camera, ghost: () => ({ ghostPos, ghostOk }), meshCache, dimsOf, setPointer: (x, y) => { pointer = { x, y }; refreshGhost(); }, toScreen };
})();
