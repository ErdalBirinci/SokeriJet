/**
 * Supply checklist: quantities are functions of trip length and daily routine,
 * never of a lookup table, so every number can be shown with its formula.
 */

function roundUp(value) {
  return Math.ceil(value - 1e-9);
}

export function buildChecklist({ tripDays, bolusPerDay, sensorDays, hasCgm, totalDailyUnits }) {
  const days = Math.max(1, Math.round(tripDays || 1));
  const bolus = Math.max(0, Math.round(bolusPerDay ?? 3));
  const wear = Math.max(1, Math.round(sensorDays || 10));
  const tdd = Math.max(0, Number(totalDailyUnits) || 0);

  const injectionsPerDay = 1 + bolus;
  const needlesRaw = injectionsPerDay * days;
  const needles = roundUp(needlesRaw * 1.2);
  const needlePacks = roundUp(needles / 100);
  const sensorsWorn = roundUp(days / wear);
  const sensors = sensorsWorn + 1;
  const hypoEvents = Math.max(2, roundUp((days / 7) * 2));
  const tablets = hypoEvents * 4;
  const tabletTubes = roundUp(tablets / 10);
  const glucagon = days > 10 ? 2 : 1;
  const ketoneBoxes = days > 14 ? 2 : 1;
  const units = tdd > 0 ? roundUp(tdd * days * 1.25) : 0;
  const pens = units > 0 ? roundUp(units / 300) : 0;
  const vials = units > 0 ? roundUp(units / 1000) : 0;

  const groups = [];

  if (hasCgm) {
    groups.push({
      id: 'sensors',
      title: 'Backup sensors',
      kicker: 'Keeping the graph running',
      note: `One spare beyond what the trip consumes, because a sensor that fails on day two has no pharmacy at 30,000 ft.`,
      items: [
        {
          id: 'sensor-count',
          label: `CGM sensors (${wear}-day wear)`,
          quantity: sensors,
          unit: sensors === 1 ? 'sensor' : 'sensors',
          detail: `${days} days \u00f7 ${wear}-day wear = ${sensorsWorn} needed, plus 1 spare.`,
          critical: true
        },
        {
          id: 'overpatch',
          label: 'Overpatches or adhesive wipes',
          quantity: days > 10 ? 2 : 1,
          unit: days > 10 ? 'packs' : 'pack',
          detail: 'Humidity, swimming and long flights all lift an edge.',
          critical: false
        },
        {
          id: 'sensor-charger',
          label: 'Receiver, charger and a spare cable',
          quantity: 1,
          unit: 'set',
          detail: 'Pack the cable in the carry-on, not the suitcase.',
          critical: true
        }
      ]
    });
  }

  groups.push({
    id: 'needles',
    title: 'Pen needles & injection kit',
    kicker: `${injectionsPerDay} injections a day`,
    note: 'Count needles, not injections: bent tips, priming and a dropped pen all cost one.',
    items: [
      {
        id: 'needle-count',
        label: 'Pen needles',
        quantity: needles,
        unit: 'needles',
        detail: `${injectionsPerDay} per day \u00d7 ${days} days = ${needlesRaw}, plus a 20% buffer \u2248 ${needlePacks} box${needlePacks === 1 ? '' : 'es'} of 100.`,
        critical: true
      },
      {
        id: 'pen-spare',
        label: 'Spare pen device',
        quantity: 1,
        unit: 'pen',
        detail: 'A cracked pen cannot be repaired in a hotel room.',
        critical: true
      },
      {
        id: 'sharps',
        label: 'Travel sharps container',
        quantity: 1,
        unit: 'container',
        detail: 'A hard-sided container is accepted in carry-on baggage.',
        critical: false
      }
    ]
  });

  groups.push({
    id: 'hypo',
    title: 'Hypoglycaemia kit',
    kicker: `About ${hypoEvents} low treatments`,
    note: 'Two events a week is a working assumption, not a prediction. Carry the kit on your person, not in the cabin bin.',
    items: [
      {
        id: 'fast-carbs',
        label: 'Glucose tablets (4 g each)',
        quantity: tablets,
        unit: 'tablets',
        detail: `${hypoEvents} events \u00d7 15 g \u2248 ${tablets} tablets, about ${tabletTubes} tube${tabletTubes === 1 ? '' : 's'} of 10.`,
        critical: true
      },
      {
        id: 'glucagon',
        label: 'Glucagon / rescue dose',
        quantity: glucagon,
        unit: glucagon === 1 ? 'kit' : 'kits',
        detail: days > 10 ? 'One for each half of a trip longer than ten days.' : 'One kit, checked for expiry before you fly.',
        critical: true
      },
      {
        id: 'ketone',
        label: 'Blood ketone strips',
        quantity: ketoneBoxes,
        unit: ketoneBoxes === 1 ? 'box' : 'boxes',
        detail: days > 14 ? 'Long trip: a second box covers a second illness.' : 'A single box of 10 covers an unexpected high.',
        critical: false
      }
    ]
  });

  groups.push({
    id: 'insulin',
    title: 'Insulin & paperwork',
    kicker: units > 0 ? `${units} units estimated` : 'Set your daily total',
    note: units > 0 ? 'Calculated at your total daily dose plus a 25% buffer, split across the containers you actually carry.' : 'Add your total daily dose to size the insulin supply.',
    items: [
      {
        id: 'insulin-supply',
        label: 'Insulin supply',
        quantity: units > 0 ? `${pens} pens` : '—',
        unit: '',
        detail:
          units > 0
            ? `${tdd} U/day \u00d7 ${days} days \u00d7 1.25 = ${units} U. That is ${pens} \u00d7 3 ml pens (300 U) or ${vials} \u00d7 10 ml vial${vials === 1 ? '' : 's'} (1000 U).`
            : 'Add your total daily insulin to see how many pens or vials the trip needs.',
        critical: true
      },
      {
        id: 'letter',
        label: 'Travel letter and prescription copy',
        quantity: 1,
        unit: 'set',
        detail: 'Paper, not a photo: border staff and pharmacies both accept it.',
        critical: false
      },
      {
        id: 'cool',
        label: 'Insulin cooling pouch',
        quantity: days > 7 ? 1 : 1,
        unit: 'pouch',
        detail: 'Keeps opened pens between 2 \u00b0C and 30 \u00b0C without freezing them.',
        critical: false
      }
    ]
  });

  const items = groups.flatMap((group) => group.items);
  return {
    tripDays: days,
    groups,
    totals: {
      items: items.length,
      critical: items.filter((item) => item.critical).length,
      needles,
      sensors: hasCgm ? sensors : 0,
      units
    }
  };
}
