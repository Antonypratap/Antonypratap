// Approved package details: the single source of truth for package facts
// shown anywhere on the site (pages, FAQs, cards, structured data, Journal).
// Owner-approved, 11 Nov 2026. Prices and inclusions are edited in
// content/packages.json (the website editor), not here.
//
// Journal posts (Markdown) can use tokens such as {{headshot.priceText}},
// replaced at build time from this file. Unknown tokens fail the build.

import fs from 'node:fs';
const RAW = JSON.parse(fs.readFileSync(new URL('../content/packages.json', import.meta.url), 'utf8'));
const rupees = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const upd = String(RAW.pricesUpdated).slice(0, 10);
export const PRICES_UPDATED = { text: `${MONTHS[+upd.slice(5, 7) - 1]} ${upd.slice(0, 4)}`, iso: upd };
const { pricesUpdated, ...pkgs } = RAW;
export const PACKAGES = pkgs;
// Prices are typed as plain numbers in the editor; the ₹ text is made here.
for (const p of Object.values(PACKAGES)) {
  if (p.price != null) p.priceText = rupees(p.price);
  if (p.addon) {
    p.addon.priceText = rupees(p.addon.price);
    if (p.addon.was) p.addon.wasText = rupees(p.addon.was);
  }
}
// "24 December" -> ISO date in the year of the price update.
// Christmas is seasonal: content/packages.json christmas.showOnSite turns the
// homepage block, menu links and booking on the Christmas page on or off.
export const XMAS_ON = PACKAGES.christmas?.showOnSite !== false;
if (PACKAGES.christmas?.lastDate && !PACKAGES.christmas.lastDateIso) {
  const d = new Date(`${PACKAGES.christmas.lastDate} ${upd.slice(0, 4)} 12:00 UTC`);
  if (!isNaN(d)) PACKAGES.christmas.lastDateIso = d.toISOString().slice(0, 10);
}

// "outfits, gym gear …, and tissues and snacks"
export const listText = (items) => {
  if (items.length < 2) return items.join('');
  // Oxford comma when the last item itself contains "and" ("tissues and snacks").
  const sep = / and /.test(items.at(-1)) && items.length > 2 ? ', and ' : ' and ';
  return `${items.slice(0, -1).join(', ')}${sep}${items.at(-1)}`;
};
// Fitness kit to bring besides outfits (for "on the day" checklists).
PACKAGES.corporate.quoteText = `Corporate photography is always custom quoted. Tell us ${listText(PACKAGES.corporate.quoteNeeds)}, and we will send you a quote.`;
PACKAGES.fitness.bringKit = PACKAGES.fitness.bring.filter((x) => x !== 'outfits');

// Replace {{package.field}} tokens in Markdown. Throws on unknown tokens so a
// typo can never publish a blank or stale fact.
export function fillPackageTokens(text, file = '') {
  return text.replace(/\{\{(\w+)\.(\w+)\}\}/g, (m, pkg, field) => {
    const v = PACKAGES[pkg]?.[field];
    if (v === undefined) throw new Error(`Unknown package token ${m} in ${file}`);
    return Array.isArray(v) ? listText(v) : String(v);
  });
}
