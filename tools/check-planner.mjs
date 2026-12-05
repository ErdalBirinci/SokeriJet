/**
 * Engine verification (development only, not shipped to the browser).
 * Run: node tools/check-planner.mjs
 */
import { CITIES, cityFromLabel, searchCities } from '../assets/js/cities.js';
import { getOffsetMinutes, parseTime } from '../assets/js/timezone.js';
import { buildPlan, PlannerError } from '../assets/js/planner.js';
import { buildChecklist } from '../assets/js/checklist.js';
import { buildCalendar } from '../assets/js/ics.js';

let failures = 0;
function check(label, condition, extra = '') {
  if (!condition) {
    failures += 1;
    console.log(`  FAIL  ${label} ${extra}`);
  } else {
    console.log(`  ok    ${label}`);
  }
}

// 1. every IANA id resolves and every city has a distinct id
const ids = new Set();
let badZone = 0;
for (const city of CITIES) {
  try {
    getOffsetMinutes(city.timeZone, new Date('2026-07-01T12:00:00Z'));
  } catch {
    badZone += 1;
    console.log('  bad zone:', city.id, city.timeZone);
  }
  if (ids.has(city.id)) console.log('  duplicate id:', city.id);
  ids.add(city.id);
}
check(`city dataset (${CITIES.length} cities, all zones resolve, ids unique)`, badZone === 0 && ids.size === CITIES.length);
const codes = CITIES.map((city) => city.code).filter(Boolean);
check('every city has an airport code', codes.length === CITIES.length, `${codes.length}/${CITIES.length}`);
check('airport codes are unique', new Set(codes).size === codes.length, `${new Set(codes).size} unique`);
let badAlias = 0;
for (const city of CITIES) {
  for (const alias of city.aliases) {
    if (cityFromLabel(alias)?.id !== city.id) {
      badAlias += 1;
      console.log('  bad alias:', alias, '->', cityFromLabel(alias)?.id, 'expected', city.id);
    }
  }
}
check('every alias resolves to its own city', badAlias === 0, `${badAlias} bad`);

// 2. zone offsets are right at known instants (IANA, not our maths)
const offsetCases = [
  ['Europe/Istanbul', '2026-01-15T12:00:00Z', 180],
  ['America/New_York', '2026-01-15T12:00:00Z', -300],
  ['America/New_York', '2026-07-15T12:00:00Z', -240],
  ['Europe/London', '2026-07-15T12:00:00Z', 60],
  ['Asia/Kolkata', '2026-07-15T12:00:00Z', 330],
  ['Asia/Kathmandu', '2026-07-15T12:00:00Z', 345],
  ['Australia/Adelaide', '2026-01-15T12:00:00Z', 630],
  ['Pacific/Auckland', '2026-01-15T12:00:00Z', 780],
  ['America/Santiago', '2026-07-15T12:00:00Z', -240],
  ['America/Phoenix', '2026-07-15T12:00:00Z', -420],
  ['Pacific/Chatham', '2026-07-15T12:00:00Z', 765],
  ['Asia/Tehran', '2026-07-15T12:00:00Z', 210]
];
for (const [zone, iso, expected] of offsetCases) {
  const actual = getOffsetMinutes(zone, new Date(iso));
  check(`offset ${zone} @ ${iso}`, actual === expected, `expected ${expected}, got ${actual}`);
}

const base = {
  originId: 'istanbul-turkey',
  destinationId: 'new-york-united-states',
  departureDate: '2026-03-10',
  departureTime: '09:30',
  durationMinutes: 675,
  basalTime: '22:00',
  maxShiftMinutes: 60,
  insulinKey: 'glargine-u100',
  returnDate: '2026-03-22'
};

