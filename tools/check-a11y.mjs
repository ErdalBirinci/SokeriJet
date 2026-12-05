/**
 * Accessibility audit against the rendered pages, not the source.
 * Checks names, landmarks, heading order, ARIA references, tables and
 * text/background contrast. No external service.
 *
 * Run: node tools/check-a11y.mjs
 */
import { launchChrome, serverBase, withPage } from './lib/chrome.mjs';

const BASE = serverBase();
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

const PAGES = [
  { name: 'landing', url: `${BASE}/index.html` },
  { name: 'planner', url: `${BASE}/planner.html?${PLAN_QUERY}` }
];

const AUDIT = `(() => {
  const issues = [];
  const add = (kind, label, detail = '') => issues.push({ kind, label, detail });
  const text = (el) => (el.innerText || el.textContent || '').trim();
  const accessibleName = (el) => {
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim();
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const target = document.getElementById(labelledby);
      if (target && text(target)) return text(target);
    }
    if (el.labels && el.labels.length) return Array.from(el.labels).map((label) => text(label)).join(' ').trim();
    return text(el) || el.getAttribute('title') || '';
  };

  if (!document.documentElement.lang) add('lang', 'html has no lang');
  if (document.querySelectorAll('main').length !== 1) add('landmark', 'expected exactly one main landmark', String(document.querySelectorAll('main').length));
  if (document.querySelectorAll('h1').length !== 1) add('heading', 'expected exactly one h1', String(document.querySelectorAll('h1').length));

  let previous = 0;
  document.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((heading) => {
    const level = Number(heading.tagName[1]);
    if (previous && level > previous + 1) add('heading', 'heading level jumps', heading.tagName + ' after h' + previous);
    previous = level;
  });

  document.querySelectorAll('input,select,textarea').forEach((el) => {
    if (el.type === 'hidden') return;
    if (!accessibleName(el)) add('name', 'form control has no accessible name', el.id || el.name || el.type);
  });

  document.querySelectorAll('a,button').forEach((el) => {
    if (!accessibleName(el)) add('name', 'link or button has no accessible name', el.outerHTML.slice(0, 90));
  });

  document.querySelectorAll('img').forEach((img) => {
    if (!img.hasAttribute('alt')) add('image', 'image has no alt attribute', img.src);
  });

  const ids = new Set();
  document.querySelectorAll('[id]').forEach((el) => {
    if (ids.has(el.id)) add('id', 'duplicate id', el.id);
    ids.add(el.id);
  });

  document.querySelectorAll('[aria-labelledby],[aria-describedby],[aria-controls]').forEach((el) => {
    for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
      const value = el.getAttribute(attr);
      if (!value) continue;
      for (const id of value.split(/\\s+/)) {
        if (!document.getElementById(id)) add('aria', attr + ' points at a missing id', id);
      }
    }
  });

  document.querySelectorAll('[aria-hidden="true"]').forEach((el) => {
    if (el.querySelector('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')) {
      add('aria', 'focusable content inside aria-hidden', el.tagName);
    }
  });

  document.querySelectorAll('table').forEach((table) => {
    if (!table.querySelector('caption')) add('table', 'table has no caption', table.className);
    table.querySelectorAll('th').forEach((th) => {
      if (!th.getAttribute('scope')) add('table', 'header cell has no scope', text(th).slice(0, 30));
    });
  });

  document.querySelectorAll('[tabindex]').forEach((el) => {
    if (Number(el.getAttribute('tabindex')) > 0) add('focus', 'positive tabindex', el.tagName);
  });

  document.querySelectorAll('a[href^="#"]').forEach((a) => {
    const id = a.getAttribute('href').slice(1);
    if (id && !document.getElementById(id)) add('link', 'in-page link target is missing', a.getAttribute('href'));
  });

  document.querySelectorAll('a[target="_blank"]').forEach((a) => {
    const rel = (a.getAttribute('rel') || '').split(/\\s+/);
    if (!rel.includes('noopener')) add('link', 'new-tab link lacks rel=noopener', a.href);
  });

  const parse = (value) => {
    const parts = (value.match(/[\\d.]+/g) || []).map(Number);
    return parts.length >= 3 ? parts.slice(0, 4) : null;
  };
  const luminance = ([r, g, b]) => {
    const channel = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const solidBackground = (el) => {
    let node = el;
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage && style.backgroundImage !== 'none') return null;
      const color = parse(style.backgroundColor);
      if (color && (color[3] === undefined || color[3] > 0.95)) return color;
      node = node.parentElement;
    }
    return [255, 255, 255];
  };

  const sample = document.querySelectorAll('p, li, small, label, dt, dd, .eyebrow, .kpi__note, .route__meta, .field__hint, .mock__meta, .footer__note, .btn, .chip');
  const seen = new Set();
  sample.forEach((el) => {
    if (seen.has(el) || !text(el)) return;
    seen.add(el);
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (el.closest('.sr-only') || el.classList.contains('sr-only')) return;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || Number(style.opacity) === 0) return;
    const fg = parse(style.color);
    const bg = solidBackground(el);
    if (!fg || !bg) return;
    const ratio = (Math.max(luminance(fg), luminance(bg)) + 0.05) / (Math.min(luminance(fg), luminance(bg)) + 0.05);
    const size = parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const minimum = large ? 3 : 4.5;
    if (ratio + 0.01 < minimum) {
      add('contrast', 'text contrast ' + ratio.toFixed(2) + ':1 (needs ' + minimum + ':1)', (el.className || el.tagName) + ' · "' + text(el).slice(0, 44) + '"');
    }
  });

  return issues;
})()`;

const browser = await launchChrome();
let failures = 0;
try {
  for (const page of PAGES) {
    const issues = await withPage(browser, { url: page.url, width: 1440, height: 900 }, async ({ evaluate }) => {
      if (page.name === 'planner') {
        await evaluate('(async () => { for (let i = 0; i < 40; i += 1) { if (document.querySelector("#plan-output .kpis")) return true; await new Promise((r) => setTimeout(r, 50)); } return false; })()');
      }
      return evaluate(AUDIT);
    });
    if (issues.length === 0) {
      console.log(`  ok    ${page.name}: no accessibility issues found`);
    } else {
      failures += issues.length;
      for (const issue of issues) {
        console.log(`  FAIL  ${page.name}: ${issue.kind} — ${issue.label}${issue.detail ? ` (${issue.detail})` : ''}`);
      }
    }
  }
} finally {
  browser.close();
}

console.log(failures === 0 ? '\nAccessibility checks passed.' : `\n${failures} accessibility issue(s) found.`);
process.exit(failures === 0 ? 0 : 1);
