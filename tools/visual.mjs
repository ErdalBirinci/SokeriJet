/**
 * Visual regression for the two pages, at three widths.
 *
 *   node tools/visual.mjs --update   # write the baseline
 *   node tools/visual.mjs            # compare against it
 *
 * Screenshots are byte-compared on purpose: the same browser on the same
 * machine should render the same page. A diff is a prompt to look, not an
 * automatic failure of the site.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { launchChrome, serverBase, withPage } from './lib/chrome.mjs';

const UPDATE = process.argv.includes('--update');
const WIDTHS = [320, 768, 1440];
const HEIGHT = 900;
const BASE = serverBase();
const BASELINE = join('screens', 'baseline');
const ACTUAL = join('screens', 'actual');

const PLAN_QUERY = new URLSearchParams({
  from: 'istanbul-turkey',
  to: 'new-york-united-states',
  date: '2026-03-10',
  time: '09:30',
  dur: '675',
  basal: '22:00',
  step: '60',
  insulin: 'glargine-u100',
  back: '2026-03-22',
  bolus: '3',
  tdd: '44',
  sensor: '10',
  cgm: '1'
}).toString();

const SHOTS = [
  { name: 'landing', url: `${BASE}/index.html`, scroll: null },
  { name: 'planner-top', url: `${BASE}/planner.html?${PLAN_QUERY}`, scroll: null },
  { name: 'planner-ladder', url: `${BASE}/planner.html?${PLAN_QUERY}`, scroll: '#ladder' }
];

mkdirSync(BASELINE, { recursive: true });

const browser = await launchChrome();
let failures = 0;

try {
  for (const width of WIDTHS) {
    for (const shot of SHOTS) {
      const file = `${shot.name}-${width}.png`;
      const image = await withPage(browser, { url: shot.url, width, height: HEIGHT }, async ({ evaluate, screenshot }) => {
        // Overlay scrollbars fade on their own schedule; they are chrome, not layout.
        await evaluate(
          "(() => { const style = document.createElement('style'); style.textContent = '::-webkit-scrollbar{display:none !important} *{scrollbar-width:none !important}'; document.head.appendChild(style); return true; })()"
        );
        if (shot.scroll) {
          await evaluate(
            `(() => { const el = document.querySelector(${JSON.stringify(shot.scroll)}); if (el) { el.scrollIntoView({ block: 'start', behavior: 'instant' }); } return true; })()`
          );
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        return screenshot();
      });

      const baselinePath = join(BASELINE, file);
      if (UPDATE) {
        writeFileSync(baselinePath, image);
        console.log(`  wrote  ${file} (${(image.length / 1024).toFixed(1)} KB)`);
        continue;
      }

      if (!existsSync(baselinePath)) {
        failures += 1;
        console.log(`  MISS  ${file} — run node tools/visual.mjs --update`);
        continue;
      }

      const baseline = readFileSync(baselinePath);
      if (baseline.equals(image)) {
        console.log(`  ok    ${file}`);
      } else {
        failures += 1;
        const actualPath = join(ACTUAL, file);
        mkdirSync(dirname(actualPath), { recursive: true });
        writeFileSync(actualPath, image);
        console.log(
          `  DIFF  ${file} — baseline ${(baseline.length / 1024).toFixed(1)} KB, actual ${(image.length / 1024).toFixed(1)} KB (${actualPath})`
        );
      }
    }
  }
} finally {
  browser.close();
}

console.log(
  UPDATE
    ? `\nBaseline written to ${BASELINE}.`
    : failures === 0
      ? '\nVisual snapshots match the baseline.'
      : `\n${failures} screenshot(s) differ. Review ${ACTUAL} against ${BASELINE}.`
);
process.exit(UPDATE || failures === 0 ? 0 : 1);
