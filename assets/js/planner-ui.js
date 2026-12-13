/**
 * Planner UI: reads the form, calls the pure engine, renders the plan.
 * No framework, no build step, no network.
 */
import { CITIES, getCity, cityFromLabel } from './cities.js';
import { buildPlan, PlannerError, INSULIN_PROFILES } from './planner.js';
import { buildChecklist } from './checklist.js';
import { downloadCalendar } from './ics.js';
import {
  formatDateKey,
  formatDuration,
  formatShift,
  formatOffset,
  addDaysToKey,
  daysBetweenKeys,
  pad
} from './timezone.js';

const STORAGE_KEY = 'sokerijet.plan.v3';
const PACKED_KEY = 'sokerijet.packed.v1';
const $ = (selector) => document.querySelector(selector);
const output = $('#plan-output');
const form = $('#plan-form');
const formError = $('#form-error');

let currentPlan = null;
let currentChecklist = null;
let exampleMode = false;
let packed = new Set(readJSON(PACKED_KEY, []));

function setExampleMode(value) {
  exampleMode = value;
  const title = $('#plan-title');
  if (title) title.textContent = value ? 'Example plan' : 'Your plan';
  const note = $('#plan-example');
  if (note) note.hidden = !value;
  const formNote = $('#form-example');
  if (formNote) formNote.hidden = !value;
  const section = $('#plan');
  if (section) section.setAttribute('aria-label', value ? 'Example basal insulin plan' : 'Your basal insulin plan');
}

/** Show the date the plan will use, so a US-style field cannot surprise you. */
function syncDatePreviews() {
  document.querySelectorAll('[data-date-preview]').forEach((node) => {
    const input = field(node.dataset.datePreview);
    const value = input?.value;
    if (!value) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    const parsed = new Date(`${value}T12:00:00Z`);
    node.hidden = false;
    node.textContent = Number.isNaN(parsed.getTime())
      ? ''
      : `In the plan: ${formatDateKey(value, 'short')} ${parsed.getUTCFullYear()}`;
  });
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage may be unavailable — the plan still works */
  }
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function todayKey(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function defaults() {
  const departure = todayKey(21);
  return {
    origin: 'Istanbul, Turkey',
    destination: 'New York, United States',
    departureDate: departure,
    departureTime: '09:30',
    arrivalDate: departure,
    arrivalTime: '15:00',
    timeMode: 'departure',
    delay: '0',
    durationHours: 11,
    durationMinutes: 15,
    connection: '',
    layoverHours: '',
    layoverMinutes: '',
    leg2Hours: '',
    leg2Minutes: '',
    basalTime: '22:00',
    insulinKey: 'glargine-u100',
    maxShift: '60',
    returnDate: todayKey(33),
    bolus: 3,
    sensorDays: '10',
    tdd: 44,
    cgm: true
  };
}

/* ------------------------------------------------------------------ form */

function field(name) {
  return form.elements.namedItem(name);
}

function setForm(state) {
  field('origin').value = state.origin;
  field('destination').value = state.destination;
  field('timeMode').value = state.timeMode === 'arrival' ? 'arrival' : 'departure';
  field('departureDate').value = state.departureDate;
  field('departureTime').value = state.departureTime;
  field('arrivalDate').value = state.arrivalDate || state.departureDate;
  field('arrivalTime').value = state.arrivalTime || '15:00';
  field('delay').value = String(state.delay ?? '0');
  field('durationHours').value = state.durationHours;
  field('durationMinutes').value = state.durationMinutes;
  field('connection').value = state.connection || '';
  field('layoverHours').value = state.layoverHours ?? '';
  field('layoverMinutes').value = state.layoverMinutes ?? '';
  field('leg2Hours').value = state.leg2Hours ?? '';
  field('leg2Minutes').value = state.leg2Minutes ?? '';
  field('basalTime').value = state.basalTime;
  field('insulinKey').value = state.insulinKey;
  field('maxShift').value = String(state.maxShift);
  field('returnDate').value = state.returnDate;
  field('bolus').value = state.bolus;
  field('sensorDays').value = String(state.sensorDays);
  field('tdd').value = state.tdd;
  field('cgm').checked = Boolean(state.cgm);
  syncTimeMode();
}

function readForm() {
  return {
    origin: field('origin').value,
    destination: field('destination').value,
    timeMode: field('timeMode').value === 'arrival' ? 'arrival' : 'departure',
    departureDate: field('departureDate').value,
    departureTime: field('departureTime').value,
    arrivalDate: field('arrivalDate').value,
    arrivalTime: field('arrivalTime').value,
    delay: field('delay').value,
    durationHours: Number(field('durationHours').value || 0),
    durationMinutes: Number(field('durationMinutes').value || 0),
    connection: field('connection').value,
    layoverHours: field('layoverHours').value,
    layoverMinutes: field('layoverMinutes').value,
    leg2Hours: field('leg2Hours').value,
    leg2Minutes: field('leg2Minutes').value,
    basalTime: field('basalTime').value,
    insulinKey: field('insulinKey').value,
    maxShift: field('maxShift').value,
    returnDate: field('returnDate').value,
    bolus: Number(field('bolus').value || 0),
    sensorDays: field('sensorDays').value,
    tdd: Number(field('tdd').value || 0),
    cgm: field('cgm').checked
  };
}

function syncTimeMode() {
  const mode = field('timeMode').value === 'arrival' ? 'arrival' : 'departure';
  document.querySelectorAll('[data-time-mode]').forEach((node) => {
    node.hidden = node.dataset.timeMode !== mode;
  });
  // A delay belongs to a known departure. When the arrival is the known
  // clock, the delay is already in the time the user typed.
  const delayField = field('delay')?.closest('.field');
  if (delayField) delayField.hidden = mode === 'arrival';
  const durationGrid = field('delay')?.closest('.field-grid');
  if (durationGrid) durationGrid.classList.toggle('field-grid--single', mode === 'arrival');
}

function durationFromFields(hoursValue, minutesValue, label) {
  const hoursRaw = String(hoursValue ?? '').trim();
  const minutesRaw = String(minutesValue ?? '').trim();
  if (!hoursRaw && !minutesRaw) throw new PlannerError(`Enter the ${label}.`);
  const hours = Number(hoursRaw || 0);
  const minutes = Number(minutesRaw || 0);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 24 || minutes < 0 || minutes > 55) {
    throw new PlannerError(`Enter the ${label} in whole hours and minutes.`);
  }
  return hours * 60 + minutes;
}

