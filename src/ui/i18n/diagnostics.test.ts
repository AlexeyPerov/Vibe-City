import { describe, expect, it } from 'vitest';
import { CITY_PROBLEM_CODES, type CityProblem } from '../../core/contracts.ts';
import { diagnosticsContext } from '../../core/sim/diagnostics.ts';
import { troubleTown } from '../../core/sim/diagnostics-fixtures.ts';
import { cityProblems } from '../../core/sim/problems.ts';
import { ALERTS } from '../../game/city-alerts.ts';
import { NOTIFICATIONS } from '../../core/sim/notifications.ts';
import { en } from './en.ts';

const t = en.issues;

describe('diagnostics texts (P2-11)', () => {
  it('every notification and alert key has a text that survives missing params', () => {
    for (const key of [...Object.keys(NOTIFICATIONS), ...Object.keys(ALERTS)] as (keyof typeof en.notifications.texts)[]) {
      const text = en.notifications.texts[key]({});
      expect(text.title, key).toBeTruthy();
      expect(text.body, key).not.toContain('undefined');
    }
  });

  it('every problem of the trouble town has a title, a body, an affected line and labelled actions', () => {
    const { state } = troubleTown();
    const problems = cityProblems(state, diagnosticsContext(state));
    expect(new Set(problems.map((p) => p.code)).size).toBeGreaterThanOrEqual(4);
    for (const p of problems) {
      for (const text of [t.problemTitle(p), t.problemBody(p), t.affected(p), ...p.actions.map(t.actionLabel)]) {
        expect(text, p.code).toBeTruthy();
        expect(text, p.code).not.toMatch(/undefined|NaN/);
      }
    }
  });

  it('each code has its own title (different causes read differently)', () => {
    const base: CityProblem = {
      code: 'funds_negative',
      severity: 'warning',
      cityWide: false,
      service: 'police',
      reason: 'no_power',
      affected: 10,
      count: 2,
      amount: 30,
      exampleTile: 0,
      actions: [],
      detail: { months: 3, month: 4, monthsLeft: 5, scale: 0.5, funds: -10, tiles: 2, capacity: 10, generation: 20, low: 1, medium: 1 },
    };
    const titles = CITY_PROBLEM_CODES.map((code) => t.problemTitle({ ...base, code }));
    expect(new Set(titles).size).toBe(CITY_PROBLEM_CODES.length);
    for (const code of CITY_PROBLEM_CODES) expect(t.problemBody({ ...base, code })).not.toMatch(/undefined|NaN/);
  });

  it('playtest fixes: "none yet" differs from "out of reach"; power, water, utilities and a landfill without a road read as such', () => {
    const base: CityProblem = {
      code: 'service_missing',
      severity: 'warning',
      cityWide: false,
      service: 'police',
      reason: null,
      affected: 450,
      count: 10,
      amount: 450,
      exampleTile: 0,
      actions: [],
      detail: {},
    };
    expect(t.problemTitle(base)).toBe('Police: no police station yet');
    // P3-14: police and fire name the homes first (they breed crime) and what the gap costs.
    const homes = { ...base, detail: { homes: 6, residents: 400 } };
    expect(t.problemBody(homes)).toBe(
      '6 homes (400 residents) and 4 workplaces get no police strength: crime there is not held down, and the city has no police station yet. Build the first one among them.',
    );
    expect(t.problemBody(base)).toBe('10 workplaces get no police strength: crime there is not held down, and the city has no police station yet. Build the first one among them.');
    const range = { ...homes, code: 'service_out_of_range' as const };
    expect(t.problemTitle(range)).toBe('Police: out of reach');
    expect(t.problemBody(range)).toContain('police stations elsewhere do not reach them. Build one closer.');
    expect(t.problemBody({ ...range, service: 'fire' })).toBe(
      '6 homes (400 residents) and 4 workplaces get no fire cover: a fire there burns the building out — fire stations elsewhere do not reach them. Build one closer.',
    );
    expect(t.problemBody(base)).not.toContain('elsewhere');

    const power = { ...base, code: 'power_shortage' as const, service: null, detail: { without: 3, waiting: 12, supply: 500, demand: 520 } };
    expect(t.problemTitle(power)).toBe('Buildings without power');
    // Working plants short of the demand: a rolling blackout is the title (P3-14).
    expect(t.problemTitle({ ...power, detail: { ...power.detail, blackout: 1 } })).toBe('Rolling blackout');
    // P4-01: power goes by grids — demand above supply is a grid without a plant, unless a grid is in a blackout.
    expect(t.problemBody(power)).toBe('3 buildings have no power for their stage and will lose it; 12 buildings would grow but wait for power. Plants supply 500 MWh a month; buildings use 520. Some grids have no working plant: connect them with a power line.');
    expect(t.problemBody({ ...power, detail: { ...power.detail, blackout: 1 } })).toContain('A rolling blackout darkens another part of the short grid every month.');
    const waiting = { ...power, detail: { without: 0, waiting: 1, supply: 0, demand: 0 } };
    expect(t.problemTitle(waiting)).toBe('Growth waits for power');
    expect(t.problemBody(waiting)).toBe('1 building would grow but wait for power. There is no working power plant in their grid: draw a power line from a plant to them (roads carry no power), or build one.');
    const water = { ...power, code: 'water_shortage' as const, detail: { without: 0, waiting: 4, supply: 0, demand: 0 } };
    expect(t.problemTitle(water)).toBe('Growth waits for water');
    expect(t.problemBody(water)).toContain('No pipe from a working water pump waters them: lay pipes from a pump (it needs power) within 6 tiles of them.');
    // Low lots without power (P2-D51): power first, the density after; the fix is the plant.
    const denser = { ...power, detail: { without: 0, waiting: 0, denser: 50, supply: 0, demand: 0 } };
    expect(t.problemTitle(denser)).toBe('Growth waits for power');
    expect(t.problemBody(denser)).toBe('50 buildings need power to grow, then denser zoning. There is no working power plant in their grid: draw a power line from a plant to them (roads carry no power), or build one.');
    expect(t.problemBody({ ...denser, detail: { without: 0, waiting: 2, denser: 1, supply: 0, demand: 0 } })).toBe(
      '2 buildings would grow but wait for power; 1 building needs power to grow, then denser zoning. There is no working power plant in their grid: draw a power line from a plant to them (roads carry no power), or build one.',
    );
    const density = { ...base, code: 'density_limit' as const, service: null, detail: { low: 12, medium: 3 } };
    expect(t.problemTitle(density)).toBe('Density holds growth back');
    expect(t.problemBody(density)).toBe(
      '12 buildings on low and 3 on medium density stand at the top stage they allow, with demand to grow and the power and water their next stage needs.',
    );

    const plant = { ...base, code: 'utility_not_working' as const, service: null, reason: 'no_road' as const, count: 1, detail: { plants: 1, pumps: 0 } };
    expect(t.problemTitle(plant)).toBe('A power plant without a road');
    expect(t.problemBody(plant)).toBe('1 power plant does not work: no road to the highway within reach. Upkeep is still paid.');
    expect(t.affected(plant)).toBe('1 building · 450 residents and jobs short of power');
    expect(t.affected({ ...plant, affected: 0 })).toBe('1 building'); // no shortage: nobody waits for it
    const pumps = { ...plant, reason: 'no_power' as const, count: 2, detail: { plants: 0, pumps: 2 } };
    expect(t.problemTitle(pumps)).toBe('Water pumps without power');
    expect(t.problemBody(pumps)).toMatch(/^2 water pumps do not work: no power/);

    const waste = { ...base, code: 'waste_capacity' as const, service: null, detail: { capacity: 295, generation: 363, noRoad: 27, noRoadIntake: 1350 } };
    expect(t.problemTitle(waste)).toBe('Waste collection falls short: landfill without a road');
    expect(t.problemBody(waste)).toBe(
      'The city can take 295 units a month but makes 363. 27 landfill tiles have no road to the highway and take nothing: a road next to them adds up to 1,350 a month.',
    );
    const roads = { ...waste, detail: { capacity: 295, generation: 363, noRoad: 0, noRoadIntake: 0 } };
    expect(t.problemTitle(roads)).toBe('Waste collection falls short');
    expect(t.problemBody(roads)).toBe('The city can take 295 units a month but makes 363: more landfill intake, burning or recycling needed.');
  });

  it('recoveries name what came back', () => {
    const text = en.notifications.texts.recovered({ items: 'overload:police,stopped:no_power,street_waste,landfill,risk:fire,forecast' });
    expect(text.body).toBe('Resolved: police places, power for civic buildings, waste collection, landfill room, fire risk, the budget forecast.');
  });

  it('below the population ramp the folded service gaps cost no desirability, but fires break out at any size (P3-06)', () => {
    const below = { factor: 0, ramp: 0 };
    expect(t.laterHint(below)).toBe('Services start to count from 1,000 residents; until then a missing one costs no desirability — but fires break out at any size.');
    expect(en.inspect.servicesLater(below)).toBe('No penalty yet: services start to count from 1,000 residents (fires break out at any size)');
  });

  it('the breakdown names the shortage factor and its population ramp', () => {
    expect(en.inspect.shortage({ factor: 0.5, ramp: 0.5 })).toBe('Shortage penalties at 50%: 50% by population (0 below 1,000, full from 5,000)');
    expect(t.shortage({ factor: 1, ramp: 1 })).toBeNull();
  });

  it('a folded inspector section still says the gist (UX review Medium 7)', () => {
    const i = en.inspect;
    expect(i.servicesSummary(0, 4)).toBe('All served');
    expect(i.servicesSummary(0, 0)).toBe('None needed');
    expect(i.servicesSummary(2, 4)).toBe('2 of 4 short');
    expect(i.indicatorsSummary(6, 13)).toBe('Crime 6 · fire risk 13');
    expect(i.indicatorsSummary(null, 13)).toBe('Fire risk 13');
    expect(i.indicatorsSummary(null, null)).toBe('');
    expect(i.landSummary(true, true, 60)).toBe('Desirability 60');
    expect(i.landSummary(false, true, 41)).toBe('No power');
    expect(i.landSummary(true, false, 41)).toBe('No water');
    expect(i.landSummary(false, false, 12)).toBe('No power or water');
    expect(Object.values(i.sections)).toEqual(['Services', 'Indicators', 'Power, water and land']);
  });
});
