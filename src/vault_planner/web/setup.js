// first run (or "change folder"): pick the folder that holds your Vault files
import { t, LANG, setLang } from './i18n.js';

export function showSetup(info) {
  const box = document.createElement('div');
  box.id = 'setup';
  box.innerHTML = `<div class="mbox">
    <h2></h2><p class="intro"></p>
    <div class="bar"><input class="path" spellcheck="false"><button data-a="go"></button></div>
    <div class="drives bar"></div><div class="dirs"></div>
    <p class="msg hint"></p>
    <div class="bar"><button data-a="use" class="primary" disabled></button><button data-a="cancel" hidden></button><span class="spacer"></span><button data-a="lang"></button></div>
  </div>`;
  document.body.append(box);
  const q = (s) => box.querySelector(s);
  q('h2').textContent = t('选择你的 Vault 文件夹');
  q('.intro').textContent = info.canChoose
    ? t('本工具不含任何模型文件。请选择你自己购买并解压的 Vault 文件夹（里面有 DRAWERS、SUSTAINERS 子文件夹）。文件只读，不会改动。')
    : t('服务器还没有设置 Vault 文件夹。请在运行服务器的电脑上打开本页，或启动时加 --vault。');
  q('[data-a=go]').textContent = t('打开');
  q('[data-a=use]').textContent = t('使用这个文件夹');
  q('[data-a=lang]').textContent = LANG === 'zh' ? 'English' : '中文';
  q('[data-a=lang]').onclick = () => setLang(LANG === 'zh' ? 'en' : 'zh');
  const cancel = q('[data-a=cancel]');
  cancel.textContent = t('取消'); cancel.hidden = !info.ready; cancel.onclick = () => box.remove();
  if (!info.canChoose) { box.querySelectorAll('.bar:not(:last-child)').forEach((e) => (e.hidden = true)); q('[data-a=use]').hidden = true; return; }
  let found = null;
  const button = (label, path) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => go(path); return b; };
  async function go(path) {
    const r = await fetch('/api/browse?path=' + encodeURIComponent(path || ''));
    const j = await r.json();
    if (!r.ok) { q('.msg').textContent = j.error; return; }
    q('.path').value = j.path; found = j.vault;
    q('.dirs').replaceChildren(...(j.parent ? [button('↰ ..', j.parent)] : []), ...j.dirs.map((d) => button('📁 ' + d.name, d.path)));
    q('.drives').replaceChildren(...j.drives.map((d) => button(d, d)));
    q('[data-a=use]').disabled = !found;
    q('.msg').textContent = found ? t`找到 Vault：${found}` : t('这里没有 Vault 文件，继续点进子文件夹，或粘贴完整路径后点“打开”。');
  }
  q('[data-a=go]').onclick = () => go(q('.path').value);
  q('.path').onkeydown = (e) => { if (e.key === 'Enter') go(q('.path').value); };
  q('[data-a=use]').onclick = async () => {
    q('[data-a=use]').disabled = true; q('.msg').textContent = t('正在扫描…');
    const r = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: found }) });
    if (r.ok) location.reload(); else q('.msg').textContent = (await r.json()).error;
  };
  go('');
}
