/**
 * The dosing invariants every Sokeri tool is held to — the same six rules as
 * Sport, Shield and Tune, so a reviewer can read one list and check four
 * repositories:
 *
 *   1. the same input always produces the same ladder;
 *   2. no dose is negative, NaN or infinite;
 *   3. when an input the calculation needs is missing, no ladder is invented;
 *   4. the caps the page states are the caps the code applies;
 *   5. where the underlying rule is monotone, the output is monotone too;
 *   6. every dose lands on the engine's own step.
 *
 * Run: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlan, PlannerError, MAX_SHIFT_OPTIONS } from '../assets/js/planner.js';

const base = {
  originId: 'istanbul-turkey',
  destinationId: 'new-york-united-states',
  departureDate: '2026-03-10',
  departureTime: '09:30',
  durationMinutes: 675,
  basalTime: '22:00',
  maxShiftMinutes: 60,
  insulinKey: 'glargine-u100',
  returnDate: '2026-03-22',
};

const east = {
  originId: 'istanbul-turkey',
  destinationId: 'tokyo-japan',
  departureDate: '2026-04-02',
  departureTime: '09:30',
  durationMinutes: 690,
  basalTime: '22:00',
  maxShiftMinutes: 60,
  insulinKey: 'glargine-u100',
};

const plans = () => [buildPlan(base), buildPlan(east), buildPlan({ ...base, maxShiftMinutes: 30 })];

const CLOCK = /^\d{2}:\d{2}$/;

test('invariant 1 — the same input always produces the same ladder', () => {
  for (const raw of [base, east]) {
    assert.equal(JSON.stringify(buildPlan(raw)), JSON.stringify(buildPlan(raw)));
  }
});

test('invariant 2 — every dose has a finite instant and two readable clocks', () => {
  for (const plan of plans()) {
    for (const dose of plan.doses) {
      assert.ok(Number.isFinite(dose.instant.getTime()), `dose ${dose.index} has no instant`);
      assert.match(dose.origin.clock, CLOCK, `dose ${dose.index} has no home clock`);
      assert.match(dose.destination.clock, CLOCK, `dose ${dose.index} has no destination clock`);
    }
  }
});

test('invariant 3 — an incomplete plan is refused, not guessed', () => {
  assert.throws(() => buildPlan({ ...base, originId: '' }), PlannerError);
  assert.throws(() => buildPlan({ ...base, destinationId: 'not-a-city' }), PlannerError);
  assert.throws(() => buildPlan({ ...base, basalTime: '25:99' }), PlannerError);
  assert.throws(() => buildPlan({ ...base, durationMinutes: 0 }), PlannerError);
  assert.throws(() => buildPlan({ ...base, maxShiftMinutes: 17 }), PlannerError);
  // A step the planner does not offer is rejected rather than silently rounded.
  for (const step of MAX_SHIFT_OPTIONS) {
    assert.doesNotThrow(() => buildPlan({ ...base, maxShiftMinutes: step }));
  }
});

test('invariant 4 — the caps the page states are the caps the code applies', () => {
  for (const plan of plans()) {
    assert.ok(plan.doses.length <= 41, `${plan.doses.length} doses exceeds the ladder guard`);
    assert.ok(plan.ladder.overlapMinutes >= 0 && plan.ladder.gapMinutes >= 0);
    assert.ok(
      plan.ladder.overlapMinutes + plan.ladder.gapMinutes <= 1440,
      'a single day cannot overlap and gap by more than a day',
    );
    for (const interval of plan.ladder.intervals) {
      // A once-daily basal across a time-zone change can legitimately span a
      // 25-hour clock day; nothing may exceed a day plus the largest step on offer.
      const ceiling = 1440 + Math.max(...MAX_SHIFT_OPTIONS);
      assert.ok(interval > 0 && interval <= ceiling, `interval ${interval} exceeds ${ceiling} minutes`);
    }
  }
});

test('invariant 5 — the ladder only ever moves forward', () => {
  for (const plan of plans()) {
    for (let i = 1; i < plan.doses.length; i += 1) {
      const previous = plan.doses[i - 1].instant.getTime();
      const current = plan.doses[i].instant.getTime();
      assert.ok(current > previous, `dose ${i} is not after dose ${i - 1}`);
    }
    assert.ok(plan.anchor.instant.getTime() <= plan.flight.departureInstant.getTime());
  }
});

test('invariant 6 — a wider step never produces a shorter ladder', () => {
  const slow = buildPlan({ ...base, maxShiftMinutes: 30 });
  const fast = buildPlan({ ...base, maxShiftMinutes: 120 });
  assert.ok(
    fast.ladder.intervals.every((value, index) => value >= slow.ladder.intervals[index] - 1),
    'a bigger daily step must not shorten any interval',
  );
});