function toPlanInput(state) {
  const origin = cityFromLabel(state.origin);
  const destination = cityFromLabel(state.destination);
  if (!origin) throw new PlannerError('Departure city not recognised. Pick a city, country or airport code from the list.');
  if (!destination) throw new PlannerError('Arrival city not recognised. Pick a city, country or airport code from the list.');
  const connectionInput = String(state.connection || '').trim();
  const connection = connectionInput ? cityFromLabel(connectionInput) : null;
  if (connectionInput && !connection) {
    throw new PlannerError('Connecting city not recognised. Pick one from the list or leave it empty.');
  }
  const durationMinutes = Math.round(state.durationHours * 60 + state.durationMinutes);
  if (!durationMinutes || durationMinutes <= 0) throw new PlannerError('Enter the flight duration.');

  // A stop is never guessed: both numbers must come from the form.
  const layoverMinutes = connection
    ? durationFromFields(state.layoverHours, state.layoverMinutes, 'time on the ground at the connection')
    : 0;
  const secondLegMinutes = connection
    ? durationFromFields(state.leg2Hours, state.leg2Minutes, 'duration of the second flight')
    : 0;

  return {
    originId: origin.id,
    destinationId: destination.id,
    timeMode: state.timeMode,
    departureDate: state.departureDate,
    departureTime: state.departureTime,
    arrivalDate: state.arrivalDate,
    arrivalTime: state.arrivalTime,
    delayMinutes: state.timeMode === 'arrival' ? 0 : Number(state.delay || 0),
    durationMinutes,
    connectionId: connection ? connection.id : null,
    layoverMinutes,
    secondLegMinutes,
    basalTime: state.basalTime,
    maxShiftMinutes: Number(state.maxShift),
    insulinKey: state.insulinKey,
    returnDate: state.returnDate
  };
}

/* -------------------------------------------------------------- share URL */

function cityId(label) {
  const city = cityFromLabel(label);
  return city ? city.id : '';
}

function stateToSearch(state) {
  const params = new URLSearchParams();
  const set = (key, value) => {
    if (value !== '' && value != null) params.set(key, String(value));
  };
  set('from', cityId(state.origin));
  set('to', cityId(state.destination));
  set('mode', state.timeMode);
  if (state.timeMode === 'arrival') {
    set('arriveDate', state.arrivalDate);
    set('arriveTime', state.arrivalTime);
  } else {
    set('date', state.departureDate);
    set('time', state.departureTime);
    set('delay', state.delay);
  }
  set('dur', Math.round(state.durationHours * 60 + state.durationMinutes));
  const via = cityId(state.connection);
  set('via', via);
  if (via) {
    set('layover', Math.round(Number(state.layoverHours || 0) * 60 + Number(state.layoverMinutes || 0)));
    set('leg2', Math.round(Number(state.leg2Hours || 0) * 60 + Number(state.leg2Minutes || 0)));
  }
  set('basal', state.basalTime);
  set('step', state.maxShift);
  set('insulin', state.insulinKey);
  set('back', state.returnDate);
  set('bolus', state.bolus);
  set('tdd', state.tdd);
  set('sensor', state.sensorDays);
  set('cgm', state.cgm ? '1' : '0');
  return params;
}

function parseShareDuration(value, part) {
  if (value === null || value === '') return '';
  const total = Number(value);
  if (!Number.isFinite(total) || total < 0) return '';
  return part === 'hours' ? Math.floor(total / 60) : Math.round(total % 60);
}

