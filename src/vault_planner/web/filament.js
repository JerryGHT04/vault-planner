import { t as _t } from './i18n.js';
/* Filament inventory + automatic colour schemes. */

export const DENSITY = { PLA: 1.24, 'PLA Matte': 1.31, 'PLA Silk': 1.32, PETG: 1.27, ABS: 1.04, ASA: 1.07, TPU: 1.21, 'PLA-CF': 1.22 };
export const MATERIALS = Object.keys(DENSITY);

// quick-add swatches (colours are approximate; edit them to match your spool)
export const SWATCHES = [
  [_t('黑'), '#1b1b1d'], [_t('白'), '#f4f4f1'], [_t('灰'), '#8e9089'], [_t('深灰'), '#4b4d50'], [_t('银'), '#a6a9aa'],
  [_t('红'), '#c12e1f'], [_t('砖红'), '#9c3b36'], [_t('橙'), '#ff6a13'], [_t('黄'), '#f4d02a'], [_t('绿'), '#00ae42'], [_t('橄榄绿'), '#6b7b3a'],
  [_t('蓝'), '#0a2989'], [_t('天蓝'), '#0086d6'], [_t('青'), '#1fb5ad'], [_t('紫'), '#5e43b7'], [_t('粉'), '#f55a74'],
  [_t('棕'), '#9d432c'], [_t('米色'), '#e8d8c3'], [_t('金'), '#e4bd68'],
];

// colour roles of a Vault cabinet; group names come from buildBom()
export const ROLES = [
  { k: 'shell', label: _t('外壳模块'), hint: _t('用量最大，决定整体色调') },
  { k: 'facade', label: _t('门板'), hint: _t('正面最显眼') },
  { k: 'box', label: _t('抽屉盒 / 底板'), hint: _t('拉开才看见') },
  { k: 'roof', label: _t('顶盖'), hint: '' },
  { k: 'small', label: _t('把手 / 标签 / 锁'), hint: _t('点缀色') },
  { k: 'inner', label: _t('导轨 / 滑块'), hint: _t('藏在里面，看不见') },
];
export const GROUP_ROLE = { '外壳模块': 'shell', '抽屉盒': 'box', '底板': 'box', '顶盖': 'roof', '门板': 'facade', '分隔板': 'box', '铰链/锁': 'small', '改装件': 'small', '导轨/滑块': 'inner', '锁/把手/小件': 'small', '额外零件': 'small' };