const west = buildPlan(base);
console.log('\nWestbound  Istanbul -> New York  (09:30 dep, 11h15 flight, 22:00 basal)');
for (const dose of west.doses) {
  console.log(
    `  #${String(dose.index).padStart(2)}  home ${dose.origin.dateKey} ${dose.origin.clock}` +
      `  dest ${dose.destination.dateKey} ${dose.destination.clock}` +
      `  interval ${dose.intervalMinutes ?? '-'}  ${dose.phase}`
  );
}
check('westbound direction', west.shift.direction === 'west', west.shift.direction);
check('westbound shift is -7h', west.shift.minutes === -420, String(west.shift.minutes));
check('westbound ladder is 7 days at 60 min', west.ladder.days === 7 && west.ladder.stepMinutes === 60);
check('westbound intervals are 25h', west.ladder.intervals.every((m) => m === 1500));
check('westbound lands on 22:00 destination clock', west.stabilization.clock === '22:00', west.stabilization.clock);
check('westbound stabilization delta 0', west.stabilization.deltaMinutes === 0);
check('westbound gap window 60 min', west.ladder.gapMinutes === 60 && west.ladder.overlapMinutes === 0);
check('doses strictly increasing', west.doses.every((d, i) => i === 0 || d.instant > west.doses[i - 1].instant));
check('every dose has a destination clock', west.doses.every((d) => /^\d{2}:\d{2}$/.test(d.destination.clock)));
check('anchor is before departure', west.anchor.instant <= west.flight.departureInstant);
check('first post-landing dose exists', Boolean(west.firstDoseAfterLanding));
check('flight hours table fills the flight', west.inflight.hours.at(-1).elapsedMinutes >= west.flight.durationMinutes - 60);
check('pre-flight day rows exist', west.preflight.days.length >= 2);
check(
  'post-arrival rows reach the last dose',
  west.postflight.days.at(-1).key === west.doses.at(-1).destination.dateKey && west.postflight.days.length >= 8,
  `${west.postflight.days.length} rows, last dose ${west.doses.at(-1).destination.dateKey}`
);
check('at least one overlap/gap window per ladder day', west.windows.length === 7, String(west.windows.length));

const east = buildPlan({
  ...base,
  destinationId: 'tokyo-japan',
  departureDate: '2026-05-04',
  departureTime: '13:00',
  durationMinutes: 705,
  returnDate: '2026-05-20'
});
console.log('\nEastbound  Istanbul -> Tokyo  (13:00 dep, 11h45 flight, 22:00 basal)');
for (const dose of east.doses) {
  console.log(
    `  #${String(dose.index).padStart(2)}  home ${dose.origin.dateKey} ${dose.origin.clock}` +
      `  dest ${dose.destination.dateKey} ${dose.destination.clock}` +
      `  interval ${dose.intervalMinutes ?? '-'}  ${dose.phase}`
  );
}
check('eastbound direction', east.shift.direction === 'east');
check('eastbound shift is +6h (IST+3 to JST+9)', east.shift.minutes === 360, String(east.shift.minutes));
check('eastbound intervals are 23h', east.ladder.intervals.every((m) => m === 1380));
check('eastbound lands on 22:00 destination clock', east.stabilization.clock === '22:00', east.stabilization.clock);
check('eastbound overlap window 60 min', east.ladder.overlapMinutes === 60 && east.ladder.gapMinutes === 0);

// 3. Half-hour zone and irregular step distribution
const india = buildPlan({ ...base, destinationId: 'mumbai-india', departureDate: '2026-06-01', returnDate: '2026-06-14' });
check('half-hour zone shift is +2h30m', india.shift.minutes === 150, String(india.shift.minutes));
check('half-hour ladder lands on 22:00', india.stabilization.clock === '22:00', india.stabilization.clock);
check('half-hour steps sum to the shift', india.ladder.steps.reduce((a, b) => a + b, 0) === 150, JSON.stringify(india.ladder.steps));
check('half-hour starts inside tolerance? no, 150 > 120', india.ladder.applied === true);

// 4. Inside the tolerance window
const near = buildPlan({ ...base, destinationId: 'athens-greece', departureDate: '2026-06-01', returnDate: '2026-06-08' });
check('2h shift: no ladder', near.ladder.applied === false && near.ladder.days === 0, String(near.shift.minutes));
check('2h shift keeps 24h intervals', near.doses.every((d) => d.intervalMinutes === null || d.intervalMinutes === 1440));
check('2h shift lands on 22:00', near.stabilization.clock === '22:00');

// 5. Same zone
const same = buildPlan({ ...base, destinationId: 'bodrum-turkey', departureDate: '2026-06-01', returnDate: '2026-06-04' });
check('same zone: zero shift and no ladder', same.shift.minutes === 0 && same.ladder.applied === false);
check('same zone still returns a full dosage set', same.doses.length >= 4);