function stateFromSearch(search) {
  const params = new URLSearchParams(search);
  const resolveCity = (value) => getCity(value || '') || cityFromLabel(value || '');
  const origin = resolveCity(params.get('from'));
  const destination = resolveCity(params.get('to'));
  const byMode = params.get('mode') === 'arrival' ? 'arrival' : 'departure';
  const date = params.get('date') || '';
  const arrivalDate = params.get('arriveDate') || '';
  const anchorDate = byMode === 'arrival' ? arrivalDate || date : date;
  if (!origin || !destination || !/^\d{4}-\d{2}-\d{2}$/.test(anchorDate)) return null;
  const duration = Math.max(0, Number(params.get('dur') || 0));
  const connection = resolveCity(params.get('via'));
  return {
    ...defaults(),
    origin: origin.label,
    destination: destination.label,
    timeMode: byMode,
    departureDate: date || arrivalDate,
    departureTime: params.get('time') || '09:30',
    arrivalDate: arrivalDate || date,
    arrivalTime: params.get('arriveTime') || '15:00',
    delay: params.get('delay') || '0',
    durationHours: Math.floor(duration / 60),
    durationMinutes: duration % 60,
    connection: connection ? connection.label : '',
    layoverHours: connection ? parseShareDuration(params.get('layover'), 'hours') : '',
    layoverMinutes: connection ? parseShareDuration(params.get('layover'), 'minutes') : '',
    leg2Hours: connection ? parseShareDuration(params.get('leg2'), 'hours') : '',
    leg2Minutes: connection ? parseShareDuration(params.get('leg2'), 'minutes') : '',
    basalTime: params.get('basal') || '22:00',
    maxShift: params.get('step') || '60',
    insulinKey: params.get('insulin') || 'glargine-u100',
    returnDate: params.get('back') || todayKey(33),
    bolus: params.get('bolus') ?? 3,
    tdd: params.get('tdd') ?? 44,
    sensorDays: params.get('sensor') || '10',
    cgm: params.get('cgm') !== '0'
  };
}

function syncUrl(state) {
  if (!/^https?:$/.test(window.location.protocol)) return;
  const search = stateToSearch(state).toString();
  const next = `${window.location.pathname}?${search}${window.location.hash}`;
  try {
    window.history.replaceState(null, '', next);
  } catch {
    /* the plan still works if history is unavailable */
  }
}

/* --------------------------------------------------------------- render */

function render(state) {
  let plan;
  try {
    plan = buildPlan(toPlanInput(state));
  } catch (error) {
    formError.hidden = false;
    formError.textContent = error instanceof PlannerError ? error.message : 'That plan could not be built. Check the inputs.';
    if (currentPlan) output.classList.add('is-stale');
    return;
  }
  formError.hidden = true;
  output.classList.remove('is-stale');

  const tripDays = Math.max(1, plan.tripDays || 1);
  const checklist = buildChecklist({
    tripDays,
    bolusPerDay: state.bolus,
    sensorDays: Number(state.sensorDays),
    hasCgm: state.cgm,
    totalDailyUnits: state.tdd
  });

  currentPlan = plan;
  currentChecklist = checklist;
  plan.tripDays = tripDays;

  output.innerHTML = [
    summaryBlock(plan),
    routeBlock(plan),
    verdictBlock(plan),
    ladderBlock(plan),
    preflightBlock(plan),
    inflightBlock(plan),
    postflightBlock(plan),
    checklistBlock(checklist),
    clinicianBlock(plan),
    safetyBlock(plan)
  ].join('');

  bindChecklist();
  bindActions();
  // An untouched worked example is not the visitor's plan: do not save it or
  // write it into a shareable URL, or a reload would mislabel it.
  if (!exampleMode) {
    writeJSON(STORAGE_KEY, state);
    syncUrl(state);
  }

  const tripRoute = $('#trip-route');
  const tripMeta = $('#trip-meta');
  if (tripRoute && tripMeta) {
    tripRoute.textContent = `${plan.origin.city} → ${plan.destination.city}`;
    tripMeta.textContent = `${formatDateKey(plan.flight.departureKey, 'short')} · ${formatDuration(plan.flight.durationMinutes)} · ${plan.ladder.applied ? `${plan.ladder.days} day ladder` : 'no ladder'}`;
  }

  const status = $('#plan-status');
  if (status) {
    status.textContent = plan.ladder.applied
      ? `Plan updated. ${plan.ladder.days} day ladder, settling at ${plan.stabilization.clock} local time.`
      : `Plan updated. No ladder needed; keep a 24 hour interval.`;
  }
}

function summaryBlock(plan) {
  const settled = plan.stabilization;
  const first = plan.firstDoseAfterLanding;
  return `
    <div class="kpis">
      <div class="kpi">
        <span class="kpi__label">Clock shift</span>
        <strong class="kpi__value">${plan.shift.minutes === 0 ? '0h' : formatShift(plan.shift.minutes)}</strong>
        <span class="kpi__note">${plan.shift.direction === 'east' ? 'Eastbound' : plan.shift.direction === 'west' ? 'Westbound' : 'Same clock'}</span>
      </div>
      <div class="kpi">
        <span class="kpi__label">Ladder</span>
        <strong class="kpi__value">${plan.ladder.applied ? `${plan.ladder.days} day${plan.ladder.days === 1 ? '' : 's'}` : 'None'}</strong>
        <span class="kpi__note">${plan.ladder.applied ? `${plan.ladder.stepMinutes} min per day` : `Inside the ${plan.ladder.toleranceMinutes / 60} h tolerance`}</span>
      </div>
      <div class="kpi">
        <span class="kpi__label">First dose after landing</span>
        <strong class="kpi__value">${first ? first.destination.clock : '—'}</strong>
        <span class="kpi__note">${first ? formatDateKey(first.destination.dateKey, 'short') : 'No dose in window'}</span>
      </div>
      <div class="kpi">
        <span class="kpi__label">Settles at</span>
        <strong class="kpi__value">${settled.clock}</strong>
        <span class="kpi__note">${formatDateKey(settled.dose.destination.dateKey, 'short')} · local time</span>
      </div>
    </div>`;
}

