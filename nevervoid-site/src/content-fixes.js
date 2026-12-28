// Owner-approved corrections applied on top of the content extracted from
// SmugMug (data/pages.json stays an untouched copy of the live site, so the
// extraction can be re-run safely). Each fix is listed in the build log.
//
// Owner decisions, 2 November 2026:
//   - one phone / WhatsApp number everywhere: 98800 00990
//   - headshot package facts: see src/packages.js (approved 11 Nov 2026)
//   - fitness delivery: 4–5 days (owner, 2 Nov 2026; not in the 11 Nov package sheet)
//   - remove all Covid content (the /Covid page redirects to the homepage)
//   - experience counted from 2008 (computed at build time)
import { SITE } from './config.js';
import { PACKAGES } from './packages.js';
const HSP = PACKAGES.headshot;

export const yearsSince = (date = new Date()) => date.getFullYear() - SITE.foundingYear;

// Pages removed at the owner's request: 301 to the destination.
export const REMOVED = { '/Covid': '/' };

// Pages moved to a new URL at the owner's request: the old URL (and its image
// pages) 301 to the new one. Owner, Dec 2026: no "bikini" anywhere, URL included.
export const RENAMED = { '/Fitness-bikini-photoshoots': '/Female-fitness-photoshoot' };
export const renamePath = (s) => {
  for (const [a, b] of Object.entries(RENAMED)) if (s === a || s?.startsWith(a + '/')) return b + s.slice(a.length);
  return s;
};

