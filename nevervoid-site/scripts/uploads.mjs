// New photos added without code: drop JPG/PNG/WebP files into
// new-photos/<folder>/ (see new-photos/README.md). At build time each photo
// is converted to WebP (400/800/1600 px), given alt text from its file name
// or from captions.txt, and shown first in that folder's gallery, with its
// own photo page and sitemap entry. Nothing here touches SmugMug data.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const FOLDERS = {
  headshots: ['/Headshot-photographer-bangalore', 'Professional headshot'],
  'linkedin-headshots': ['/Headshot-linkedIn-photography', 'LinkedIn headshot'],
  'personal-branding': ['/Professional-branding-portraits', 'Personal branding portrait'],
  corporate: ['/Corporate-photoshoot', 'Corporate team photography'],
  'corporate-events': ['/Corporate-event-photoshoot', 'Corporate event photography'],
  'fitness-studio': ['/Fitness-Photography', 'Fitness studio portrait'],
  'fitness-gym': ['/Fitness-Photography', 'Gym photoshoot'],
  'female-fitness': ['/Female-fitness-photoshoot', 'Female fitness photoshoot'],
  dance: ['/Dance-photographer-bangalore', 'Dance photography'],
  maternity: ['/Maternity-Photography', 'Maternity photoshoot'],
  newborn: ['/Newborn-Photography', 'Newborn photography'],
  family: ['/Family-photography-studio-bangalore', 'Family portrait'],
  'baby-shower': ['/Baby-Shower-Photography', 'Baby shower photography'],
  birthday: ['/Baby-photography/Birthday-photoshoot', 'Birthday photoshoot'],
  weddings: ['/Candid-wedding-photography', 'Candid wedding photography'],
  couples: ['/Couple-photography', 'Couple photoshoot'],
  christmas: ['/Christmas-theme-photoshoots', 'Christmas photoshoot'],
  food: ['/Food-photography', 'Food photography'],
};
const WIDTHS = [400, 800, 1600];
const EXT = /\.(jpe?g|png|webp|heic|heif|tiff?)$/i;

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
function altFromName(file, label) {
  const words = path.basename(file, path.extname(file)).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Camera names (IMG_1234, DSC0001, PXL_2026…) say nothing: use the service instead.
  if (!words || /^(img|dsc|dscn|pxl|photo|image|whatsapp image|screenshot)?\s*[\d\s.()-]*$/i.test(words) || words.split(' ').length < 2)
    return `${label} by Nevervoid Photography, Bangalore`;
  return words[0].toUpperCase() + words.slice(1);
}
function captions(dir) {
  const f = path.join(dir, 'captions.txt');
  const out = {};
  if (!fs.existsSync(f)) return out;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([^:#]+?)\s*:\s*(.+?)\s*$/);
    if (m) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}
// When a photo was added, for newest-first order (git date, else file date).
function addedAt(file) {
  try {
    const t = execFileSync('git', ['log', '--diff-filter=A', '--format=%ct', '-1', '--', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (t) return +t * 1000;
  } catch {}
  return fs.statSync(file).mtimeMs;
}

export async function addUploads({ root, pages, images, media }) {
  const base = path.join(root, 'new-photos');
  const out = path.join(root, 'public/img');
  const byFolder = {};
  let count = 0;
  if (!fs.existsSync(base)) return { byFolder, count };
  // content/photos.json: photos added in the website editor (Pages CMS),
  // uploaded to new-photos/uploads/.
  const listFile = path.join(root, 'content/photos.json');
  const editorPhotos = [];
  for (const x of fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : []) {
    if (!x?.image || !FOLDERS[x.service]) continue;
    const file = path.join(base, 'uploads', path.basename(decodeURIComponent(String(x.image))));
    if (fs.existsSync(file)) editorPhotos.push({ service: x.service, file, caption: String(x.caption ?? '').trim() });
    else console.warn(`photos.json: ${x.image} not found in new-photos/uploads`);
  }
  const any = editorPhotos.length || Object.keys(FOLDERS).some((f) => fs.existsSync(path.join(base, f)) && fs.readdirSync(path.join(base, f)).some((x) => EXT.test(x)));
  if (!any) return { byFolder, count };
  // Loaded only when there are photos, so a normal build never depends on it.
  const { default: sharp } = await import('sharp');
  for (const [folder, [gallery, label]] of Object.entries(FOLDERS)) {
    const dir = path.join(base, folder);
    if (!fs.existsSync(dir) && !editorPhotos.some((x) => x.service === folder)) continue;
    const page = pages.find((p) => p.path === gallery);
    if (!page) continue;
    const caps = captions(dir);
    const inFolder = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => EXT.test(f)).map((f) => path.join(dir, f)) : [];
    inFolder.sort((a, b) => addedAt(b) - addedAt(a));
    // Photos added in the website editor: newest (last in the list) first.
    const fromEditor = editorPhotos.filter((x) => x.service === folder).reverse();
    for (const x of fromEditor) caps[path.basename(x.file).toLowerCase()] = x.caption;
    const files = [...fromEditor.map((x) => x.file), ...inFolder];
    const ids = [];
    for (const file of files) {
      const bytes = fs.readFileSync(file);
      const id = 'u' + crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 9);
      const alt = (caps[path.basename(file).toLowerCase()] || altFromName(file, label)).slice(0, 125);
      const name = `${slug(alt)}-${id}`;
      try {
        const src = sharp(bytes, { failOn: 'none' }).rotate();
        const meta = await src.metadata();
        const long = Math.max(meta.width ?? 0, meta.height ?? 0);
        const widths = WIDTHS.filter((w) => w <= long);
        if (!widths.length) widths.push(long);
        let size;
        for (const w of widths) {
          const target = path.join(out, `${name}-${w}.webp`);
          const fit = meta.width >= meta.height ? { width: w } : { height: w };
          if (!fs.existsSync(target)) await sharp(bytes, { failOn: 'none' }).rotate().resize({ ...fit, withoutEnlargement: true }).toColorspace('srgb').webp({ quality: 82 }).toFile(target);
          if (w === widths.at(-1)) size = await sharp(target).metadata();
        }
        images[id] = { id, file: slug(alt), ext: 'webp', alt, pages: [gallery], upload: folder };
        media[id] = { name, width: size.width, height: size.height, widths };
        images[id].media = media[id];
        ids.push(id);
        count++;
      } catch (e) {
        console.warn(`new-photos: skipped ${path.relative(root, file)} (${e.message})`);
      }
    }
    if (!ids.length) continue;
    page.images = [...ids, ...(page.images ?? []).filter((x) => !ids.includes(x))];
    page.imagePages = [...ids.map((id) => `${gallery}/i-${id}`), ...(page.imagePages ?? [])];
    byFolder[folder] = ids;
  }
  return { byFolder, count };
}