function routeBlock(plan) {
  return `
    <div class="route">
      <div class="route__end">
        <span class="route__city">${esc(plan.origin.city)}</span>
        <strong class="route__time">${plan.flight.departureLocal}</strong>
        <span class="route__meta">${formatDateKey(plan.flight.departureKey, 'short')} · ${formatOffset(plan.flight.departureOffset)}</span>
      </div>
      <div class="route__mid">
        <span class="route__duration">${formatDuration(plan.flight.durationMinutes)}</span>
        <span class="route__arc" aria-hidden="true"><svg viewBox="0 0 120 24" preserveAspectRatio="none"><path d="M2 20 Q 60 -6 118 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 4"/><circle cx="2" cy="20" r="2.4" fill="currentColor"/><circle cx="118" cy="20" r="2.4" fill="currentColor"/></svg></span>
        <span class="route__meta">${plan.connection ? `via ${esc(plan.connection.city.city)} · ${formatDuration(plan.connection.layoverMinutes)} on the ground` : plan.insulin.label}</span>
        ${plan.connection ? `<span class="route__meta route__meta--sub">${formatDuration(plan.flight.leg1Minutes)} + ${formatDuration(plan.flight.leg2Minutes)} flying · ${esc(plan.insulin.label)}</span>` : ''}
      </div>
      <div class="route__end route__end--end">
        <span class="route__city">${esc(plan.destination.city)}</span>
        <strong class="route__time">${plan.flight.arrivalLocal}</strong>
        <span class="route__meta">${formatDateKey(plan.flight.arrivalKey, 'short')} · ${formatOffset(plan.flight.arrivalOffset)}</span>
      </div>
    </div>`;
}

function verdictBlock(plan) {
  const shift = Math.abs(plan.shift.minutes);
  let tone = 'steady';
  let title;
  let body;

  if (!plan.ladder.applied) {
    title = plan.shift.minutes === 0 ? 'One clock, one dose time.' : 'No ladder needed for this route.';
    body =
      shift === 0
        ? 'Both cities keep the same clock. Take your basal dose at your usual time, and keep the 24-hour interval.'
        : `A ${formatShift(plan.shift.minutes)} change is shorter than the ${plan.ladder.toleranceMinutes / 60}-hour tolerance this planner applies. Stay on your usual clock time and keep a 24-hour interval; check with your team if your control is tight.`;
  } else if (plan.shift.direction === 'east') {
    tone = 'east';
    title = `Move earlier by ${plan.ladder.stepMinutes} minutes a day, for ${plan.ladder.days} days.`;
    body = `Eastbound, the local clock runs ahead of your body. Each ladder dose arrives ${plan.ladder.stepMinutes} minutes early, so up to ${plan.ladder.overlapMinutes} minutes of two doses sit on top of each other — the stretch where a low is most likely.`;
  } else {
    tone = 'west';
    title = `Move later by ${plan.ladder.stepMinutes} minutes a day, for ${plan.ladder.days} days.`;
    body = `Westbound, the local clock falls behind your body. Each interval stretches to ${formatDuration(plan.ladder.intervals[0])}, leaving up to ${plan.ladder.gapMinutes} minutes with less basal coverage — the stretch where glucose drifts up.`;
  }

  return `
    <div class="verdict verdict--${tone}">
      <div class="verdict__body">
        <span class="chip chip--${tone}">${plan.shift.direction === 'east' ? 'Eastbound' : plan.shift.direction === 'west' ? 'Westbound' : 'No shift'}${shift ? ` · ${formatShift(plan.shift.minutes)}` : ''}</span>
        <h2 class="verdict__title">${esc(title)}</h2>
        <p class="verdict__text">${esc(body)}</p>
        <p class="verdict__sub">${esc(plan.insulin.note)}</p>
      </div>
      <dl class="verdict__facts">
        <div><dt>Last dose at home</dt><dd>${plan.anchor.origin.clock} <span>${formatDateKey(plan.anchor.origin.dateKey, 'short')}</span></dd></div>
        <div><dt>Settles on</dt><dd>${plan.stabilization.clock} <span>${formatDateKey(plan.stabilization.dose.destination.dateKey, 'short')}</span></dd></div>
        <div><dt>Days after landing</dt><dd>${plan.stabilization.daysAfterArrival <= 0 ? 'On landing' : `+${Math.ceil(plan.stabilization.daysAfterArrival)}`}</dd></div>
        ${plan.flight.delayMinutes ? `<div><dt>Delay included</dt><dd>+${plan.flight.delayMinutes} min</dd></div>` : ''}
        ${plan.flight.timeMode === 'arrival' ? `<div><dt>Input</dt><dd>Arrival time <span>departure back-calculated</span></dd></div>` : ''}
      </dl>
    </div>`;
}

function deltaChip(dose) {
  if (dose.intervalMinutes == null) return '<span class="delta delta--anchor">anchor</span>';
  if (dose.deltaMinutes === 0) return '<span class="delta">24h</span>';
  const mins = Math.abs(dose.deltaMinutes);
  const text = `${dose.deltaMinutes > 0 ? '+' : '\u2212'}${mins}m`;
  return `<span class="delta delta--${dose.risk}" title="${dose.risk === 'overlap' ? 'Two doses overlap' : 'Longer gap between doses'}">${text}</span>`;
}