export function fixRules(years) {
  return [
    // ---- external sites retired by the owner (Dec 2026): NEdits, 101mobilephotography ----
    { re: /Photo editing services are now available in detail on our new website (?:<a [^>]*>)?NEdits(?:<\/a>)?\.\s*/g, to: '' },
    { re: /\s*I also run www\.101mobilephotography\.com for mobile photography tips and tutorials\./g, to: '' },
    // ---- phone numbers ----
    { re: /(\+?91[\s-]?)?96324[\s-]?92092/g, to: '9880000990' },
    { re: /(\+?91[\s-]?)?86607[\s-]?83566/g, to: '9880000990' },
    // ---- years of experience (founded 2008) ----
    { re: /Over 12 years of experience/g, to: `Over ${years} years of experience` },
    { re: /over 12 years of experience/g, to: `over ${years} years of experience` },
    { re: /since 2008, which is almost 12 years/g, to: `since 2008, which is over ${years} years` },
    { re: /with 8 years experience\./g, to: `with ${years} years experience.`, paths: ['/Maternity-Photography'] },
    { re: /for over 6 years\./g, to: `for over ${years} years.`, paths: ['/Maternity-Photography'] },
    { re: /editors with over 8 years of experience/g, to: `editors with over ${years} years of experience` },
    { re: /\b8 years of experience\./g, to: `${years} years of experience.`, paths: ['/Maternity-photo-editing'] },
    { re: /professional photographer for over 10 years/g, to: `professional photographer for over ${years} years` },
    // ---- corporate hub (owner, 2 Nov 2026: corporate is a highlighted service) ----
    // Homepage positioning (GEO fix 01): headshots, corporate, fitness as the three specialisations.
    { re: /^Professional photographer in Bangalore for Fitness, Corporate Headshots, Maternity$/, to: 'Professional Photographer in Bangalore for Headshots, Corporate & Fitness | Nevervoid', paths: ['/'] },
    { re: /^Bangalore based professional photography and photo-editing services for you\. Over 18 years of experience\. Creating beautiful memories\.$/, to: 'Nevervoid Photography, Banaswadi, Bangalore: professional headshots, corporate team photography and fitness photography. Founded by Antony Pratap in 2008.', paths: ['/'] },
    // Corporate work has no fixed price (owner, 14 Nov 2026): always a custom quote.
    { re: /^The pricing or packages differ upon the requirements for headshots as per the client's need\. One look which is one style with one set of costumes could be a shirt and blazer or a shirt combination and would cost 8,899 Indian Rupees\. Some prefer two costumes and different looks or styles, the pricing for that will be customised\.$/, to: "Corporate and team headshots are always custom quoted. Tell us the location, the date and time, how many people, how many looks or outfits, and how many days, and we will send you a quote.", paths: ['/Headshot-photographer-bangalore'] },
    { re: /^Corporate photoshoot - Nevervoid Photography - Bangalore$/, to: 'Corporate Photoshoot in Bangalore | Team Headshots, Events & Offices - Nevervoid Photography', paths: ['/Corporate-photoshoot'] },
    // ---- female fitness (owner, Dec 2026: "female fitness enthusiasts"; no "bikini" anywhere, URL moved) ----
    { re: /href="\/Fitness-bikini-photoshoots/g, to: 'href="/Female-fitness-photoshoot' },
    { re: /^Fitness Bikini Photoshoots - Nevervoid Photography - Bangalore$/, to: 'Photoshoots for Female Fitness Enthusiasts in Bangalore | Nevervoid Photography', paths: ['/Fitness-bikini-photoshoots'] },
    // ---- cancellation & refunds (owner, 3 Nov 2026: state the final payment) ----
    { re: /40% has to be made on location as soon as the photoshoot session is complete\.$/, to: '40% has to be made on location as soon as the photoshoot session is complete. The remaining 10% is paid to receive the edited photos, which completes the project.', paths: ['/Cancelation-and-refunds'] },
    { re: /^T he photographer/, to: 'The photographer', paths: ['/Cancelation-and-refunds'] },
    // ---- headshot deposit (owner, 28 Dec 2026: ₹1,000 deposit for headshot studio sessions) ----
    { re: /^For all photoshoot sessions; a 50% advance is required/, to: 'For headshot studio sessions, a ₹1,000 deposit books your slot and the balance is paid on the day, after the shoot. For all other photoshoot sessions, a 50% advance is required', paths: ['/Cancelation-and-refunds'] },

    // ---- delivery times ----
    // ---- headshot package (approved 11 Nov 2026, src/packages.js) ----
    { re: /You will get your photos the next day via a link/g, to: `You will get your photos in ${HSP.delivery} via a link`, paths: ['/Headshot-photographer-bangalore'] },
    { re: /20-minute session\. 48-hour delivery\./g, to: `${HSP.duration} session. ${HSP.delivery} delivery.`, paths: ['/Headshot-photographer-bangalore'] },
    { re: /within the estimated time \(20 minutes\)/g, to: `within the estimated time (${HSP.duration})`, paths: ['/Headshot-photographer-bangalore'] },
    { re: /The shoot time usually depends on the number of looks and how quickly you get into your confident mode\. Mostly it should take about half to one hour\./g, to: `The studio session takes ${HSP.duration}, with ${HSP.outfits}.`, paths: ['/Headshot-photographer-bangalore'] },
    { re: /a 20-minute session with posing guidance, 5 retouched photos delivered in 2 days\./g, to: `a ${HSP.duration} session with posing guidance; ${HSP.deliverables}, delivered in ${HSP.delivery}.`, paths: ['/Headshot-photographer-bangalore'] },
    { re: /and bring 2–3 options\./g, to: 'and bring 2 outfits.', paths: ['/Headshot-photographer-bangalore'] },
    { re: /delivered within 5[–-]7 working days/g, to: 'delivered within 4–5 days', paths: ['/Fitness-Photography'] },
    { re: /delivered in 3-4 days/g, to: 'delivered in 4–5 days', paths: ['/Fitness-Photography'] },
  ];
}

// Covid-era blocks removed wherever they appear.
const COVID_BLOCK = /^(✔\s*)?(safety first|no contact|the team is fully vaccinated.*|mask will be on at all times.*|the distance between the photographer and (you|the subject) will be more than six feet.*)$/i;

// Paragraphs that only promote the retired NEdits and 101mobilephotography sites.
const EXTERNAL_SITE_BLOCK = /nedits\.com|101mobilephotography|Mobile Photography website/i;

export function applyFixes(pages, images = {}, years = yearsSince()) {
  const rules = fixRules(years);
  const log = [];
  const fix = (path, field, s) => {
    if (!s) return s;
    let out = s;
    for (const r of rules) {
      if (r.paths && !r.paths.includes(path)) continue;
      out = out.replace(r.re, r.to);
    }
    if (out !== s) log.push(`${path} ${field}`);
    return out;
  };
  const fixed = pages
    .filter((p) => !(p.path in REMOVED))
    .map((p) => {
      const q = { ...p, path: renamePath(p.path), imagePages: p.imagePages?.map(renamePath), title: fix(p.path, 'title', p.title), description: fix(p.path, 'description', p.description), ogTitle: fix(p.path, 'ogTitle', p.ogTitle) };
      const before = p.blocks.length;
      q.blocks = p.blocks
        .filter((b) => !COVID_BLOCK.test(b.text.replace(/\s+\./g, '.').trim()))
        .map((b) => ({ ...b, text: fix(p.path, 'copy', b.text), html: fix(p.path, 'copy-html', b.html) }))
        .filter((b) => b.text.trim() && !EXTERNAL_SITE_BLOCK.test(b.text + ' ' + (b.html ?? '')));
      if (q.blocks.length !== before) log.push(`${p.path} removed ${before - q.blocks.length} Covid block(s)`);
      return q;
    });
  for (const im of Object.values(images)) {
    const a = fix(im.pages?.[0] ?? '', 'alt', im.alt);
    if (im.pages) im.pages = im.pages.map(renamePath);
    im.alt = a;
  }
  return { pages: fixed, log };
}

// Hand-written alt text (written from the photos themselves), replacing
// filename-derived text. Keyed by SmugMug image ID.
export const ALT_OVERRIDES = {
  // /Christmas-theme-photoshoots
  BtpmQdr: 'Girl in a red dress beside a decorated Christmas tree and fairy lights, Christmas photoshoot in Bangalore',
  '8x7Lwrg': 'Girl in a red velvet dress and Santa hat looking up at a lit Christmas tree, festive studio portrait',
  t26PDgX: 'Two sisters in red dresses and Santa hats holding ornaments by the Christmas tree, Bangalore studio',
  Gh9BHdv: 'Mother and two daughters in red with Santa hats in front of a Christmas tree, family Christmas photoshoot',
  '4wzwMkR': 'Little boy in red with a Santa hat sitting by gift boxes, a reindeer and Christmas lights',
  // /Fitness-bikini-photoshoots (female fitness)
  z8dWgjw: 'Woman training on a cable rope pulldown in a Bangalore gym, black and white female fitness photoshoot',
  FjMm74W: 'Female athlete holding cable rope handles, showing toned arms, gym fitness portrait',
  bzmvxbW: 'Woman performing a barbell back squat, black and white gym photoshoot in Bangalore',
  '94RCNp9': 'Woman holding a plank on dumbbells in a dark gym, female fitness photography',
  '5mKqd4s': 'Woman posing with a weight plate on a raised knee, female fitness portrait',
  q5TwjNn: 'Back double-biceps pose showing back definition, female fitness photoshoot',
  VqFrXP5: 'Woman on a lat pulldown machine seen from behind, gym photography in Bangalore',
  CDLF4c6: 'Woman seated with a weight plate beside a plate rack, female fitness portrait',
  qfXLtPF: 'Woman doing a single-arm dumbbell row on a bench, wide gym fitness shot',
  TbRjgPc: 'Single-arm dumbbell row on a bench, side view, female fitness photoshoot',
  '5chvhzC': 'Smiling woman posing in a modern gym, female fitness portrait in Bangalore',
  jbwXNhK: 'Woman holding battle ropes in moody gym light, black and white fitness portrait',
  HWnvjws: 'Woman with battle ropes in a full-length pose, female gym photoshoot in Bangalore',
  '6BcfqDk': 'Woman training on a shoulder press machine, back view, gym fitness photography',
  zVvqqRz: 'Woman performing dumbbell bicep curls, female fitness photoshoot in Bangalore',
  '6hZNRSV': 'Studio portrait of a woman in activewear against a plain wall, female fitness studio photoshoot',
};
