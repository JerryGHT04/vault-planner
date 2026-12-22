// Same rules as ../../catalog.py: the parts catalog comes from file paths alone.
const FAMILY_RE = /^\d+\.\s*(S|M|L²|L|XL²|XL)\s+Families$/;
const FAMILY_KEY = { S: 'S', M: 'M', L: 'L', 'L²': 'L2', XL: 'XL', 'XL²': 'XL2' };
const WIDTH_RE = /^(S|M|L|XL)(\d)(²?)$/;
const FLOORS_RE = /(?<![0-9])([124])\s*F(?![a-z])/i;
const KIND_BY_FOLDER = { Boxes: 'box', 'Gridfinity Baseplate': 'baseplate', Modules: 'module', Roofs: 'roof', Roof: 'roof', Facades: 'facade' };

const clean = (s) => s.replace(/\s+/g, ' ').trim();
const stemOf = (fn) => fn.replace(/(?!^)\.[^.]*$/, '');

function classify(parts) {
  const stem = clean(stemOf(parts[parts.length - 1]));
  const top = parts[0];
  const d = { name: stem, source: top.endsWith('DRAWERS') ? 'drawer' : top.endsWith('SUSTAINERS') ? 'sustainer' : 'root', family: null, n: null, kind: 'other' };
  for (const p of parts.slice(1, -1)) {
    let m = FAMILY_RE.exec(p);
    if (m) { d.family = FAMILY_KEY[m[1]]; continue; }
    m = WIDTH_RE.exec(p);
    if (m) { d.n = +m[2]; if (m[3]) d.family = d.family || FAMILY_KEY[m[1] + '²']; continue; }
    if (p in KIND_BY_FOLDER) d.kind = KIND_BY_FOLDER[p];
  }
  if (parts.length >= 3 && parts[1].startsWith('07.')) {
    const sub = parts.length > 3 ? parts[2] : '';
    Object.assign(d, { source: 'universal', family: null, kind: 'universal', group: clean(sub) || stem });
  }
  if (d.source === 'sustainer' && parts.length >= 3 && parts[1].startsWith('05.') && parts[1].includes('Universal')) {
    Object.assign(d, { source: 'suni', family: null, n: null, kind: 'universal', group: parts.length > 3 ? clean(parts[2]) : stem });
  }
  if (top.endsWith('MODIFICATIONS')) Object.assign(d, { source: 'mod', family: null, n: null, kind: 'mod', group: parts.length > 2 ? clean(parts[1]) : stem });
  if (d.kind === 'other' && stem.includes('Module')) d.kind = 'module';
  if (d.kind === 'other' && stem.includes('Facade')) d.kind = 'facade';
  const f = FLOORS_RE.exec(stem);
  d.floors = f && ['box', 'module', 'facade'].includes(d.kind) ? +f[1] : null;
  const v = stem.replace(/\b(S|M|L|XL)\d²?(?![\p{L}\p{N}_])/gu, '')
    .replace(new RegExp(FLOORS_RE.source, 'gi'), '')
    .replace(/\b(Box|Module|Facade|Baseplate_?|Roof)\b/gi, '');
  d.variant = clean(v.replace(/_/g, ' ').replace(/'/g, ''));
  return d;
}

/* os.walk order: in each folder the files first, then the subfolders, both sorted */
function walkOrder(a, b) {
  for (let i = 0; ; i++) {
    const fa = i === a.length - 1, fb = i === b.length - 1;
    if (fa !== fb) return fa ? -1 : 1;
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    if (fa) return 0;
  }
}

/* The folder that holds "… DRAWERS" / "… SUSTAINERS": the chosen one or a single folder below it.
   paths: ["a/b/c.stl"] relative to the chosen folder -> prefix ("" or "Folder/"), or null. */
export function findVault(paths) {
  const found = new Set();
  for (const p of paths) {
    const s = p.split('/');
    for (let i = 0; i < 2 && i < s.length - 1; i++) if (/(DRAWERS|SUSTAINERS)$/.test(s[i])) { found.add(s.slice(0, i).map((x) => x + '/').join('')); break; }
  }
  if (found.has('')) return '';
  return found.size === 1 ? [...found][0] : null;
}

/* entries: [{path, size}] relative to the Vault folder */
export function buildCatalog(entries) {
  return entries.filter((e) => /\.stl$/i.test(e.path)).map((e) => ({ e, s: e.path.split('/') }))
    .sort((a, b) => walkOrder(a.s, b.s))
    .map(({ e, s }) => ({ ...classify(s), id: e.path, bytes: e.size }));
}