function ladderBlock(plan) {
  const rows = plan.doses
    .map(
      (dose) => `
      <tr class="${dose.risk === 'overlap' ? 'row--overlap' : dose.risk === 'gap' ? 'row--gap' : ''}">
        <td class="tnum" data-label="#">${String(dose.index).padStart(2, '0')}</td>
        <td data-label="Phase"><span class="phase phase--${dose.phase}">${dose.phaseLabel}</span></td>
        <td class="tnum" data-label="Home time"><span class="cell-stack"><strong>${dose.origin.clock}</strong><span class="cell-sub">${formatDateKey(dose.origin.dateKey, 'short')}</span></span></td>
        <td class="tnum" data-label="At destination"><span class="cell-stack"><strong>${dose.destination.clock}</strong><span class="cell-sub">${formatDateKey(dose.destination.dateKey, 'short')}</span></span></td>
        <td class="tnum" data-label="Interval">${dose.intervalMinutes == null ? '—' : formatDuration(dose.intervalMinutes)}</td>
        <td data-label="vs 24 h">${deltaChip(dose)}</td>
      </tr>`
    )
    .join('');

  return `
    <section class="block" id="ladder">
      <header class="block__head">
        <div>
          <p class="eyebrow">Dose ladder</p>
          <h3>The whole plan, dose by dose</h3>
        </div>
        <p class="block__note">Times are real wall clocks: the left pair is the clock at home, the right pair is the clock wherever you are standing.</p>
      </header>
      <div class="table-wrap">
        <table class="table table--ladder">
          <caption class="sr-only">Dose ladder: home clock, destination clock, interval since the previous dose and deviation from 24 hours</caption>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Phase</th>
              <th scope="col">Home time</th>
              <th scope="col">At destination</th>
              <th scope="col">Interval</th>
              <th scope="col">vs 24 h</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <ul class="legend">
        <li><span class="swatch swatch--dose"></span>Dose</li>
        <li><span class="swatch swatch--overlap"></span>Overlap window</li>
        <li><span class="swatch swatch--gap"></span>Gap window</li>
        <li><span class="swatch swatch--sleep"></span>Sleep</li>
        <li><span class="swatch swatch--flight"></span>In flight</li>
      </ul>
    </section>`;
}

function ribbon(row, mode) {
  const cells = row.cells
    .map((cell) => {
      let kind = '';
      let label = `${pad(cell.hour)}:00`;
      if (cell.dose) {
        kind = 'dose';
        label += ` — basal dose at ${mode === 'origin' ? cell.dose.origin.clock : cell.dose.destination.clock}`;
      } else if (cell.overlapMinutes) {
        kind = 'overlap';
        label += ` — ${cell.overlapMinutes} min of dose overlap`;
      } else if (cell.gapMinutes) {
        kind = 'gap';
        label += ` — ${cell.gapMinutes} min with less basal coverage`;
      } else if (mode === 'origin' && cell.departure) {
        kind = 'flight';
        label += ' — departure';
      } else if (cell.flight) {
        kind = 'flight';
        label += ' — in flight';
      } else if (mode === 'destination' && cell.arrival) {
        kind = 'arrival';
        label += ' — landing';
      } else if (cell.sleep) {
        kind = 'sleep';
        label += ' — night';
      }
      return `<span class="cell cell--${kind || 'base'}" title="${label}"><i></i></span>`;
    })
    .join('');
  const marked = row.cells.filter((cell) => cell.dose || cell.overlapMinutes || cell.gapMinutes || cell.arrival || cell.departure).length;
  const label = `${formatDateKey(row.key, 'short')} hour strip${marked ? '' : ', nothing scheduled'}`;
  return `<div class="ribbon" role="img" aria-label="${label}">${cells}</div>`;
}

function dayRows(days, mode) {
  return days
    .map((row) => {
      const doses = row.doses
        .filter((dose) => (mode === 'origin' ? dose.origin.dateKey : dose.destination.dateKey) === row.key)
        .map((dose) => (mode === 'origin' ? dose.origin.clock : dose.destination.clock));
      const arrivals = row.cells.filter((c) => c.arrival).length;
      const overlaps = row.cells.reduce((sum, c) => sum + c.overlapMinutes, 0);
      const gaps = row.cells.reduce((sum, c) => sum + c.gapMinutes, 0);
      const notes = [];
      if (doses.length) notes.push(`Dose ${doses.join(' & ')}`);
      if (arrivals) notes.push('Landing');
      if (overlaps) notes.push(`${overlaps} min overlap`);
      if (gaps) notes.push(`${gaps} min gap`);
      if (row.cells.some((c) => c.departure)) notes.push('Wheels up');
      return `
        <li class="day">
          <div class="day__head">
            <strong>${formatDateKey(row.key, 'short')}</strong>
            <span class="day__zone">${formatOffset(row.offsetMinutes)}</span>
          </div>
          ${ribbon(row, mode)}
          <p class="day__notes">${notes.length ? notes.map(esc).join(' · ') : 'Keep the usual routine'}</p>
        </li>`;
    })
    .join('');
}

