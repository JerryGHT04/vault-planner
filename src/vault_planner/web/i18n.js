// The Chinese source text is the key; en.js holds the English. t('…') and t`… ${x} …` both work.
import { EN } from './en.js';
const stored = (() => { try { return localStorage.getItem('vault-lang'); } catch { return null; } })();
export const LANG = stored || (/^zh\b/i.test(navigator.language || '') ? 'zh' : 'en');
export const EN_UI = LANG !== 'zh';
export function setLang(l) { try { localStorage.setItem('vault-lang', l); } catch { /* ignore */ } location.reload(); }
export function t(s, ...v) {
  const key = typeof s === 'string' ? s : s.join('{}');
  const out = EN_UI && Object.hasOwn(EN, key) ? EN[key] : key;
  let i = 0;
  return typeof s === 'string' ? out : out.replace(/\{(\d*)\}/g, (_, n) => String(v[n === '' ? i++ : +n]));
}
// static HTML: text nodes and the attributes people read
export function translatePage(root = document.body) {
  document.documentElement.lang = EN_UI ? 'en' : 'zh-CN';
  if (!EN_UI) return;
  const tr = (s) => { const k = s.replace(/\s+/g, ' ').trim(); return Object.hasOwn(EN, k) ? s.replace(s.trim(), () => EN[k]) : s; };
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) n.nodeValue = tr(n.nodeValue);
  root.querySelectorAll('[title],[placeholder],[aria-label]').forEach((el) => ['title', 'placeholder', 'aria-label'].forEach((a) => {
    if (el.hasAttribute(a)) el.setAttribute(a, tr(el.getAttribute(a)));
  }));
  document.title = tr(document.title);
}