/* ---- colour maths (sRGB -> CIELAB, D65) ---- */
function hexRgb(hex) {
  const h = String(hex || '#888').replace('#', '');
  const v = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
export function lab(hex) {
  const lin = hexRgb(hex).map((c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const [r, g, b] = lin;
  const xyz = [(0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, 0.2126 * r + 0.7152 * g + 0.0722 * b, (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883];
  const f = xyz.map((t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116));
  const L = 116 * f[1] - 16, A = 500 * (f[0] - f[1]), B = 200 * (f[1] - f[2]);
  return { L, a: A, b: B, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}
export const deltaE = (p, q) => Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
const hueDiff = (p, q) => { const d = Math.abs(p.h - q.h) % 360; return d > 180 ? 360 - d : d; };
const NEUTRAL_C = 14;
export const isNeutral = (hex) => lab(hex).C < NEUTRAL_C;
export const textOn = (hex) => (lab(hex).L > 60 ? '#111' : '#fff');

/* ---- scheme generator ----
   fils: [{id, name, hex, material, grams|null}]   need: {role: grams}
   returns up to n schemes: {name, tag, roles:{role: id}, cycle:[ids]|null, use:{id: g}, short:[{id, g}], score} */
export function generateSchemes(fils, need, n = 6) {
  const F = fils.filter((f) => f && f.hex);
  if (!F.length) return [];
  const L = Object.fromEntries(F.map((f) => [f.id, lab(f.hex)]));
  const neutral = (id) => L[id].C < NEUTRAL_C;
  const byId = Object.fromEntries(F.map((f) => [f.id, f]));
  const N = (r) => need[r] || 0;

  function usage(roles, cycle) {
    const use = {};
    const add = (id, g) => { if (id) use[id] = (use[id] || 0) + g; };
    Object.keys(need).forEach((r) => {
      if (r === 'facade' && cycle && cycle.length) cycle.forEach((id) => add(id, N(r) / cycle.length));
      else add(roles[r], N(r));
    });
    const short = Object.entries(use).filter(([id, g]) => byId[id].grams != null && byId[id].grams !== '' && g > +byId[id].grams)
      .map(([id, g]) => ({ id, g: g - +byId[id].grams }));
    return { use, short };
  }

  function score(s, f, m, b, r) {
    const ls = L[s], lf = L[f], lm = L[m];
    let sc = 0;
    const cf = deltaE(ls, lf);
    sc -= Math.abs(cf - 45) / 2.5;                              // shell vs facade: clear but not shouting
    if (cf < 15) sc -= 30;
    const ns = neutral(s), nf = neutral(f);
    if (!ns && !nf) {
      const dh = hueDiff(ls, lf);
      if (dh < 30) sc += 4; else if (dh > 150) sc += 6; else if (dh > 90) sc += 2; else sc -= 6;
      if (ls.C > 50 && lf.C > 50) sc -= 4;
    }
    if (ns && !nf) sc += 5;                                      // neutral body + colour front: classic
    if (!ns && nf) sc += 2;
    const am = deltaE(lm, lf);                                  // handles / labels sit on the facade
    sc += am < 15 ? -8 : Math.min(am, 50) / 10;
    if (m === s) sc += 1;
    sc += b === s ? 3 : neutral(b) ? 2 : 0;
    sc += r === s ? 2 : r === f ? 1 : 0;
    const distinct = new Set([s, f, m, b, r]).size;
    sc -= Math.max(0, distinct - 2) * 2;
    return sc;
  }

  const out = [];
  const ids = F.map((f) => f.id);
  for (const s of ids) for (const f of ids) {
    if (f === s && ids.length > 1) continue;
    const boxes = [...new Set([s, f, ...ids.filter(neutral)])];
    for (const m of ids) for (const b of boxes) for (const r of [s, f]) {
      const roles = { shell: s, facade: f, small: m, box: b, roof: r, inner: s };
      const { use, short } = usage(roles, null);
      let sc = score(s, f, m, b, r) - short.reduce((a, x) => a + x.g, 0) / 1000 * 40;
      if (byId[s].grams != null && byId[s].grams !== '' && +byId[s].grams >= use[s]) sc += 2;
      out.push({ roles, cycle: null, use, short, score: sc });
    }
  }
  out.sort((a, b) => b.score - a.score);
  const picked = [], pairs = new Set(), shells = {};
  for (const c of out) {
    const k = c.roles.shell + '|' + c.roles.facade;
    if (pairs.has(k) || (shells[c.roles.shell] || 0) >= 2) continue;
    pairs.add(k); shells[c.roles.shell] = (shells[c.roles.shell] || 0) + 1;
    picked.push(c);
    if (picked.length >= n) break;
  }
  // rainbow facades: one colour per floor level, when there are enough colourful spools
  const colourful = ids.filter((id) => !neutral(id)).sort((a, b) => L[a].h - L[b].h);
  if (colourful.length >= 3) {
    const base = picked.find((c) => neutral(c.roles.shell)) || picked[0];
    const shell = neutral(base.roles.shell) ? base.roles.shell : (ids.filter(neutral)[0] || base.roles.shell);
    const roles = { ...base.roles, shell, facade: colourful[0], box: shell, roof: shell, inner: shell, small: shell };
    const cycle = colourful.slice(0, 6);
    const { use, short } = usage(roles, cycle);
    picked.splice(Math.min(2, picked.length), 0, { roles, cycle, use, short, score: 0, rainbow: true });
  }
  return picked.slice(0, n).map((c) => ({ ...c, ...describe(c, byId, L, neutral) }));
}

function describe(c, byId, L, neutral) {
  const s = byId[c.roles.shell], f = byId[c.roles.facade];
  if (c.cycle) return { tag: _t('彩虹门板'), name: _t`${s.name}外壳 · 门板按层 ${c.cycle.length} 色轮换` };
  let tag;
  if (neutral(s.id) && neutral(f.id)) tag = _t('黑白灰');
  else if (neutral(s.id)) tag = _t('经典');
  else if (neutral(f.id)) tag = _t('彩色机身');
  else { const d = hueDiff(L[s.id], L[f.id]); tag = d > 150 ? _t('撞色') : d < 30 ? _t('同色系') : _t('对比'); }
  return { tag, name: _t`${s.name}外壳 · ${f.name}门板` };
}
