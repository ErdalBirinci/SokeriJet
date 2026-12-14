# SokeriJet

**A deterministic, browser-only planner for once-daily basal insulin across time zones.**

[![Checks](https://github.com/ErdalBirinci/SokeriJet/actions/workflows/checks.yml/badge.svg)](https://github.com/ErdalBirinci/SokeriJet/actions/workflows/checks.yml)

**Live site:** <https://erdalbirinci.github.io/SokeriJet/> ·
**Planner:** <https://erdalbirinci.github.io/SokeriJet/planner.html>

SokeriJet takes two cities, a flight duration and the hour you normally inject. It returns an
hour-by-hour basal ladder for the days before departure, every hour in the air and the mornings
after landing, and sizes the sensors, needles and hypo supplies the trip actually needs. There is
no account, no server and no analytics: the page calculates everything locally and stores your
inputs in this browser only.

![SokeriJet landing page: "Your basal dose doesn't know you flew", above a sample Istanbul to New York dose ladder](screens/baseline/landing-1440.png)

---

## Table of contents

- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [How the ladder is calculated](#how-the-ladder-is-calculated)
- [Supply maths](#supply-maths)
- [Supported inputs](#supported-inputs)
- [Run it locally](#run-it-locally)
- [Checks](#checks)
- [Continuous integration](#continuous-integration)
- [Deployment](#deployment)
- [Project layout](#project-layout)
- [Privacy and offline use](#privacy-and-offline-use)
- [Accessibility](#accessibility)
- [Sources](#sources)
- [Limits and safety](#limits-and-safety)

## What it does

- **Reads real offsets.** Every time-zone offset comes from the browser's IANA database through
  `Intl.DateTimeFormat`, evaluated at the actual instant of the flight. Daylight saving, half-hour
  zones (Kolkata, Tehran) and 45-minute zones (Kathmandu, Chatham) are not special cases.
- **Builds a bounded ladder.** The whole clock shift is spread over whole days at a step you
  choose, never a single jump on landing day. Each dose is printed twice: home clock and
  destination clock.
- **Shows the risky hours.** Every interval that is not 24 hours becomes an overlap or gap band on
  a 24-hour strip, so the hour with two doses overlapping (eastbound) or less basal coverage
  (westbound) is visible rather than inferred.
- **Orders the plan like the trip.** Before departure, in flight hour by hour, after landing —
  including a pre-flight to-do schedule with due dates.
- **Handles connections.** A stopover is one journey: the ground time is part of the timeline and
  the in-flight table marks which hours are on the ground.
- **Plans from either end.** Enter the departure time or the local arrival time; the other end is
  back-calculated. A known delay is folded into the same plan.
- **Sizes the supplies.** Sensors, needles, glucose, glucagon, ketones and insulin are multiplied
  out from the trip length, with the formula printed next to each number.
- **Leaves with you.** Print the plan, copy a plain-text summary, export every dose as an `.ics`
  calendar file, or share the plan as a URL.
- **Works offline.** A service worker caches the shell, fonts and scripts, so the planner keeps
  working without a connection and can be installed to a home screen.

## Screenshots

The planner: route, flight, basal settings and the resulting plan side by side.

![Planner page with trip details on the left and clock-shift, ladder and route summary on the right](screens/baseline/planner-top-1440.png)

The dose ladder: every dose with home time, destination time, the interval from the previous dose
and the drift against a 24-hour day.

![Dose ladder table for Istanbul to New York with 19:00 destination clocks and 25-hour intervals](screens/baseline/planner-ladder-1440.png)

On a phone — the same two-column planner collapses to a single column:

<p>
  <img src="screens/baseline/planner-top-320.png" alt="Planner at 320 pixels wide: heading, engine badge and the trip details form stacked" width="320">
</p>

These PNGs are also the visual-regression baselines (see [Checks](#checks)); the wider shots were
captured at 1440 × 900 and the phone shot at 320 × 900.

## How the ladder is calculated

The model is clock arithmetic, not a dose recommendation. A once-daily basal dose is a habit tied
to a wall clock; crossing zones moves the clock under the habit, so the interval between two doses
is no longer 24 hours.

**Clock shift.** The shift is the destination offset at arrival minus the home offset at departure,
wrapped into (−12 h, +12 h]:

```text
shift = offset(destination, arrival) − offset(origin, departure)   wrapped to ±12 h
```

Eastbound shifts are positive and shorten the day; westbound shifts are negative and lengthen it.

**Tolerance.** A shift of 120 minutes or less is left alone: the plan keeps the usual clock time
and a 24-hour interval and says so, instead of inventing a ladder for a rounding error.

**Ladder.** For a larger shift the whole distance is split into whole days at the maximum step you
choose (30, 45, 60, 90 or 120 minutes):

```text
days     = ceil(|shift| / max step)
step(i)  = floor(|shift| / days) + (i < |shift| mod days ? 1 : 0)
interval = 24 h − step   (eastbound, doses overlap)
interval = 24 h + step   (westbound, gap at the end of the interval)
```

Because the remainder is given to the earliest days, the steps always sum exactly to the shift.
After the ladder the interval returns to 24 hours, and the plan keeps running until at least 48
hours past landing.

**Anchor.** The ladder starts from the most recent usual basal time at home on or before
departure, so a plan built after a delay still counts from the dose you actually took.

**Risk windows.** Each shortened interval produces an overlap window of `24 h − interval`; each
lengthened interval produces a gap window of `interval − 24 h`. These are drawn on the 24-hour
strips and counted in the plan summary.

**Arrival mode.** Given a local arrival time, departure is found by an iterative back-calculation
(three passes) that settles when the destination offset changes across the flight.

## Supply maths

Every quantity is a function of trip length and daily routine, and the plan prints the
multiplication that produced it:

| Item | Formula |
| --- | --- |
| Pen needles | `ceil((1 + bolus injections/day) × trip days × 1.2)` — 20 % buffer, then boxes of 100 |
| CGM sensors | `ceil(trip days ÷ sensor wear) + 1` spare |
| Glucose tablets | `max(2, ceil(days ÷ 7 × 2))` low treatments × 4 tablets |
| Glucagon / rescue dose | 1 kit, 2 kits above 10 days |
| Blood ketone strips | 1 box, 2 boxes above 14 days |
| Insulin supply | `ceil(TDD × days × 1.25)` units → `ceil(units ÷ 300)` pens or `ceil(units ÷ 1000)` vials |

The checklist is grouped into backup sensors, pen needles and injection kit, hypoglycaemia kit, and
insulin and paperwork, with critical items marked.

## Supported inputs

- **Cities:** 201 cities on six continents. Search by city, country, airport code (`IST`, `JFK`,
  `LHR`), metropolitan alias (`NYC`) or common name (`Saigon`); diacritics are ignored.
- **Insulin profiles:** glargine U-100 (suggested 60-minute step), glargine U-300 (90), degludec
  (120) and a conservative "other" default. The profile only suggests a step — the dose amount is
  never changed by the planner.
- **Flight:** departure or arrival entry, optional delay up to 12 hours, optional connection. Once
  a connecting city is entered, both the ground time (30 minutes to 24 hours) and the second leg
  are required; the planner does not guess either.
- **Trip:** return date, bolus injections per day, total daily insulin, sensor wear (10/14/15
  days) and whether a CGM is used.

## Run it locally

There is nothing to install and nothing to build: the site is plain HTML, CSS and ES modules.
Node 22 or newer is needed only for the local server and the checks.

```bash
git clone https://github.com/ErdalBirinci/SokeriJet.git
cd SokeriJet
node tools/serve.mjs 4173
```

Then open <http://127.0.0.1:4173/>. Any static file server works just as well; the browser tools
read `SOKERIJET_URL` if you serve the site somewhere other than port 4173.

## Checks

All checks are dependency-free Node scripts and exit non-zero on failure. Chrome is needed only by
the two rendered-page checks; set `CHROME_PATH` if the browser is not in a standard location.

| Command | What it verifies |
| --- | --- |
| `node tools/check-pages.mjs` | Asset links, duplicate ids, label references, IDs the UI queries, PWA manifest and service-worker shell, English-only copy, canonical/OG/Twitter tags, sitemap and `robots.txt` |
| `node tools/check-planner.mjs` | Offsets at known instants, eastbound/westbound ladders, tolerance, half-hour and 45-minute zones, DST crossings, the date line, odd steps, error handling, checklist formulas, ICS output, arrival mode, delays, connections, airport-code search and determinism |
| `node tools/check-matrix.mjs` | All 201 × 201 ordered city pairs (40,401), planned once per unique zone pair and checked for shift, elapsed time, monotonic doses, ladder arithmetic and phase coverage |
| `node tools/check-a11y.mjs` | Rendered accessibility: names, landmarks, heading order, ARIA references, table semantics, new-tab links, duplicate ids and text/background contrast |
| `node tools/visual.mjs` | Byte comparison of nine screenshots (three pages × 320/768/1440) against `screens/baseline` |
| `node tools/visual.mjs --update` | Rewrites the visual baseline after an intentional layout change |

The static and engine checks need no browser. The accessibility and visual checks expect the site
to be served at `http://127.0.0.1:4173` (`node tools/serve.mjs 4173`).

Visual comparison is deliberately strict and therefore local: PNG bytes depend on the Chrome build
and the operating system's font rendering. Run it on the machine that produced the baseline, and
treat a diff as a prompt to look at `screens/actual/`, not as proof that the site is broken.

## Continuous integration

[`.github/workflows/checks.yml`](.github/workflows/checks.yml) runs on every push to any branch and
on every pull request, with two parallel jobs:

1. **Pages, engine and matrix** — syntax-checks every shipped script and tool with `node --check`,
   then runs `check-pages`, `check-planner` and `check-matrix`.
2. **Accessibility in Chrome** — starts `tools/serve.mjs` on `127.0.0.1:4173`, waits for the page to
   answer, and runs `check-a11y` against the rendered pages in the runner's headless Chrome.

There is no `npm install` step and no lockfile to keep in sync. The visual regression is excluded
from CI for the reason above: on a different Chrome build it would fail on pixels that are not a
site change.

## Deployment

GitHub Pages serves the repository root of `main` directly (legacy branch build, `.nojekyll`, no
Jekyll processing). Pushing to `main` publishes the site; the checks workflow runs alongside that
publish and reports separately. The custom URL is
<https://erdalbirinci.github.io/SokeriJet/>.

If the site ever moves to a custom domain, the host also needs updating in `index.html`,
`planner.html`, `sitemap.xml`, `robots.txt` and the `SITE` constant in `tools/check-pages.mjs`, plus
a `CNAME` file.

## Project layout

```text
.
├── index.html                 landing page
├── planner.html               planner shell (form + empty plan container)
├── 404.html                   Pages 404 page
├── manifest.webmanifest       PWA manifest
├── sw.js                      offline shell (network-first, cache fallback)
├── robots.txt, sitemap.xml    publishing metadata
├── assets/
│   ├── css/                   base, landing and planner styles
│   ├── fonts/                 self-hosted woff2 files, no third-party requests
│   ├── img/                   icons and the 1200 × 630 social image
│   └── js/
│       ├── cities.js          201 cities, IATA codes, aliases, ranked search
│       ├── timezone.js        IANA offsets, wall-clock and instant conversion
│       ├── planner.js         deterministic plan engine
│       ├── checklist.js       supply quantities and their formulas
│       ├── ics.js             calendar export
│       ├── planner-ui.js      form state, URL sharing, rendering
│       └── pwa.js             service-worker registration
├── tools/                     local server, checks, Chrome driver
├── screens/baseline/          visual baselines, also used in this README
└── .github/workflows/         CI
```

The engine is a pure function: `buildPlan(input)` returns the plan object and throws `PlannerError`
for invalid input. It reads no clock, no storage and no network, which is what makes the same
route produce the same plan every time.

## Privacy and offline use

- No cookies, no analytics, no third-party scripts or fonts, and no plan uploads.
- Inputs are kept in `localStorage` under `sokerijet.plan.v3` on the device.
- The service worker precaches the shell and uses network-first with a cache fallback. A failed
  registration never blocks the planner.
- The shared plan lives in the URL, so a plan can be sent to someone else without a server.

## Accessibility

The pages are checked in a real browser, not just in the source: one `main` landmark, one `h1`, no
heading-level jumps, named form controls and buttons, captioned tables with scoped headers,
resolved `aria-*` references, `rel="noopener"` on new-tab links, no positive `tabindex`, and WCAG AA
contrast for body text. The layout is verified at 320, 768 and 1440 pixels, and motion is reduced
when the operating system asks for it.

## Sources

No clinical guideline fixes the step in this ladder. The arithmetic is SokeriJet's own: the whole
clock shift is split into whole days at a step you choose, and the plan keeps running for at least
48 hours past landing (see [How the ladder is calculated](#how-the-ladder-is-calculated)). The one
number this repository does not own is the once-daily basal schedule, which follows the standard
treatment guidance:

- 9. Pharmacologic Approaches to Glycemic Treatment: Standards of Care in Diabetes—2026 — once-daily
  basal insulin. *Diabetes Care* 49 (Suppl 1). 2026. <https://doi.org/10.2337/dc26-S009>

Last checked against that document on 14 December 2026. An educational estimate, never a
prescription.

## Limits and safety

SokeriJet is a timing model, not a prescription. It moves the clock, never the dose: it cannot see
your glucose, your insulin sensitivity, your other medication or what you eat on the plane. Review
the plan with the clinician who manages your diabetes before you fly, and rebuild it from the dose
you actually took if the flight moves.

Not medical advice. In an emergency, follow your own hypo protocol and contact local emergency
services.

## Regulatory status

Not a certified medical device: no CE mark under Regulation (EU) 2017/745, no UKCA mark, no FDA clearance, and no clinical evaluation has been
published. It builds a timing ladder for a once-daily basal dose across time zones. Software that supports a dosing decision is regulated as a medical device in the EU
(MDR Annex VIII rule 11), the UK and the US, and this project has not been certified as one. The full
position is at <https://erdalbirinci.github.io/SokeriLabs/disclaimer.html>.