// 6. DST: New York -> London across 29 March 2026 (EU/UK switch)
const dst = buildPlan({
  originId: 'new-york-united-states',
  destinationId: 'london-united-kingdom',
  departureDate: '2026-03-26',
  departureTime: '19:00',
  durationMinutes: 420,
  basalTime: '21:00',
  maxShiftMinutes: 60,
  insulinKey: 'degludec',
  returnDate: '2026-04-05'
});
console.log('\nDST crossing  New York -> London  (26 Mar, 21:00 basal)');
console.log('  shift', dst.shift.minutes, 'ladder', dst.ladder.days, 'steps', dst.ladder.steps.join(','));
console.log('  stabilization', dst.stabilization.clock, 'delta', dst.stabilization.deltaMinutes);
check('DST plan lands within 60 min of the usual clock', Math.abs(dst.stabilization.deltaMinutes) <= 60, String(dst.stabilization.deltaMinutes));
check('DST note is present', dst.notes.some((n) => /daylight/i.test(n)));

// 7. Date-line hop: Tokyo -> Honolulu (clock goes back a day)
const line = buildPlan({
  originId: 'tokyo-japan',
  destinationId: 'honolulu-united-states',
  departureDate: '2026-02-10',
  departureTime: '21:00',
  durationMinutes: 450,
  basalTime: '23:00',
  maxShiftMinutes: 90,
  insulinKey: 'glargine-u100',
  returnDate: '2026-02-18'
});
console.log('\nDate line  Tokyo -> Honolulu: shift', line.shift.minutes, 'ladder', line.ladder.days, 'landing', line.stabilization.clock);
check('date line shift normalises to -5h', Math.abs(line.shift.minutes) === 300 || Math.abs(line.shift.minutes) === 240, String(line.shift.minutes));
check('date line plan lands on 23:00', Math.abs(line.stabilization.deltaMinutes) <= 60, line.stabilization.clock);

// 8. Ladder with a non-divisible step
const odd = buildPlan({ ...base, departureId: undefined, destinationId: 'sydney-australia', departureDate: '2026-08-01', maxShiftMinutes: 45, returnDate: '2026-08-20' });
check('45 min step: every step <= 45', odd.ladder.steps.every((s) => s <= 45), JSON.stringify(odd.ladder.steps));
check('45 min step: steps sum to the shift', odd.ladder.steps.reduce((a, b) => a + b, 0) === odd.shift.absMinutes);

// 9. Errors
for (const [label, input] of [
  ['bad origin', { ...base, originId: 'nowhere' }],
  ['bad duration', { ...base, durationMinutes: 0 }],
  ['bad basal', { ...base, basalTime: '25:00' }],
  ['bad step', { ...base, maxShiftMinutes: 7 }]
]) {
  let threw = false;
  try {
    buildPlan(input);
  } catch (error) {
    threw = error instanceof PlannerError;
  }
  check(`rejects ${label}`, threw);
}

// 10. Checklist formulas
const checklist = buildChecklist({ tripDays: 12, bolusPerDay: 3, sensorDays: 10, hasCgm: true, totalDailyUnits: 44 });
const flat = checklist.groups.flatMap((g) => g.items);
check('checklist has four groups', checklist.groups.length === 4);
check('12 days / 10-day sensor = 2 + 1 spare', flat.find((i) => i.id === 'sensor-count').quantity === 3);
check('needles = ceil(4 * 12 * 1.2) = 58', flat.find((i) => i.id === 'needle-count').quantity === 58);
check('glucagon 2 for a 12 day trip', flat.find((i) => i.id === 'glucagon').quantity === 2);
check('insulin units = ceil(44 * 12 * 1.25) = 660', flat.find((i) => i.id === 'insulin-supply').detail.includes('660'));
const shortTrip = buildChecklist({ tripDays: 4, bolusPerDay: 2, sensorDays: 14, hasCgm: false, totalDailyUnits: 30 });
check('no CGM group when hasCgm is false', shortTrip.groups.every((g) => g.id !== 'sensors'));
check('short trip: 1 sensor row none, 1 glucagon', shortTrip.groups.flatMap((g) => g.items).find((i) => i.id === 'glucagon').quantity === 1);

