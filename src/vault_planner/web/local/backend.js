// The Python server's /api, answered inside the page from the chosen folder. Nothing leaves the computer.
import { t } from '../i18n.js';
import { buildCatalog } from './catalog.js';
import * as store from './store.js';

const VERSION = 'js1';
let parts = [], byId = new Map(), files = new Map(), rootName = '';
const stats = {}, errors = {}, ready = new Set(), queue = new Map();    // queue: id -> promise
const exportsByKey = new Map();

/* entries: Map(path relative to the Vault folder -> File) */
export function setFiles(name, entries) {
  rootName = name;
  files = entries;
  parts = buildCatalog([...entries].map(([path, f]) => ({ path, size: f.size })));
  byId = new Map(parts.map((p) => [p.id, p]));
  return parts.length;
}

/* one worker, one job at a time; replaced if it dies (out of memory) */
let worker = null, jobs = Promise.resolve(), serial = 0;
function inWorker(msg) {
  const job = jobs.then(() => new Promise((resolve, reject) => {
    worker ||= new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const n = ++serial;
    worker.onmessage = ({ data }) => { if (data.n === n) data.error ? reject(new Error(data.error)) : resolve(data.result); };
    worker.onerror = (e) => { worker.terminate(); worker = null; reject(new Error(e.message || t('处理进程意外退出（多半是内存不够）'))); };
    worker.postMessage({ n, ...msg });
  }));
  jobs = job.catch(() => {});
  return job;
}

const cacheKey = (id) => `${VERSION}:${rootName}:${id}:${byId.get(id).bytes}:${files.get(id).lastModified}`;

function prepare(id) {
  if (ready.has(id) || errors[id]) return Promise.resolve();
  if (!queue.has(id)) {
    queue.set(id, (async () => {
      try {
        let m = await store.get(cacheKey(id));
        if (!m) { m = await inWorker({ type: 'process', file: files.get(id) }); await store.put(cacheKey(id), m); }
        stats[id] = { ...m.stats, bytes: byId.get(id).bytes };
        ready.add(id);
      } catch (e) { errors[id] = e.message; } finally { queue.delete(id); }
    })());
  }
  return queue.get(id);
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const readLocal = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const PLANS = 'vault-local-plans', FILAMENTS = 'vault-local-filaments';
const planKey = (name) => String(name || '').trim().slice(0, 80);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

async function api(path, q, method, body) {
  const id = q.get('id');
  if (path === '/api/setup') return json({ ready: parts.length > 0, root: rootName, canChoose: false });
  if (path === '/api/catalog') return json({ root: rootName, meshVersion: VERSION, parts });
  if (path === '/api/progress') {
    return json({ done: ready.size, total: parts.length, errors: Object.keys(errors).length, running: [...queue.keys()].slice(0, 1).map((i) => byId.get(i).name), prebuild: false });
  }
  if (path === '/api/stats') {
    const ids = q.getAll('id').filter((i) => byId.has(i));
    ids.forEach(prepare);
    const pick = (src) => Object.fromEntries(ids.filter((i) => src[i]).map((i) => [i, src[i]]));
    return json({ stats: pick(stats), pending: ids.filter((i) => queue.has(i)), errors: pick(errors) });
  }
  if (path === '/api/mesh') {
    if (!byId.has(id)) return json({ error: 'unknown part' }, 404);
    if (!ready.has(id)) { prepare(id); return errors[id] ? json({ error: errors[id] }, 500) : json({ pending: true }, 202); }
    const m = await store.get(cacheKey(id));
    if (!m) { ready.delete(id); return json({ pending: true }, 202); }
    return new Response(m.buf, { headers: { 'X-Meta': JSON.stringify(m.meta) } });
  }
  if (path === '/api/stl') return byId.has(id) ? new Response(files.get(id)) : json({ error: 'unknown part' }, 404);
  if (path === '/api/plans') {
    const plans = readLocal(PLANS, {}), name = planKey(method === 'POST' ? body.name : q.get('name'));
    try {
      if (method === 'POST') {
        if (body.v !== 2) return json({ error: t('方案文件版本不对') }, 400);
        if (!name) return json({ error: t('请先在顶栏填写方案名称') }, 400);
        Object.defineProperty(plans, name, { value: { ...body, savedAt: Math.floor(Date.now() / 1000) }, enumerable: true, writable: true, configurable: true });
      } else if (method === 'DELETE') {
        if (!has(plans, name)) return json({ error: 'not found' }, 404);
        delete plans[name];
      } else if (q.has('name')) return has(plans, name) ? json(plans[name]) : json({ error: 'not found' }, 404);
      else return json({ plans: Object.values(plans).map((p) => ({ name: p.name, mtime: p.savedAt })).sort((a, b) => b.mtime - a.mtime) });
      localStorage.setItem(PLANS, JSON.stringify(plans));
      return json({ ok: true, name: body?.name });
    } catch (e) { return json({ error: e.message }, 500); }
  }
  if (path === '/api/filaments') {
    if (method !== 'POST') return json(readLocal(FILAMENTS, { filaments: null }));
    localStorage.setItem(FILAMENTS, JSON.stringify(body));
    return json({ ok: true });
  }
  if (path === '/api/3mf' && method === 'POST') {
    try {
      const ids = [...new Set(body.plates.flatMap((p) => p.items.map((i) => i.id)))];
      if (ids.some((i) => !byId.has(i))) throw new Error('unknown part');
      const meshes = {}, picked = {};
      for (const i of ids) {
        await prepare(i);
        meshes[i] = await store.get(cacheKey(i));
        if (!meshes[i]) throw new Error(errors[i] || t('有零件无法处理'));
        picked[i] = files.get(i);
      }
      const r = await inWorker({ type: 'export', job: body, files: picked, meshes });
      const key = String(++serial);
      exportsByKey.clear(); exportsByKey.set(key, r.blob);
      return json({ key, mb: Math.round(r.blob.size / 104857.6) / 10, plates: r.plates, objects: r.objects });
    } catch (e) { return json({ error: e.message }, 500); }
  }
  return json({ error: 'not found' }, 404);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

export function install() {
  const net = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return net(input, init);
    const u = new URL(input, location.origin);
    return api(u.pathname, u.searchParams, (init.method || 'GET').toUpperCase(), init.body ? JSON.parse(init.body) : null);
  };
  document.addEventListener('click', (e) => {       // download links that would have gone to the server
    const href = e.target.closest?.('a')?.getAttribute('href');
    if (!href?.startsWith('/api/')) return;
    e.preventDefault();
    const u = new URL(href, location.origin), id = u.searchParams.get('id');
    if (u.pathname === '/api/stl' && files.has(id)) download(files.get(id), id.split('/').pop());
    const blob = exportsByKey.get(u.searchParams.get('f'));
    if (u.pathname === '/api/3mf' && blob) download(blob, (u.searchParams.get('name') || 'vault').replace(/[\\/:*?"<>|]/g, '_') + '.3mf');
  }, true);
}
