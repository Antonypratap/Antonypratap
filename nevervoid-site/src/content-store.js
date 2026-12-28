// Text edited in the website editor (Pages CMS) lives in content/*.json.
// Editors may write plain text, Markdown (**bold**, [link](/page)) or the
// inline HTML already there, plus price tokens like {{headshot.priceText}}.
import fs from 'node:fs';
import { marked } from 'marked';
import { fillPackageTokens } from './packages.js';

export const readContent = (name, fallback) => {
  const u = new URL(`../content/${name}`, import.meta.url);
  return fs.existsSync(u) ? JSON.parse(fs.readFileSync(u, 'utf8')) : fallback;
};
// One paragraph -> inline HTML (no <p>); several paragraphs -> <p> blocks.
export function rich(s, where = 'content') {
  let t = fillPackageTokens(String(s ?? '').trim(), where);
  // The editor saves rich text as HTML in <p> tags: one paragraph is unwrapped
  // so it can sit inside the page's own <p>, several are kept as they are.
  const one = /^<p>([\s\S]*?)<\/p>$/.exec(t);
  if (one && !/<p[\s>]/.test(one[1])) t = one[1];
  if (/^<(p|ul|ol|h\d)[\s>]/.test(t)) return t.replace(/&#39;/g, "'");
  const html = /\n\s*\n/.test(t) ? marked.parse(t).trim() : marked.parseInline(t);
  // Keep apostrophes as typed (marked writes &#39;), so structured data reads cleanly.
  return html.replace(/&#39;/g, "'");
}
// Plain text with price tokens filled (headings, questions, headlines).
export const plain = (s, where = 'content') => fillPackageTokens(String(s ?? '').trim(), where);
// Wrap text in <p> unless it is already block HTML (several paragraphs, a list).
export const para = (html) => (/^<(p|ul|ol|h\d)[\s>]/.test(html) ? html : `<p>${html}</p>`);
// One line for places that hold a single paragraph (headline intros).
export const oneLine = (html) => html.replace(/<\/p>\s*<p>/g, ' ').replace(/^<p>|<\/p>$/g, '');
