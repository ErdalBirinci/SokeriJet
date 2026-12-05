/**
 * SokeriJet plan engine.
 *
 * Deterministic: the same input object always produces the same plan. No clock,
 * no randomness, no network. Everything is derived from IANA offsets supplied by
 * Intl.DateTimeFormat (see timezone.js).
 *
 * Model
 * -----
 * A once-daily basal dose is a wall-clock habit. Crossing zones moves the local
 * clock under the habit, so the interval between two doses is no longer 24 h:
 *
 *   eastward  -> the next dose arrives EARLY  -> intervals shorten -> overlap
 *   westward  -> the next dose arrives LATE   -> intervals lengthen -> gap
 *
 * The ladder spreads the whole clock shift over whole days, moving the dose by
 * a bounded number of minutes per day, then returns to a 24 h interval once the
 * dose lands on the usual clock time at the destination.
 */

import { getCity } from './cities.js';
import {
  getOffsetMinutes,
  zonedTimeToUtc,
  parseDateKey,
  parseTime,
  addDaysToKey,
  dateKey,
  clockString,
  clockParts,
  instantFromKeyAndOffset,
  formatShift,
  formatDuration
} from './timezone.js';

/** Wall-clock differences at or below this are usually left alone. */
export const SAME_CLOCK_TOLERANCE_MINUTES = 120;

export const INSULIN_PROFILES = {
  'glargine-u100': {
    label: 'Insulin glargine U-100',
    suggestedStep: 60,
    note: 'Once daily, roughly 24 h of action. The ladder moves the clock only, never the dose.'
  },
  'glargine-u300': {
    label: 'Insulin glargine U-300',
    suggestedStep: 90,
    note: 'A longer, flatter profile leaves a little more room between steps.'
  },
  degludec: {
    label: 'Insulin degludec',
    suggestedStep: 120,
    note: 'A profile well beyond 24 h usually tolerates the widest steps.'
  },
  other: {
    label: 'Other / not listed',
    suggestedStep: 60,
    note: 'Conservative default. Your team may prefer a different step for your insulin.'
  }
};

export const MAX_SHIFT_OPTIONS = [30, 45, 60, 90, 120];

/** A connection may be planned for a delay of up to twelve hours. */
const MAX_DELAY_MINUTES = 720;
const MIN_LAYOVER_MINUTES = 30;
const MAX_LAYOVER_MINUTES = 1440;

export class PlannerError extends Error {}

const MINUTE = 60000;
const HOUR = 3600000;
const DAY_MINUTES = 1440;

function normalizeShift(minutes) {
  const wrapped = ((((minutes + 720) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES) - 720;
  return wrapped === -DAY_MINUTES / 2 ? 720 : wrapped;
}

function requireDate(value, label) {
  const parsed = parseDateKey(value);
  if (!parsed) throw new PlannerError(`${label} is required.`);
  return parsed;
}

function offsetAtNoon(timeZone, key) {
  const parts = parseDateKey(key);
  return getOffsetMinutes(timeZone, new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0)));
}

function keyFromOffsetInstant(instant, offsetMinutes) {
  return dateKey(instant, offsetMinutes);
}

function isAirborne(flight, instant) {
  return Boolean(flight) && flight.legs.some((leg) => instant >= leg.departure && instant < leg.arrival);
}

/**
 * Build a day row: 24 hour cells in one fixed offset, so a dose always lands in
 * the cell matching its printed clock hour.
 */
