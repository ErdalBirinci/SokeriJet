/** Static checks for the pages: asset paths, element ids, English-only UI. */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

let failures = 0;
const note = (ok, label, extra = '') => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
};

const pages = ['index.html', 'planner.html'];
const ui = readFileSync('assets/js/planner-ui.js', 'utf8');

// The hub reads status.json for this tool's version chip; a malformed file only
// removes the chip, so it is checked here rather than noticed later.
try {
  const status = JSON.parse(readFileSync('status.json', 'utf8'));
  note(/^[0-9]+[.][0-9]+[.][0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(status.version ?? ''), `status.json: version ${status.version}`);
} catch (error) {
  note(false, 'status.json: readable', error.message);
}

for (const page of pages) {
  const html = readFileSync(page, 'utf8');
  const base = dirname(resolve(page));

  note(html.includes('lang="en"'), `${page}: lang="en"`);
  note(/<title>[^<]+<\/title>/.test(html), `${page}: has a title`);
  note(html.includes('name="viewport"'), `${page}: has a viewport`);

  const links = [...html.matchAll(/(?:href|src)="((?!#|https?:|mailto:|data:)[^"]+)"/g)].map((m) => m[1]);
  for (const link of new Set(links)) {
    const path = link.split('#')[0].split('?')[0];
    if (!path) continue;
    const target = resolve(base, path);
    note(existsSync(target), `${page}: asset ${link} exists`);
  }

  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const duplicates = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  note(duplicates.length === ids.size, `${page}: no duplicate ids`);

  const localLabels = [...html.matchAll(/(?:for|aria-labelledby|aria-describedby)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((v) => !v.includes(' '));
  for (const ref of new Set(localLabels)) {
    note(ids.has(ref) || page !== 'planner.html', `${page}: reference #${ref} resolves`);
  }
}

// every element the UI reaches for must exist on the planner page
const planner = readFileSync('planner.html', 'utf8');
const requested = new Set([
  ...[...ui.matchAll(/\$\('#([a-zA-Z0-9_-]+)'\)/g)].map((m) => m[1]),
  ...[...ui.matchAll(/getElementById\('([a-zA-Z0-9_-]+)'\)/g)].map((m) => m[1])
]);
// ids rendered by the UI templates rather than present in the static page
const dynamicIds = new Set(['packed-count']);
for (const id of requested) {
  if (dynamicIds.has(id)) {
    note(ui.includes(`id="${id}"`), `renderer emits #${id}`);
    continue;
  }
  note(new RegExp(`id="${id}"`).test(planner), `planner.html provides #${id}`);
}

// form names the UI reads must be present
const names = new Set([...ui.matchAll(/field\('([a-zA-Z0-9_-]+)'\)/g)].map((m) => m[1]));
for (const name of names) {
  note(new RegExp(`name="${name}"`).test(planner), `planner.html provides field "${name}"`);
}

// English-only UI: no Turkish-specific letters anywhere in shipped text
const shipped = [
  'index.html',
  'planner.html',
  'assets/css/base.css',
  'assets/css/landing.css',
  'assets/css/planner.css',
  'assets/js/planner.js',
  'assets/js/checklist.js',
  'assets/js/planner-ui.js',
  'assets/js/ics.js',
  'assets/js/timezone.js',
  'assets/js/cities.js',
  'assets/js/pwa.js'
];
const turkish = /[ıİşŞğĞçÇöÖüÜ]/;
for (const file of shipped) {
  const text = readFileSync(file, 'utf8');
  const offenders = [...text.matchAll(/^.*[ıİşŞğĞçÇöÖüÜ].*$/gm)].map((m) => m[0].trim()).slice(0, 3);
  note(offenders.length === 0, `${file}: no Turkish characters`, offenders.join(' | '));
}

// no leftover placeholder copy
const SITE = 'https://erdalbirinci.github.io/SokeriJet';
const canonicalFor = { 'index.html': `${SITE}/`, 'planner.html': `${SITE}/planner.html` };
for (const page of pages) {
  const html = readFileSync(page, 'utf8');
  note(!/lorem|TODO|FIXME|coming soon/i.test(html), `${page}: no placeholder copy`);
  note(!html.includes('fonts.googleapis.com'), `${page}: no third-party font request`);
  note(!html.includes('sokerijet.app'), `${page}: no assumed domain`);
  const canonical = html.match(/rel="canonical" href="([^"]+)"/)?.[1];
  note(canonical === canonicalFor[page], `${page}: canonical ${canonicalFor[page]}`);
  const ogImage = html.match(/property="og:image" content="([^"]+)"/)?.[1];
  note(ogImage === `${SITE}/assets/img/og.png`, `${page}: og:image ${SITE}/assets/img/og.png`);
  note(html.includes('name="twitter:card"'), `${page}: Twitter card`);
  note(html.includes('rel="manifest" href="manifest.webmanifest"'), `${page}: manifest linked`);
}

// PWA manifest and service-worker shell resolve to real files
const manifest = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'));
note(manifest.name && manifest.short_name, 'manifest: has names');
note(manifest.display === 'standalone', 'manifest: standalone display');
note(existsSync(manifest.start_url), `manifest: start_url ${manifest.start_url} exists`);
for (const icon of manifest.icons) {
  note(existsSync(icon.src), `manifest: icon ${icon.src} exists`);
  note(icon.purpose === 'maskable' || icon.purpose === 'any', `manifest: icon ${icon.src} has a purpose`);
}
const worker = readFileSync('sw.js', 'utf8');
for (const match of worker.matchAll(/'(\.\/[^']+)'/g)) {
  const path = match[1].replace(/^\.\//, '');
  note(existsSync(path), `sw.js: precached ${path} exists`);
}
note(existsSync('robots.txt'), 'publishing: robots.txt exists');
note(existsSync('sitemap.xml'), 'publishing: sitemap.xml exists');
note(existsSync('assets/img/og.png'), 'publishing: og.png exists');
const sitemap = readFileSync('sitemap.xml', 'utf8');
note(sitemap.includes(`${SITE}/`) && sitemap.includes(canonicalFor['planner.html']), 'sitemap: both pages listed');
note(readFileSync('robots.txt', 'utf8').includes(`Sitemap: ${SITE}/sitemap.xml`), 'robots: sitemap advertised');
for (const file of ['manifest.webmanifest', 'robots.txt', 'sitemap.xml']) {
  note(!readFileSync(file, 'utf8').includes('sokerijet.app'), `${file}: no assumed domain`);
}

console.log(failures === 0 ? '\nPage checks passed.' : `\n${failures} page check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
