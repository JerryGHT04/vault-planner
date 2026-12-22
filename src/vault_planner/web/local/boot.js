// Entry of the browser-only build: pick the Vault folder, then start the same app as the server version.
import { t, LANG, setLang, translatePage } from '../i18n.js';
import { findVault } from './catalog.js';
import { install, setFiles } from './backend.js';
import * as store from './store.js';

async function fromHandle(dir) {
  const found = [];
  async function walk(d, prefix, depth) {
    for await (const h of d.values()) {
      if (h.name.startsWith('.')) continue;
      if (h.kind === 'directory') { if (depth < 8) await walk(h, prefix + h.name + '/', depth + 1); }
      else if (/\.stl$/i.test(h.name)) found.push([prefix + h.name, h]);
    }
  }
  await walk(dir, '', 0);
  return Promise.all(found.map(async ([p, h]) => [p, await h.getFile()]));
}

/* pairs [path, File] under the chosen folder -> the files of the Vault folder inside it */
function use(name, pairs) {
  const prefix = findVault(pairs.map(([p]) => p));
  if (prefix === null) return false;
  const entries = new Map(pairs.filter(([p]) => p.startsWith(prefix) && /\.stl$/i.test(p)).map(([p, f]) => [p.slice(prefix.length), f]));
  return setFiles(prefix ? prefix.slice(0, -1) : name, entries) > 0;
}

async function start() {
  await import('../app.js');
  const button = document.querySelector('#btnFolder');
  button.hidden = false;
  button.onclick = async () => { await store.del('folder'); sessionStorage.setItem('vault-change', '1'); location.reload(); };
  document.querySelector('#btnSave').title = t('保存在这个浏览器里；换设备请用“导出方案”');
  const hint = document.querySelector('#filQuick').closest('.tab').querySelector('p.hint');
  hint.textContent = t('颜色是近似色，可点色块改成和你的耗材一致。剩余克数可不填；填了会检查够不够用。耗材列表和方案只存在这个浏览器里。');
}

async function main() {
  translatePage();
  install();
  const box = document.createElement('div');
  box.id = 'setup';
  box.innerHTML = `<div class="mbox"><h2></h2><p class="intro"></p><p class="msg hint"></p>
    <input type="file" webkitdirectory multiple hidden>
    <div class="bar"><button data-a="again" class="primary" hidden></button><button data-a="pick" class="primary"></button><span class="spacer"></span><button data-a="lang"></button></div></div>`;
  const q = (s) => box.querySelector(s);
  q('h2').textContent = t('选择你的 Vault 文件夹');
  q('.intro').textContent = t('本工具不含任何模型文件。请选择你自己购买并解压的 Vault 文件夹。文件只在你的浏览器里读取，不会上传，也不会改动。');
  q('[data-a=pick]').textContent = t('选择文件夹…');
  q('[data-a=lang]').textContent = LANG === 'zh' ? 'English' : '中文';
  q('[data-a=lang]').onclick = () => setLang(LANG === 'zh' ? 'en' : 'zh');
  const msg = (s) => (q('.msg').textContent = s);
  if (!window.Worker || !window.CompressionStream) msg(t('这个浏览器太旧，请换用新版 Chrome / Edge / Firefox / Safari。'));

  async function load(name, read) {
    msg(t('正在扫描…'));
    try {
      if (!use(name, await read())) return msg(t('这个文件夹里没有 Vault 文件（需要有 DRAWERS、SUSTAINERS 子文件夹）。'));
      box.remove();
      await start();
    } catch (e) { msg(t('读取失败') + ': ' + e.message); }
  }

  const input = q('input');
  input.onchange = () => {
    const list = [...input.files];
    if (list.length) load(list[0].webkitRelativePath.split('/')[0], async () => list.map((f) => [f.webkitRelativePath.split('/').slice(1).join('/'), f]));
  };
  q('[data-a=pick]').onclick = async () => {
    if (!window.showDirectoryPicker) return input.click();        // Firefox, Safari: chosen again on every visit
    let dir;
    try { dir = await window.showDirectoryPicker({ id: 'vault' }); } catch { return; }
    await load(dir.name, async () => { const pairs = await fromHandle(dir); await store.put('folder', dir); return pairs; });
  };

  const changing = sessionStorage.getItem('vault-change');
  sessionStorage.removeItem('vault-change');
  const last = !changing && window.showDirectoryPicker ? await store.get('folder') : null;
  if (last) {                      // Chrome / Edge remember the folder; reading it again may need one click
    const reopen = () => load(last.name, () => fromHandle(last));
    if ((await last.queryPermission({ mode: 'read' })) === 'granted') { document.body.append(box); return reopen(); }
    const again = q('[data-a=again]');
    again.hidden = false;
    again.textContent = t`继续使用 ${last.name}`;
    q('[data-a=pick]').classList.remove('primary');
    again.onclick = async () => { if ((await last.requestPermission({ mode: 'read' })) === 'granted') reopen(); };
  }
  document.body.append(box);
}

main();
