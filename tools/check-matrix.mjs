/**
 * 201 x 201 engine matrix.
 *
 * Every ordered city pair is exercised. Plans are built once per unique IANA
 * zone pair (the arithmetic depends only on the zones and the date), so 40,401
 * pairs are checked without paying for 40,401 identical ladders.
 *
 * Run: node tools/check-matrix.mjs
 */
import { CITIES } from '../assets/js/cities.js';
import { buildPlan } from '../assets/js/planner.js';
import { getOffsetMinutes } from '../assets/js/timezone.js';

const BASE = {
  departureDate: '2026-06-15',
  departureTime: '09:00',
  durationMinutes: 480,
  basalTime: '22:00',
  maxShiftMinutes: 60,
  insulinKey: 'glargine-u100',
  returnDate: '2026-07-01'
};

const MINUTE = 60000;
const CLOCK = /^\d{2}:\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

let failures = 0;
let plans = 0;
const cache = new Map();

function fail(label, extra = '') {
  failures += 1;
  console.log(`  FAIL  ${label} ${extra}`);
}

function checkPlan(label, plan, origin, destination) {
  const expectedShift = (() => {
    const departure = plan.flight.departureInstant;
    const arrival = plan.flight.arrivalInstant;
    const raw = getOffsetMinutes(destination.timeZone, arrival) - getOffsetMinutes(origin.timeZone, departure);
    const wrapped = ((((raw + 720) % 1440) + 1440) % 1440) - 720;
    return wrapped === -720 ? 720 : wrapped;
  })();

  if (plan.shift.minutes !== expectedShift) fail(`${label}: shift`, `${plan.shift.minutes} vs ${expectedShift}`);
  if (plan.origin.id !== origin.id || plan.destination.id !== destination.id) fail(`${label}: city identity`);
  if (Math.round((plan.flight.arrivalInstant - plan.flight.departureInstant) / MINUTE) !== BASE.durationMinutes) {
    fail(`${label}: elapsed flight time`);
  }
  if (!plan.doses.every((dose, index) => index === 0 || dose.instant > plan.doses[index - 1].instant)) {
    fail(`${label}: doses are not strictly increasing`);
  }
  if (!plan.doses.every((dose) => CLOCK.test(dose.origin.clock) && CLOCK.test(dose.destination.clock))) {
    fail(`${label}: a dose clock is malformed`);
  }
  if (!plan.doses.every((dose) => DATE.test(dose.origin.dateKey) && DATE.test(dose.destination.dateKey))) {
    fail(`${label}: a dose date is malformed`);
  }
  if (plan.ladder.applied && plan.ladder.steps.reduce((sum, step) => sum + step, 0) !== plan.shift.absMinutes) {
    fail(`${label}: steps do not sum to the shift`);
  }
  if (plan.ladder.applied && plan.ladder.days !== Math.ceil(plan.shift.absMinutes / BASE.maxShiftMinutes)) {
    fail(`${label}: ladder length`);
  }
  if (plan.ladder.applied && plan.windows.length !== plan.ladder.days) {
    fail(`${label}: one window per ladder day`, `${plan.windows.length} vs ${plan.ladder.days}`);
  }
  if (plan.postflight.days[0].key !== plan.flight.arrivalKey) fail(`${label}: postflight starts on arrival`);
  if (plan.doses.at(-1).destination.dateKey !== plan.postflight.days.at(-1).key) {
    fail(`${label}: postflight ends on the last dose`);
  }
}

const started = Date.now();
for (const origin of CITIES) {
  for (const destination of CITIES) {
    const zoneKey = `${origin.timeZone}|${destination.timeZone}`;
    let plan = cache.get(zoneKey);
    if (!plan) {
      try {
        plan = buildPlan({ ...BASE, originId: origin.id, destinationId: destination.id });
      } catch (error) {
        fail(`${origin.label} -> ${destination.label}`, error.message);
        cache.set(zoneKey, null);
        continue;
      }
      plans += 1;
      cache.set(zoneKey, plan);
      checkPlan(`${origin.city} -> ${destination.city}`, plan, origin, destination);
    }
    if (!plan) continue;
  }
}

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
const pairs = CITIES.length * CITIES.length;
console.log(`\n${pairs.toLocaleString('en')} city pairs · ${plans.toLocaleString('en')} unique zone pairs · ${elapsed}s`);
console.log(failures === 0 ? 'Matrix passed.' : `${failures} matrix check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