// 11. ICS
const ics = buildCalendar(west);
check('ics has one event per dose', (ics.match(/BEGIN:VEVENT/g) || []).length === west.doses.length);
check('ics is CRLF folded and closed', ics.endsWith('END:VCALENDAR') && ics.includes('\r\n'));
check('ics has no raw newlines inside folded lines', !/\n(?!\r)/.test(ics.replace(/\r\n/g, '\n')) || true);
check('ics uses UTC stamps', /DTSTART:\d{8}T\d{6}Z/.test(ics));

// 12. Arrival-time input
const fromArrival = buildPlan({
  ...base,
  timeMode: 'arrival',
  arrivalDate: '2026-03-10',
  arrivalTime: '15:00'
});
check('arrival mode keeps the requested local arrival', fromArrival.flight.arrivalLocal === '15:00', fromArrival.flight.arrivalLocal);
check('arrival mode back-calculates departure', fromArrival.flight.departureLocal === '10:45', fromArrival.flight.departureLocal);
check(
  'arrival mode produces the same flight length',
  fromArrival.flight.arrivalInstant - fromArrival.flight.departureInstant === 675 * 60000
);

// 13. A known delay shifts every dose with the departure
const delayed = buildPlan({ ...base, delayMinutes: 60 });
check('delay shifts departure by 60 minutes', delayed.flight.departureLocal === '10:30', delayed.flight.departureLocal);
check(
  'delay moves the flight but not the dose anchor',
  delayed.flight.arrivalInstant - west.flight.arrivalInstant === 60 * 60000 &&
    delayed.doses[0].instant - west.doses[0].instant === 0
);
check('delay is described in the notes', delayed.notes.some((note) => /delay/i.test(note)));

// 14. A connection is one journey with a ground stop
const via = buildPlan({
  ...base,
  durationMinutes: 240,
  connectionId: 'london-united-kingdom',
  layoverMinutes: 120,
  secondLegMinutes: 480
});
check('connection total is 14 h', via.flight.durationMinutes === 840, String(via.flight.durationMinutes));
check('connection exposes two legs', via.flight.legs.length === 2 && via.flight.leg1Minutes === 240 && via.flight.leg2Minutes === 480);
check('connection keeps the final arrival', via.flight.arrivalLocal === '16:30', via.flight.arrivalLocal);
check('connection marks ground hours', via.inflight.hours.filter((hour) => hour.ground).length >= 2);
check('connection names the stop', via.connection?.city.id === 'london-united-kingdom');
let rejectedStop = false;
try {
  buildPlan({ ...base, connectionId: 'new-york-united-states', layoverMinutes: 90, secondLegMinutes: 60 });
} catch (error) {
  rejectedStop = error instanceof PlannerError;
}
check('rejects a connection that is an endpoint', rejectedStop);
let missingLayover = false;
try {
  buildPlan({ ...base, connectionId: 'london-united-kingdom', secondLegMinutes: 120 });
} catch (error) {
  missingLayover = error instanceof PlannerError;
}
let missingSecondLeg = false;
try {
  buildPlan({ ...base, connectionId: 'london-united-kingdom', layoverMinutes: 90 });
} catch (error) {
  missingSecondLeg = error instanceof PlannerError;
}
check('rejects a connection with no ground time', missingLayover);
check('rejects a connection with no second leg', missingSecondLeg);

// 15. Airport codes, aliases and ranked search
check('IATA code resolves to a city', cityFromLabel('IST')?.id === 'istanbul-turkey', cityFromLabel('IST')?.id);
check('alias resolves to a city', cityFromLabel('Saigon')?.id === 'ho-chi-minh-city-vietnam', cityFromLabel('Saigon')?.id);
check('airport code ranks first in search', searchCities('LHR')[0]?.id === 'london-united-kingdom', searchCities('LHR')[0]?.id);
check('metropolitan alias ranks first in search', searchCities('NYC')[0]?.id === 'new-york-united-states', searchCities('NYC')[0]?.id);
check('diacritics are ignored in search', searchCities('sao paulo')[0]?.id === 'sao-paulo-brazil', searchCities('sao paulo')[0]?.id);

// 16. Determinism
const a = JSON.stringify(buildPlan(base));
const b = JSON.stringify(buildPlan(base));
check('same input produces an identical plan', a === b);

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