function preflightBlock(plan) {
  const tasks = plan.preflight.tasks
    .map(
      (task) => `
      <li class="task ${task.urgent ? 'task--urgent' : ''}">
        <span class="task__when">${formatDateKey(task.dueKey, 'short')}<small>${task.dueClock}</small></span>
        <span class="task__body"><strong>${esc(task.label)}</strong><small>${esc(task.detail)}</small></span>
      </li>`
    )
    .join('');

  return `
    <section class="block" id="before">
      <header class="block__head">
        <div>
          <p class="eyebrow">Phase 01 · Before departure</p>
          <h3>Pack, document, then anchor the clock</h3>
        </div>
        <p class="block__note">The ladder starts from the last dose you take at home. Everything before that is preparation.</p>
      </header>
      <ul class="days">${dayRows(plan.preflight.days, 'origin')}</ul>
      <ol class="tasks">${tasks}</ol>
    </section>`;
}

function inflightBlock(plan) {
  const rows = plan.inflight.hours
    .map(
      (hour) => `
      <tr class="${hour.dose ? 'row--dose' : ''}${hour.ground ? ' row--ground' : ''}">
        <td class="tnum" data-label="Elapsed">+${hour.index}h</td>
        <td class="tnum" data-label="Home clock">${hour.originClock}</td>
        <td class="tnum" data-label="Destination"><strong>${hour.destinationClock}</strong></td>
        <td data-label="Leg"><span class="legchip legchip--${hour.ground ? 'ground' : hour.leg === 'Leg 2' ? 'leg2' : 'leg1'}">${esc(hour.leg)}</span></td>
        <td data-label="Aboard">${esc(hour.note) || '<span class="muted">—</span>'}</td>
      </tr>`
    )
    .join('');

  return `
    <section class="block" id="inflight">
      <header class="block__head">
        <div>
          <p class="eyebrow">Phase 02 · In flight</p>
          <h3>${formatDuration(plan.flight.durationMinutes)} door to door, watch set forward</h3>
        </div>
        <p class="block__note">Set a second clock to destination time at boarding. A dose inside the journey is taken at the destination clock shown here${plan.connection ? ', including the ground stop' : ''}.</p>
      </header>
      <div class="flightbar">
        <span class="flightbar__label">${plan.flight.departureLocal} ${esc(plan.origin.city)}</span>
        <span class="flightbar__track" aria-hidden="true"><i></i></span>
        <span class="flightbar__label flightbar__label--end">${plan.flight.arrivalLocal} ${esc(plan.destination.city)}</span>
      </div>
      ${plan.connection ? `<p class="flightbar__via">via ${esc(plan.connection.city.city)} · ${formatDuration(plan.connection.layoverMinutes)} on the ground · second leg ${formatDuration(plan.flight.leg2Minutes)}</p>` : ''}
      <div class="table-wrap table-wrap--scroll" role="region" aria-label="Hour-by-hour clocks for the journey" tabindex="0">
        <table class="table table--compact">
          <caption class="sr-only">Hour-by-hour clocks for the journey, with the leg and any basal dose</caption>
          <thead>
            <tr><th scope="col">Elapsed</th><th scope="col">Home clock</th><th scope="col">Destination clock</th><th scope="col">Leg</th><th scope="col">Aboard</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
}

function clinicianBlock(plan) {
  const facts = [
    ['Route', `${plan.origin.city} → ${plan.destination.city}${plan.connection ? ` via ${plan.connection.city.city}` : ''}`],
    ['Flight', `${formatDuration(plan.flight.durationMinutes)} door to door${plan.flight.delayMinutes ? ` · +${plan.flight.delayMinutes} min delay` : ''}`],
    ['Basal insulin', plan.insulin.label],
    ['Usual hour at home', plan.basal.clock],
    ['Clock shift', `${formatShift(plan.shift.minutes)} ${plan.shift.direction}`],
    ['Tolerance applied', `${plan.ladder.toleranceMinutes / 60} h`],
    ['Ladder', plan.ladder.applied ? `${plan.ladder.days} days, max ${plan.ladder.stepMinutes} min/day` : 'None'],
    ['Overlap / gap', `${plan.ladder.overlapMinutes} min / ${plan.ladder.gapMinutes} min`],
    ['First dose after landing', plan.firstDoseAfterLanding ? `${plan.firstDoseAfterLanding.destination.clock} local, ${formatDateKey(plan.firstDoseAfterLanding.destination.dateKey, 'short')}` : '—'],
    ['Settled dose', `${plan.stabilization.clock} local (${Math.abs(plan.stabilization.deltaMinutes)} min ${plan.stabilization.deltaMinutes >= 0 ? 'after' : 'before'} usual)`]
  ];
  const rows = plan.doses
    .map(
      (dose) => `<tr>
        <td class="tnum">${String(dose.index).padStart(2, '0')}</td>
        <td class="tnum">${dose.origin.dateKey} ${dose.origin.clock}</td>
        <td class="tnum">${dose.destination.dateKey} ${dose.destination.clock}</td>
        <td class="tnum">${dose.intervalMinutes ? formatDuration(dose.intervalMinutes) : 'anchor'}</td>
        <td>${dose.intervalMinutes ? (dose.risk === 'overlap' ? 'Early — overlap' : dose.risk === 'gap' ? 'Late — gap' : '24 h') : 'Last home dose'}</td>
      </tr>`
    )
    .join('');

  return `
    <section class="block block--clinician" id="clinician">
      <header class="block__head">
        <div>
          <p class="eyebrow">For your clinician</p>
          <h3>One-page review sheet</h3>
        </div>
        <p class="block__note">Print this page and take it to the appointment. It restates the inputs and the arithmetic; it does not choose a dose.</p>
      </header>
      <div class="clinician">
        <dl class="clinician__facts">
          ${facts.map(([term, value]) => `<div><dt>${esc(term)}</dt><dd>${esc(value)}</dd></div>`).join('')}
        </dl>
        <div class="table-wrap">
          <table class="table table--compact clinician__table">
            <caption class="sr-only">Dose-by-dose ladder for clinical review</caption>
            <thead><tr><th scope="col">#</th><th scope="col">Home clock</th><th scope="col">Destination clock</th><th scope="col">Interval</th><th scope="col">Note</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="clinician__sign">
          <span>Reviewed by</span>
          <span>Date</span>
          <span>Notes</span>
        </div>
        <ul class="clinician__refs">
          <li><a href="https://diabetes.org/advocacy/know-your-rights/air-travel-and-diabetes" target="_blank" rel="noopener noreferrer">American Diabetes Association — air travel and diabetes</a></li>
          <li><a href="https://www.diabetes.org.uk/living-with-diabetes/life-with-diabetes/travel" target="_blank" rel="noopener noreferrer">Diabetes UK — travelling with diabetes</a></li>
          <li><a href="https://travelhealthpro.org.uk/factsheet/4/diabetes" target="_blank" rel="noopener noreferrer">NaTHNaC — diabetes and travel factsheet</a></li>
        </ul>
      </div>
    </section>`;
}

function postflightBlock(plan) {
  return `
    <section class="block" id="after">
      <header class="block__head">
        <div>
          <p class="eyebrow">Phase 03 · After landing</p>
          <h3>One shift per day until the clock is yours again</h3>
        </div>
        <p class="block__note">Coloured hours are the windows this plan creates. They are not extra insulin — they are where the interval is not 24 hours.</p>
      </header>
      <ul class="days">${dayRows(plan.postflight.days, 'destination')}</ul>
    </section>`;
}

function checklistBlock(checklist) {
  const groups = checklist.groups
    .map(
      (group) => `
      <div class="supplygroup">
        <header class="supplygroup__head">
          <div>
            <h4>${esc(group.title)}</h4>
            <p>${esc(group.kicker)}</p>
          </div>
          <span class="supplygroup__count">${group.items.length} lines</span>
        </header>
        <p class="supplygroup__note">${esc(group.note)}</p>
        <ul class="supplylist">
          ${group.items
            .map(
              (item) => `
            <li>
              <label class="supply">
                <input type="checkbox" data-pack="${item.id}" ${packed.has(item.id) ? 'checked' : ''}>
                <span class="supply__box" aria-hidden="true"></span>
                <span class="supply__label">
                  <strong>${esc(item.label)}${item.critical ? ' <em class="dot" title="Do not fly without it"></em>' : ''}</strong>
                  <small>${esc(item.detail)}</small>
                </span>
                <span class="supply__qty">${esc(String(item.quantity))}${item.unit ? `<em>${esc(item.unit)}</em>` : ''}</span>
              </label>
            </li>`
            )
            .join('')}
        </ul>
      </div>`
    )
    .join('');

  return `
    <section class="block" id="checklist">
      <header class="block__head">
        <div>
          <p class="eyebrow">Supplies · ${checklist.tripDays} day trip</p>
          <h3>Everything the trip length actually demands</h3>
        </div>
        <div class="packed">
          <strong id="packed-count">0</strong>
          <span>of ${checklist.totals.items} packed</span>
        </div>
      </header>
      <div class="supplygrid">${groups}</div>
    </section>`;
}

function safetyBlock(plan) {
  const notes = plan.notes.length
    ? `<ul class="notes">${plan.notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>`
    : '';
  return `
    <section class="block block--safety" id="safety">
      <div class="safety">
        <p class="eyebrow">Read before you fly</p>
        <h3>This is a timing model, not a prescription.</h3>
        <p>SokeriJet moves the <em>clock</em>, never the dose. It cannot see your glucose, your insulin sensitivity, your other medication or what you eat on the plane. Take the plan to the clinician who manages your diabetes before you use it for a real trip.</p>
        ${notes}
        <div class="actions">
          <button class="btn btn--primary" type="button" data-action="print">Print the plan</button>
          <button class="btn btn--ghost" type="button" data-action="ics">Download .ics</button>
          <button class="btn btn--ghost" type="button" data-action="copy">Copy summary</button>
          <button class="btn btn--ghost" type="button" data-action="share">Copy plan link</button>
          <button class="btn btn--quiet" type="button" data-action="return">Plan the return leg</button>
        </div>
      </div>
    </section>`;
}

/* --------------------------------------------------------------- actions */

function updatePackedCount() {
  const counter = $('#packed-count');
  if (!counter || !currentChecklist) return;
  const ids = currentChecklist.groups.flatMap((g) => g.items.map((i) => i.id));
  const done = ids.filter((id) => packed.has(id)).length;
  counter.textContent = String(done);
  const wrap = counter.closest('.packed');
  if (wrap) wrap.classList.toggle('is-complete', done === ids.length);
}

function bindChecklist() {
  output.querySelectorAll('input[data-pack]').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.checked) packed.add(input.dataset.pack);
      else packed.delete(input.dataset.pack);
      writeJSON(PACKED_KEY, [...packed]);
      updatePackedCount();
    });
  });
  updatePackedCount();
}

function summaryText(plan) {
  const lines = [
    'SokeriJet — basal insulin travel plan',
    `${plan.origin.city} → ${plan.destination.city}`,
    `${formatDateKey(plan.flight.departureKey, 'full')} ${plan.flight.departureLocal} (${formatOffset(plan.flight.departureOffset)})`,
    `Arrive ${formatDateKey(plan.flight.arrivalKey, 'full')} ${plan.flight.arrivalLocal} (${formatOffset(plan.flight.arrivalOffset)})`,
    `${plan.connection ? `Via ${plan.connection.city.city}, ${formatDuration(plan.connection.layoverMinutes)} on the ground · ` : ''}Flight ${formatDuration(plan.flight.durationMinutes)} · clock shift ${formatShift(plan.shift.minutes)} ${plan.shift.direction}${plan.flight.delayMinutes ? ` · delay +${plan.flight.delayMinutes} min included` : ''}`,
    plan.ladder.applied
      ? `Ladder: ${plan.ladder.days} days, up to ${plan.ladder.stepMinutes} min per day; settles at ${plan.stabilization.clock} local`
      : 'No ladder: keep your usual clock time and a 24-hour interval',
    '',
    'Doses (home clock / destination clock):',
    ...plan.doses.map(
      (dose) =>
        `  ${String(dose.index).padStart(2, '0')}  ${dose.origin.dateKey} ${dose.origin.clock}  /  ${dose.destination.dateKey} ${dose.destination.clock}  ${dose.intervalMinutes ? formatDuration(dose.intervalMinutes) : 'anchor'}`
    ),
    '',
    'Take your usual prescribed dose. Timing only. Review with your diabetes team.'
  ];
  return lines.join('\n');
}

function bindActions() {
  output.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', async () => {
      const action = button.dataset.action;
      if (!currentPlan) return;
      if (action === 'print') {
        window.print();
      } else if (action === 'ics') {
        downloadCalendar(currentPlan, `sokerijet-${currentPlan.origin.city.toLowerCase().replace(/\W+/g, '-')}-${currentPlan.destination.city.toLowerCase().replace(/\W+/g, '-')}.ics`);
      } else if (action === 'copy') {
        const text = summaryText(currentPlan);
        try {
          await navigator.clipboard.writeText(text);
          const original = button.textContent;
          button.textContent = 'Copied';
          setTimeout(() => {
            button.textContent = original;
          }, 1600);
        } catch {
          window.prompt('Copy the plan', text);
        }
      } else if (action === 'share') {
        const url = window.location.href;
        try {
          await navigator.clipboard.writeText(url);
          const original = button.textContent;
          button.textContent = 'Link copied';
          setTimeout(() => {
            button.textContent = original;
          }, 1600);
        } catch {
          window.prompt('Copy the plan link', url);
        }
      } else if (action === 'return') {
        const state = readForm();
        const outboundDeparture = state.departureDate;
        const tripLength = Math.max(1, daysBetweenKeys(outboundDeparture, state.returnDate) || 7);
        const next = {
          ...state,
          origin: state.destination,
          destination: state.origin,
          departureDate: state.returnDate,
          returnDate: addDaysToKey(state.returnDate, tripLength)
        };
        setForm(next);
        render(next);
        document.getElementById('plan').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });
}

/* ----------------------------------------------------------------- wiring */

function renderFromForm() {
  const state = readForm();
  render(state);
}

function init() {
  const datalist = $('#city-options');
  if (datalist) {
    datalist.innerHTML = CITIES.map(
      (city) => `<option value="${esc(city.label)}"${city.code ? ` label="${esc(city.code)}"` : ''}></option>`
    ).join('');
  }

  const linked = stateFromSearch(window.location.search);
  const stored = readJSON(STORAGE_KEY, null);
  const storedState = stored && stored.origin && stored.destination ? stored : null;
  const state = linked || storedState || defaults();
  setForm(state);
  setExampleMode(!linked && !storedState);
  syncDatePreviews();

  document.querySelectorAll('input[name="timeMode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      syncTimeMode();
      renderFromForm();
    });
  });

  document.querySelectorAll('[data-role="insulin-hint"]').forEach((node) => {
    const sync = () => {
      const profile = INSULIN_PROFILES[field('insulinKey').value] || INSULIN_PROFILES.other;
      node.textContent = `${profile.label} — suggested step ${profile.suggestedStep} min/day.`;
    };
    field('insulinKey').addEventListener('change', sync);
    sync();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    renderFromForm();
    $('#plan')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  let timer = null;
  form.addEventListener('input', () => {
    setExampleMode(false);
    syncDatePreviews();
    clearTimeout(timer);
    timer = setTimeout(renderFromForm, 180);
  });
  form.addEventListener('change', () => {
    setExampleMode(false);
    syncDatePreviews();
    clearTimeout(timer);
    renderFromForm();
  });

  $('#swap').addEventListener('click', () => {
    const origin = field('origin').value;
    field('origin').value = field('destination').value;
    field('destination').value = origin;
    setExampleMode(false);
    renderFromForm();
  });

  $('#use-example').addEventListener('click', () => {
    setForm(defaults());
    setExampleMode(true);
    syncDatePreviews();
    renderFromForm();
  });

  $('#edit-trip').addEventListener('click', () => {
    const origin = field('origin');
    origin.scrollIntoView({ behavior: 'smooth', block: 'center' });
    origin.focus({ preventScroll: true });
  });

  render(state);
}

init();