function buildDayRow({ key, offsetMinutes, doses, windows, flight, arrivalInstant, departureInstant, mode }) {
  const cells = [];
  const localDoses = doses.filter((dose) => dose.origin.dateKey === key || dose.destination.dateKey === key);

  for (let hour = 0; hour < 24; hour += 1) {
    const start = instantFromKeyAndOffset(key, hour, 0, offsetMinutes);
    const end = new Date(start.getTime() + HOUR);
    const cell = {
      hour,
      dose: null,
      overlapMinutes: 0,
      gapMinutes: 0,
      sleep: hour >= 23 || hour < 7,
      flight: isAirborne(flight, start),
      departure: false,
      arrival: false,
      now: false
    };

    if (mode === 'origin') {
      for (const dose of localDoses) {
        if (dose.origin.dateKey !== key) continue;
        const doseStart = dose.instant.getTime();
        if (doseStart >= start.getTime() && doseStart < end.getTime()) {
          cell.dose = dose;
        }
      }
      if (departureInstant && departureInstant >= start && departureInstant < end) cell.departure = true;
    } else if (mode === 'destination') {
      for (const dose of localDoses) {
        if (dose.destination.dateKey !== key) continue;
        const doseStart = dose.instant.getTime();
        if (doseStart >= start.getTime() && doseStart < end.getTime()) {
          cell.dose = dose;
        }
      }
      if (arrivalInstant && arrivalInstant >= start && arrivalInstant < end) cell.arrival = true;
      if (flight && start < flight.start) cell.flight = false;
      for (const window of windows) {
        const from = Math.max(start.getTime(), window.from.getTime());
        const to = Math.min(end.getTime(), window.to.getTime());
        if (to > from) {
          const minutes = Math.round((to - from) / MINUTE);
          if (window.type === 'overlap') cell.overlapMinutes = minutes;
          else cell.gapMinutes = minutes;
        }
      }
    }

    cells.push(cell);
  }

  const usedWindows = windows.filter((w) => {
    const dayStart = instantFromKeyAndOffset(key, 0, 0, offsetMinutes);
    const dayEnd = new Date(dayStart.getTime() + 24 * HOUR);
    return w.to > dayStart && w.from < dayEnd;
  });

  return { key, offsetMinutes, cells, doses: localDoses, windows: usedWindows, flight };
}

export function buildPlan(raw) {
  const origin = getCity(raw.originId);
  const destination = getCity(raw.destinationId);
  if (!origin) throw new PlannerError('Choose a departure city from the list.');
  if (!destination) throw new PlannerError('Choose an arrival city from the list.');

  const basalClock = parseTime(raw.basalTime);
  if (!basalClock) throw new PlannerError('Usual basal time must be a valid 24-hour time.');

  const leg1Minutes = Math.round(Number(raw.durationMinutes));
  if (!Number.isFinite(leg1Minutes) || leg1Minutes <= 0) {
    throw new PlannerError('Flight duration must be greater than zero.');
  }
  if (leg1Minutes > 60 * 60) throw new PlannerError('Flight duration looks too long — check the hours.');

  const delayMinutes = Math.min(
    MAX_DELAY_MINUTES,
    Math.max(0, Math.round(Number(raw.delayMinutes) || 0))
  );

  const connection = raw.connectionId ? getCity(raw.connectionId) : null;
  if (raw.connectionId && !connection) {
    throw new PlannerError('Connecting city not recognised. Pick one from the list or leave it empty.');
  }
  if (connection && (connection.id === origin.id || connection.id === destination.id)) {
    throw new PlannerError('The connecting city must be different from both ends of the route.');
  }
  const layoverMinutes = connection ? Math.round(Number(raw.layoverMinutes) || 0) : 0;
  const leg2Minutes = connection ? Math.round(Number(raw.secondLegMinutes) || 0) : 0;
  if (connection) {
    if (layoverMinutes < MIN_LAYOVER_MINUTES) {
      throw new PlannerError(`Allow at least ${MIN_LAYOVER_MINUTES} minutes on the ground at the connection.`);
    }
    if (layoverMinutes > MAX_LAYOVER_MINUTES) {
      throw new PlannerError('That layover is longer than 24 hours — plan the two flights separately.');
    }
    if (!Number.isFinite(leg2Minutes) || leg2Minutes <= 0) {
      throw new PlannerError('Enter the duration of the second flight.');
    }
    if (leg2Minutes > 60 * 60) throw new PlannerError('Second flight duration looks too long — check the hours.');
  }
  const totalDuration = leg1Minutes + layoverMinutes + leg2Minutes;

  const stepLimit = Number(raw.maxShiftMinutes);
  if (!MAX_SHIFT_OPTIONS.includes(stepLimit)) throw new PlannerError('Choose a valid daily step.');

  const insulinKey = INSULIN_PROFILES[raw.insulinKey] ? raw.insulinKey : 'other';
  const timeMode = raw.timeMode === 'arrival' ? 'arrival' : 'departure';

  let departureInstant;
  if (timeMode === 'arrival') {
    const arrivalDate = requireDate(raw.arrivalDate, 'Arrival date');
    const arrivalClock = parseTime(raw.arrivalTime);
    if (!arrivalClock) throw new PlannerError('Arrival time must be a valid 24-hour time.');
    const wallClock = Date.UTC(
      arrivalDate.year,
      arrivalDate.month - 1,
      arrivalDate.day,
      arrivalClock.hour,
      arrivalClock.minute
    );
    // Back-calculate the departure instant from the local arrival clock. Two
    // passes settle the case where the destination offset changes in between.
    departureInstant = new Date(wallClock - totalDuration * MINUTE);
    for (let pass = 0; pass < 3; pass += 1) {
      const candidateArrival = new Date(departureInstant.getTime() + totalDuration * MINUTE);
      const offset = getOffsetMinutes(destination.timeZone, candidateArrival);
      departureInstant = new Date(wallClock - offset * MINUTE - totalDuration * MINUTE);
    }
  } else {
    const departureDate = requireDate(raw.departureDate, 'Departure date');
    const departureClock = parseTime(raw.departureTime);
    if (!departureClock) throw new PlannerError('Departure time must be a valid 24-hour time.');
    departureInstant = zonedTimeToUtc(origin.timeZone, {
      ...departureDate,
      hour: departureClock.hour,
      minute: departureClock.minute
    });
  }
  if (Number.isNaN(departureInstant.getTime())) throw new PlannerError('That flight date does not exist.');

  departureInstant = new Date(departureInstant.getTime() + delayMinutes * MINUTE);
  const arrivalInstant = new Date(departureInstant.getTime() + totalDuration * MINUTE);
  const connectionArrival = connection ? new Date(departureInstant.getTime() + leg1Minutes * MINUTE) : null;
  const connectionDeparture = connection
    ? new Date(connectionArrival.getTime() + layoverMinutes * MINUTE)
    : null;

  const originOffset = getOffsetMinutes(origin.timeZone, departureInstant);
  const destinationOffset = getOffsetMinutes(destination.timeZone, arrivalInstant);
  const originOffsetAtArrival = getOffsetMinutes(origin.timeZone, arrivalInstant);
  const departureKey = dateKey(departureInstant, originOffset);

  const rawShift = destinationOffset - originOffset;
  const shiftMinutes = normalizeShift(rawShift);
  const absShift = Math.abs(shiftMinutes);
  const direction = shiftMinutes > 0 ? 'east' : shiftMinutes < 0 ? 'west' : 'none';

  // ---- Anchor: the most recent basal dose at home before wheels-up ----------
  let anchorInstant = null;
  for (let back = 0; back <= 3; back += 1) {
    const key = addDaysToKey(departureKey, -back);
    const parts = parseDateKey(key);
    const candidate = zonedTimeToUtc(origin.timeZone, {
      ...parts,
      hour: basalClock.hour,
      minute: basalClock.minute
    });
    if (candidate.getTime() <= departureInstant.getTime()) {
      anchorInstant = candidate;
      break;
    }
  }
  if (!anchorInstant) throw new PlannerError('Could not anchor the usual basal time before departure.');

  // ---- Ladder --------------------------------------------------------------
  const applied = absShift > SAME_CLOCK_TOLERANCE_MINUTES;
  const ladderDays = applied ? Math.ceil(absShift / stepLimit) : 0;
  const baseStep = ladderDays > 0 ? Math.floor(absShift / ladderDays) : 0;
  const remainder = ladderDays > 0 ? absShift - baseStep * ladderDays : 0;
  const steps = Array.from({ length: ladderDays }, (_, i) => baseStep + (i < remainder ? 1 : 0));
  const sign = shiftMinutes > 0 ? 1 : shiftMinutes < 0 ? -1 : 0;
  const intervals = steps.map((step) => DAY_MINUTES - sign * step);

  function makeDose(index, instant, intervalMinutes) {
    const originParts = {
      offset: getOffsetMinutes(origin.timeZone, instant),
      dateKey: dateKey(instant, getOffsetMinutes(origin.timeZone, instant)),
      clock: clockString(instant, getOffsetMinutes(origin.timeZone, instant))
    };
    const destinationParts = {
      offset: getOffsetMinutes(destination.timeZone, instant),
      dateKey: dateKey(instant, getOffsetMinutes(destination.timeZone, instant)),
      clock: clockString(instant, getOffsetMinutes(destination.timeZone, instant))
    };
    const phase = instant < departureInstant ? 'preflight' : instant < arrivalInstant ? 'inflight' : 'postflight';
    const deltaMinutes = intervalMinutes == null ? 0 : intervalMinutes - DAY_MINUTES;
    return {
      index,
      instant,
      origin: originParts,
      destination: destinationParts,
      phase,
      phaseLabel:
        phase === 'preflight' ? 'Before departure' : phase === 'inflight' ? 'In flight' : 'After landing',
      intervalMinutes,
      deltaMinutes,
      risk: intervalMinutes == null ? 'anchor' : deltaMinutes < 0 ? 'overlap' : deltaMinutes > 0 ? 'gap' : 'steady'
    };
  }

  const doses = [makeDose(0, anchorInstant, null)];
  let cursor = anchorInstant;
  for (let i = 0; i < ladderDays; i += 1) {
    const interval = intervals[i];
    cursor = new Date(cursor.getTime() + interval * MINUTE);
    doses.push(makeDose(doses.length, cursor, interval));
  }
  // Two settled 24 h doses after landing, and at least one beyond the ladder.
  let guard = 0;
  while ((cursor.getTime() < arrivalInstant.getTime() + 48 * HOUR || doses.length <= ladderDays + 1) && guard < 40) {
    cursor = new Date(cursor.getTime() + DAY_MINUTES * MINUTE);
    doses.push(makeDose(doses.length, cursor, DAY_MINUTES));
    guard += 1;
  }

  const stabilizationDose = doses[Math.min(ladderDays, doses.length - 1)];
  const stabilizationClock = stabilizationDose.destination.clock;
  const stabilizationDelta = (() => {
    const value = clockParts(stabilizationDose.instant, stabilizationDose.destination.offset).totalMinutes - basalClock.totalMinutes;
    const wrapped = ((value + 720) % DAY_MINUTES + DAY_MINUTES) % DAY_MINUTES - 720;
    return wrapped;
  })();
  const firstDoseAfterLanding = doses.find((dose) => dose.instant >= arrivalInstant) || null;
  const lastDoseBeforeDeparture = [...doses].reverse().find((dose) => dose.instant <= departureInstant) || doses[0];

  const overlapMinutes = Math.max(0, ...doses.map((dose) => (dose.intervalMinutes && dose.intervalMinutes < DAY_MINUTES ? DAY_MINUTES - dose.intervalMinutes : 0)));
  const gapMinutes = Math.max(0, ...doses.map((dose) => (dose.intervalMinutes && dose.intervalMinutes > DAY_MINUTES ? dose.intervalMinutes - DAY_MINUTES : 0)));

  // ---- Risk windows, in absolute time -------------------------------------
  const windows = [];
  for (let i = 1; i < doses.length; i += 1) {
    const dose = doses[i];
    const previous = doses[i - 1];
    if (dose.intervalMinutes == null) continue;
    if (dose.intervalMinutes < DAY_MINUTES) {
      windows.push({
        type: 'overlap',
        doseIndex: i,
        minutes: DAY_MINUTES - dose.intervalMinutes,
        from: dose.instant,
        to: new Date(previous.instant.getTime() + DAY_MINUTES * MINUTE)
      });
    } else if (dose.intervalMinutes > DAY_MINUTES) {
      windows.push({
        type: 'gap',
        doseIndex: i,
        minutes: dose.intervalMinutes - DAY_MINUTES,
        from: new Date(previous.instant.getTime() + DAY_MINUTES * MINUTE),
        to: dose.instant
      });
    }
  }

  const flightLegs = connection
    ? [
        {
          index: 1,
          from: origin,
          to: connection,
          departure: departureInstant,
          arrival: connectionArrival,
          durationMinutes: leg1Minutes
        },
        {
          index: 2,
          from: connection,
          to: destination,
          departure: connectionDeparture,
          arrival: arrivalInstant,
          durationMinutes: leg2Minutes
        }
      ]
    : [
        {
          index: 1,
          from: origin,
          to: destination,
          departure: departureInstant,
          arrival: arrivalInstant,
          durationMinutes: totalDuration
        }
      ];

  // ---- Pre-flight ---------------------------------------------------------
  const preflightDays = [];
  const anchorKeyOrigin = doses[0].origin.dateKey;
  const departureKeyOrigin = keyFromOffsetInstant(departureInstant, getOffsetMinutes(origin.timeZone, departureInstant));
  let preKey = anchorKeyOrigin;
  let preGuard = 0;
  while (preKey <= departureKeyOrigin && preGuard < 6) {
    preflightDays.push(
      buildDayRow({
        key: preKey,
        offsetMinutes: offsetAtNoon(origin.timeZone, preKey),
        doses,
        windows,
        flight: { start: departureInstant, end: arrivalInstant, legs: flightLegs },
        departureInstant,
        mode: 'origin'
      })
    );
    preKey = addDaysToKey(preKey, 1);
    preGuard += 1;
  }

  // ---- In flight, hour by hour -------------------------------------------
  const flightHours = [];
  const totalHours = Math.max(1, Math.ceil(totalDuration / 60));
  const maxRows = 32;
  const stride = totalHours > maxRows ? Math.ceil(totalHours / maxRows) : 1;
  const leg2StartMs = connectionDeparture ? connectionDeparture.getTime() : null;
  const leg1EndMs = connectionArrival ? connectionArrival.getTime() : null;
  for (let i = 0; i <= totalHours; i += stride) {
    const instant = new Date(departureInstant.getTime() + i * HOUR);
    if (instant.getTime() > arrivalInstant.getTime()) break;
    const dose = doses.find((d) => d.instant.getTime() >= instant.getTime() && d.instant.getTime() < instant.getTime() + HOUR);
    const onGround =
      connection && instant.getTime() >= leg1EndMs && instant.getTime() < leg2StartMs;
    const secondLeg =
      connection && instant.getTime() >= leg2StartMs && instant.getTime() < leg2StartMs + HOUR;
    const legLabel = !connection ? 'Nonstop' : onGround ? 'Ground' : secondLeg || instant.getTime() >= leg2StartMs ? 'Leg 2' : 'Leg 1';
    flightHours.push({
      index: i,
      elapsedMinutes: Math.min(totalDuration, i * 60),
      instant,
      originClock: clockString(instant, getOffsetMinutes(origin.timeZone, instant)),
      destinationClock: clockString(instant, getOffsetMinutes(destination.timeZone, instant)),
      dose: dose || null,
      leg: legLabel,
      ground: Boolean(onGround),
      note:
        dose
          ? 'Basal dose due'
          : i === 0
            ? 'Wheels up — set your watch to destination time'
            : onGround
              ? `Layover at ${connection.city} — ${formatDuration(layoverMinutes)} on the ground`
              : secondLeg
                ? 'Second leg — wheels up, keep the destination clock'
                : i % 4 === 0
                  ? 'Glucose check'
                  : i % 2 === 0
                    ? 'Water and a walk down the aisle'
                    : ''
    });
  }

  // ---- After landing ------------------------------------------------------
  const arrivalOffset = destinationOffset;
  const arrivalKeyDest = keyFromOffsetInstant(arrivalInstant, arrivalOffset);
  const lastKeyDest = keyFromOffsetInstant(doses[doses.length - 1].instant, destinationOffset);
  const postflightDays = [];
  let postKey = arrivalKeyDest;
  let postGuard = 0;
  while (postKey <= lastKeyDest && postGuard < 20) {
    postflightDays.push(
      buildDayRow({
        key: postKey,
        offsetMinutes: offsetAtNoon(destination.timeZone, postKey),
        doses,
        windows,
        flight: { start: departureInstant, end: arrivalInstant, legs: flightLegs },
        arrivalInstant,
        mode: 'destination'
      })
    );
    postKey = addDaysToKey(postKey, 1);
    postGuard += 1;
  }

  // ---- Pre-flight task schedule ------------------------------------------
  const taskSpecs = [
    ['letter', 14, 'Ask your diabetes team for a travel letter', 'A one-page letter names your insulin, devices and needles for security and pharmacies.'],
    ['supplies', 7, 'Work through the supply checklist', 'Order sensors, needles and hypo supplies early enough to replace a short delivery.'],
    ['devices', 3, 'Set device clocks, alarms and high/low alerts', 'Add a second alarm at the destination clock time for the first days after landing.'],
    ['pack', 1, 'Pack insulin and devices in your carry-on', 'Cabin temperature only: never in checked baggage, never against a cooling block.'],
    ['lastdose', 0, 'Note the exact time of your last dose at home', 'SokeriJet anchors the whole ladder to that dose, so write it down.'],
    ['glucose', 0, 'Put fast carbs in the seat pocket, not the overhead bin', 'Treat a low before it becomes a search for a bag.']
  ];
  const preflightTasks = taskSpecs.map(([id, leadDays, label, detail]) => {
    const dueKey = addDaysToKey(departureKey, -leadDays);
    const parts = parseDateKey(dueKey);
    const dueInstant = zonedTimeToUtc(origin.timeZone, { ...parts, hour: 9, minute: 0 });
    return {
      id,
      label,
      detail,
      dueKey,
      dueInstant,
      dueClock: clockString(dueInstant, getOffsetMinutes(origin.timeZone, dueInstant)),
      urgent: leadDays <= 1
    };
  });

  // ---- Notes --------------------------------------------------------------
  const notes = [];
  if (direction === 'none' && Math.abs(rawShift) >= DAY_MINUTES) {
    notes.push('Your two cities sit a full day apart on the clock: the same wall-clock time applies, so no ladder is needed.');
  }
  if (!applied) {
    notes.push(
      `A ${formatShift(shiftMinutes)} change is inside the ${SAME_CLOCK_TOLERANCE_MINUTES / 60}-hour tolerance, so the plan keeps your usual clock time and a 24-hour interval.`
    );
  } else if (direction === 'east') {
    notes.push(
      `Eastbound: each dose arrives up to ${Math.max(...steps)} minutes early, so up to ${overlapMinutes} minutes of two doses overlap. This is the window to watch for low glucose.`
    );
  } else if (direction === 'west') {
    notes.push(
      `Westbound: each interval stretches by up to ${Math.max(...steps)} minutes, leaving up to ${gapMinutes} minutes with less basal coverage. Watch for high glucose and check ketones if you feel unwell.`
    );
  }
  if (applied && ladderDays > 7) {
    notes.push('The ladder is longer than a week. Split trips, or ask your team whether a faster step is appropriate for your insulin.');
  }
  if (destinationOffset !== offsetAtNoon(destination.timeZone, addDaysToKey(departureKey, 7))) {
    notes.push('A daylight-saving change falls near your travel dates at the destination. Re-check the plan once the local rule switches.');
  }
  if (originOffset !== originOffsetAtArrival) {
    notes.push('Your home zone changes its clocks while you are away, so the return leg will need its own plan.');
  }
  if (Math.abs(stabilizationDelta) > 2) {
    notes.push(
      `The ladder lands ${Math.abs(stabilizationDelta)} minutes ${stabilizationDelta > 0 ? 'after' : 'before'} your usual clock time because of a daylight-saving change. Adjust the first settled dose by hand.`
    );
  }
  if (delayMinutes > 0) {
    notes.push(
      `This plan already includes the ${delayMinutes}-minute delay: departure is ${clockString(departureInstant, originOffset)} ${origin.city} time and arrival is ${clockString(arrivalInstant, destinationOffset)} ${destination.city} time. The ladder still runs from the last dose you took at home, so check which dose now falls on the ground.`
    );
  }
  if (timeMode === 'arrival') {
    notes.push(
      `Departure was back-calculated from a ${clockString(arrivalInstant, destinationOffset)} local arrival at ${destination.city}. Re-check it if the airline changes the schedule.`
    );
  }
  if (connection) {
    notes.push(
      `Connection via ${connection.city}: the in-flight table includes the ${formatDuration(layoverMinutes)} ground stop. The basal clock does not pause on the ground.`
    );
  }

  const departureParts = parseDateKey(departureKey) || { year: 1970, month: 1, day: 1 };
  const tripDays = Math.max(
    1,
    Math.round(
      (Date.UTC(...toYmd(raw.returnDate)) - Date.UTC(departureParts.year, departureParts.month - 1, departureParts.day)) /
        (24 * HOUR)
    ) || 1
  );

  return {
    input: {
      originId: origin.id,
      destinationId: destination.id,
      departureDate: departureKey,
      departureTime: clockString(departureInstant, originOffset),
      timeMode,
      arrivalDate: dateKey(arrivalInstant, destinationOffset),
      arrivalTime: clockString(arrivalInstant, destinationOffset),
      durationMinutes: leg1Minutes,
      secondLegMinutes: leg2Minutes,
      layoverMinutes,
      connectionId: connection ? connection.id : null,
      delayMinutes,
      basalTime: raw.basalTime,
      maxShiftMinutes: stepLimit,
      insulinKey,
      returnDate: raw.returnDate
    },
    origin,
    destination,
    connection: connection ? { city: connection, layoverMinutes } : null,
    flight: {
      departureInstant,
      arrivalInstant,
      durationMinutes: totalDuration,
      leg1Minutes,
      leg2Minutes,
      layoverMinutes,
      delayMinutes,
      timeMode,
      legs: flightLegs,
      departureKey,
      arrivalKey: arrivalKeyDest,
      departureLocal: clockString(departureInstant, originOffset),
      arrivalLocal: clockString(arrivalInstant, destinationOffset),
      departureOffset: originOffset,
      arrivalOffset: destinationOffset,
      originOffsetAtArrival
    },
    shift: { raw: rawShift, minutes: shiftMinutes, absMinutes: absShift, direction },
    ladder: {
      applied,
      days: ladderDays,
      stepMinutes: steps.length ? Math.max(...steps) : 0,
      steps,
      intervals,
      overlapMinutes,
      gapMinutes,
      toleranceMinutes: SAME_CLOCK_TOLERANCE_MINUTES
    },
    basal: { clock: raw.basalTime, totalMinutes: basalClock.totalMinutes },
    insulin: { key: insulinKey, ...INSULIN_PROFILES[insulinKey] },
    anchor: doses[0],
    lastDoseBeforeDeparture,
    firstDoseAfterLanding,
    stabilization: {
      dose: stabilizationDose,
      clock: stabilizationClock,
      deltaMinutes: stabilizationDelta,
      daysAfterArrival: (stabilizationDose.instant.getTime() - arrivalInstant.getTime()) / (24 * HOUR)
    },
    doses,
    windows,
    preflight: { days: preflightDays, tasks: preflightTasks },
    inflight: { hours: flightHours, totalHours },
    postflight: { days: postflightDays },
    tripDays,
    notes
  };
}

function toYmd(key) {
  const parts = parseDateKey(key);
  if (!parts) return [1970, 0, 1];
  return [parts.year, parts.month - 1, parts.day];
}

export function shiftDirectionLabel(direction) {
  if (direction === 'east') return 'Eastbound';
  if (direction === 'west') return 'Westbound';
  return 'Same clock';
}
