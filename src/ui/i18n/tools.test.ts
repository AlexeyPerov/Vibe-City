import { describe, expect, it } from 'vitest';
import { placeableTerms } from '../../core/sim/placement.ts';
import { TOOL_FAMILY_IDS, TOOL_IDS, type DensityChange } from '../../game/tools/index.ts';
import { PLACEABLE_KINDS } from '../../core/config/civic.ts';
import { en } from './en.ts';
import { kindShort } from './kinds.ts';

const full = { police: 100, fire: 100, education: 100, health: 100, parks: 100, waste: 100, power: 100, water: 100 };

describe('build tool texts (P2-09)', () => {
  it('every tool and family has a name, a price line and a hint', () => {
    for (const id of TOOL_IDS) {
      expect(en.tools.names[id], id).toBeTruthy();
      expect(en.tools.costs[id], id).toBeTruthy();
      expect(en.tools.hints[id], id).toBeTruthy();
    }
    for (const f of TOOL_FAMILY_IDS) {
      expect(en.tools.families[f]).toBeTruthy();
      expect(en.tools.familyCosts[f]).toMatch(/\$/);
      expect(en.tools.familyHints[f]).toBeTruthy();
    }
  });

  it('P3-13: every kind has a palette label; its own air (SC4 strength and radius) is a line of its own', () => {
    for (const kind of PLACEABLE_KINDS) expect(kindShort(kind), kind).toBeTruthy();
    expect(en.tools.placementAir('coal_plant')).toBe('Air pollution +200 on its tiles, fading out at 16 tiles');
    expect(en.tools.placementAir('large_park')).toBe('Cleans the air: -15 on its tiles, fading out at 6 tiles');
    expect(en.tools.placementAir('wind_turbine')).toBeNull();
    expect(en.tools.placementAir('police_station')).toBeNull();
    expect(en.tools.familyHints.power).toBe('Wind turbine, gas power plant, coal power plant or oil power plant');
    expect(en.tools.familyCosts.police).toBe('$80–$800, plus upkeep');
    expect(en.tools.paletteLabel('Coal power plant', placeableTerms('coal_plant', full), null, en.tools.placementAir('coal_plant'))).toBe(
      'Coal power plant (4×4): $10,000, +$250/month upkeep at 100% power funding. Air pollution +200 on its tiles, fading out at 16 tiles',
    );
  });

  it('the placement lines name the upkeep at the funding and the capacity at it', () => {
    const police = placeableTerms('police_station', { ...full, police: 50 });
    // The police station's SC4 upkeep, $125 a month at 100 % (P3-00), at 50 % funding.
    expect(en.tools.placementUpkeep(police)).toBe('+$63/month upkeep at 50% police funding'); // 62.5, a half goes up
    // A field, no places (P3-05): strength and radius at 50 % (AP-17: both halve).
    expect(en.tools.placementEffect(police)).toBe('Strength 100 at its centre, fading out at 12 tiles (200 at 100%)');
    // SC4 Res and Com effects (P3-08), each fading out at its radius, under the caps of all parks together.
    expect(en.tools.placementEffect(placeableTerms('park', full))).toBe(
      'Lifts homes +50 fading out at 15 tiles, shops +30 fading out at 15 tiles (all parks together: homes +24, shops +20 at most)',
    );
    expect(en.tools.placementEffect(placeableTerms('playground', full))).toBe(
      'Lifts homes +60 fading out at 15 tiles (all parks together: homes +24, shops +20 at most)',
    );
    // A power plant starts at the level of the power department (P4-00); its output in MWh a month (P3-10); water buildings
    // follow the water department (P4-00).
    expect(en.tools.placementUpkeep(placeableTerms('coal_plant', full))).toBe('+$250/month upkeep at 100% power funding');
    expect(en.tools.placementEffect(placeableTerms('coal_plant', full))).toBe('6,000 MWh a month for its power grid');
    expect(en.tools.placementUpkeep(placeableTerms('water_pump', full))).toBe('+$350/month upkeep at 100% water funding');
    expect(en.tools.placementEffect(placeableTerms('water_pump', full))).toBe('20,000 m³ of water a month for its pipes; draws 3 MWh of power');
    expect(en.tools.buildTime(45)).toBe('Ready 45 days after placing');
    expect(en.tools.buildTime(0)).toBeNull();
  });

  it('the downzone hint: buildings stay, growth is limited; raising says what lots may reach', () => {
    // P5-02: homes and shops reach stage 3 on low density, 8 on high (`stages.bands`).
    const down: DensityChange = { density: 'low', maxStage: 3, lowered: 4, raised: 0, aboveLimit: 2, partial: [] };
    expect(en.tools.densityLines(down)).toEqual([
      'Lower density: buildings stay as they are; new growth only up to stage 3',
      '2 buildings are above that: kept, but no longer grow',
    ]);
    expect(en.tools.densityLines({ ...down, density: 'high', maxStage: 8, lowered: 0, raised: 3, aboveLimit: 0 })).toEqual([
      'Higher density: lots may grow up to stage 8',
    ]);
    expect(en.tools.densityLines({ ...down, lowered: 0 })).toEqual([]);
  });
});

describe('New City: local fires from the start (UX review, Medium 3; P3-06 removed the population ramp)', () => {
  it('the hint names what burns, how many a month and what a station does', () => {
    expect(en.newCity.firesHint).toBe(
      'Buildings may catch fire from the start — industry, dry blocks without water and crowded flammable districts most — at most 3 a month; ' +
        'in a fire station’s reach most are put out, beyond it a fire burns the building out. Fire risk still counts when off.',
    );
  });
});

describe('zone preview warning: lots beyond road reach (UX review, High 2)', () => {
  it('counts the lots with no road in reach and those with an unconnected road apart; none — no line', () => {
    const off = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
    expect(en.tools.zoneOffNetwork({ tiles: 10, offNetwork: off(6), unconnected: 0, unpowered: 0 })).toEqual([
      '6 tiles have no road to the highway within 3 tiles: they will not develop until one is built',
    ]);
    expect(en.tools.zoneOffNetwork({ tiles: 10, offNetwork: off(5), unconnected: 4, unpowered: 0 })).toEqual([
      '1 tile has no road to the highway within 3 tiles: it will not develop until one is built',
      '4 tiles have a road within 3 tiles that does not reach the highway: they will not develop until it is connected',
    ]);
    expect(en.tools.zoneOffNetwork({ tiles: 3, offNetwork: off(1), unconnected: 1, unpowered: 0 })).toEqual([
      '1 tile has a road within 3 tiles that does not reach the highway: it will not develop until it is connected',
    ]);
    expect(en.tools.zoneOffNetwork({ tiles: 3, offNetwork: [], unconnected: 0, unpowered: 0 })).toEqual([]);
    // Lots in reach without power yet (P3-08): nothing is built on them until a plant or a line is near (P4-01).
    expect(en.tools.zoneOffNetwork({ tiles: 3, offNetwork: [], unconnected: 0, unpowered: 3 })).toEqual([
      '3 tiles have no power yet: nothing is built until a power plant or a power line is within 4 tiles of the zone',
    ]);
  });
});

describe('placement over zoned lots and buildings (P2-D53)', () => {
  it('the lots it clears, free; nothing to clear — no line', () => {
    expect(en.tools.clears({ lots: 3, landfill: 0 })).toBe('Clears the zone of 3 lots');
    expect(en.tools.clears({ lots: 1, landfill: 0 })).toBe('Clears the zone of 1 lot');
    expect(en.tools.clears({ lots: 2, landfill: 1 })).toBe('Clears the zone of 2 lots and 1 empty landfill tile');
    expect(en.tools.clears({ lots: 0, landfill: 2 })).toBe('Clears 2 empty landfill tiles');
    expect(en.tools.clears({ lots: 0, landfill: 0 })).toBeNull();
  });

  it('without Shift: how many are in the way and what replacing them adds', () => {
    expect(en.tools.replaceHint({ buildings: [4, 7, 9], demolition: 120 })).toBe(
      '3 buildings in the way: hold Shift to replace them (+$120 to demolish)',
    );
    expect(en.tools.replaceHint({ buildings: [4], demolition: 30 })).toBe('1 building in the way: hold Shift to replace it (+$30 to demolish)');
    expect(en.tools.issues.buildings_in_way).toBe('Buildings in the way: hold Shift to replace them');
  });

  it('with Shift: what it demolishes, for how much, and who loses a home or a job', () => {
    const c = { buildings: [4, 7, 9], demolition: 120 };
    expect(en.tools.replaces({ ...c, residents: 24, jobs: 6 })).toBe('Demolishes 3 buildings (+$120): 24 residents lose their homes and 6 jobs go');
    expect(en.tools.replaces({ ...c, residents: 1, jobs: 0 })).toBe('Demolishes 3 buildings (+$120): 1 resident loses a home');
    expect(en.tools.replaces({ buildings: [4], demolition: 10, residents: 0, jobs: 1 })).toBe('Demolishes 1 building (+$10): 1 job goes');
    expect(en.tools.replaces({ ...c, residents: 0, jobs: 0 })).toBe('Demolishes 3 buildings (+$120): nobody lives or works there');
  });
});

describe('placement effects (UX review, Medium 2, P2-D55)', () => {
  const harm = { tiles: [1, 2], losses: [20, 3], homes: 9, residents: 180, shops: 5, lots: 12, most: 20 };

  it('pollution: who is in the smoke and how much desirability they lose at most; nobody — no line', () => {
    expect(en.tools.pollutes(harm)).toBe('Pollutes 9 homes, 5 shops and 12 empty lots nearby: up to -20 desirability');
    expect(en.tools.pollutes({ ...harm, shops: 0, lots: 0, homes: 1 })).toBe('Pollutes 1 home nearby: up to -20 desirability');
    expect(en.tools.pollutes({ ...harm, homes: 0, lots: 0 })).toBe('Pollutes 5 shops nearby: up to -20 desirability');
    expect(en.tools.pollutes({ ...harm, homes: 0, shops: 0, lots: 0 })).toBeNull();
    const plant = { type: 'pollution', harm, whileWorking: false, water: null } as const;
    expect(en.tools.effect(plant, [])).toEqual({ text: en.tools.pollutes(harm), tone: 'harm' });
    expect(en.tools.effect({ ...plant, whileWorking: true }, ['no_power'])?.text).toBe(
      'While it works: pollutes 9 homes, 5 shops and 12 empty lots nearby: up to -20 desirability',
    );
    expect(en.tools.effect({ ...plant, harm: { ...harm, homes: 0, shops: 0, lots: 0 } }, [])).toBeNull();
    // Water (P4-04): a plant fouls homes' water and may stop pumps; a treatment plant cleans and brings them back.
    const water = { strength: 150, homes: 12, health: -10.7, stops: 1, restores: 0 };
    expect(en.tools.waterEffect(water)).toEqual({ text: 'Fouls the water of 12 homes: up to -11 health; stops 1 water pump or tower', tone: 'harm' });
    expect(en.tools.waterEffect({ ...water, stops: 0 })).toEqual({ text: 'Fouls the water of 12 homes: up to -11 health', tone: 'harm' });
    expect(en.tools.waterEffect({ strength: -300, homes: 40, health: 9.6, stops: 0, restores: 2 })).toEqual({
      text: 'Cleans the water of 40 homes: up to +10 health; brings 2 stopped water pumps or towers back',
      tone: 'gain',
    });
    expect(en.tools.waterEffect({ strength: -300, homes: 0, health: 0, stops: 0, restores: 0 })).toEqual({ text: 'No polluted water in its reach to clean now', tone: 'muted' });
    expect(en.tools.waterEffect({ ...water, homes: 0, health: 0, stops: 0 })).toBeNull();
    expect(en.tools.industryPollutes({ ...harm, most: 8, stage: 3 })).toBe(
      'Its industry will pollute 9 homes, 5 shops and 12 empty lots: up to -8 desirability at stage 3',
    );
    expect(en.tools.landfillNuisance({ ...harm, most: 6 })).toBe('Nuisance to 9 homes, 5 shops and 12 empty lots within 32 tiles: up to -6 desirability');
  });

  it('services: how many more it would serve, against those in reach who go without; nobody new — a muted line', () => {
    const gain = { service: 'health', capacity: 3000, radius: 37, gain: 1840, served: 1900, demandInReach: 3000, unservedInReach: 2300 } as const;
    expect(en.tools.serves(gain)).toEqual({ text: 'Would treat 1,840 more patients of 2,300 in its reach without health care now', tone: 'gain' });
    expect(en.tools.serves({ ...gain, unservedInReach: 1840 })?.text).toBe('Would treat 1,840 more patients');
    expect(en.tools.serves({ ...gain, service: 'education', gain: 320, unservedInReach: 320 })?.text).toBe('Would teach 320 more pupils');
    expect(en.tools.serves({ ...gain, gain: 0, unservedInReach: 0 })).toEqual({
      text: 'Everyone within 37 tiles already has health care: it would serve nobody new',
      tone: 'muted',
    });
    expect(en.tools.serves({ ...gain, gain: 0, demandInReach: 0, unservedInReach: 0 })).toEqual({ text: 'Nobody within 37 tiles needs a clinic yet', tone: 'muted' });
    expect(en.tools.serves({ ...gain, capacity: 0 })).toBeNull(); // 0% funding: the warning says it
    const effect = { type: 'service', gain } as const;
    expect(en.tools.effect(effect, ['no_power', 'no_water'])?.text).toBe(
      'Once it works: would treat 1,840 more patients of 2,300 in its reach without health care now',
    );
    expect(en.tools.effect(effect, ['unfunded'])?.text).toBe(en.tools.serves(gain)!.text);
  });

  it('police (P3-05): the homes whose crime it would cut and by how much; none in reach — a muted line', () => {
    const source = { id: 9, cx: 3.5, cy: 6, strength: 200, edge: 0, radius: 24 };
    const gain = { strength: 200, radius: 24, source, inReach: 40, homes: 34, residents: 812, most: 21, mean: 12.5 };
    expect(en.tools.polices(gain)).toEqual({ text: 'Would cut crime in 34 homes (812 residents) by up to 21', tone: 'gain' });
    expect(en.tools.polices({ ...gain, homes: 1, residents: 1 })?.text).toBe('Would cut crime in 1 home (1 resident) by up to 21');
    expect(en.tools.polices({ ...gain, homes: 0 })).toEqual({ text: 'Homes within 24 tiles already have all the police can do', tone: 'muted' });
    expect(en.tools.polices({ ...gain, homes: 0, inReach: 0, radius: 18.5 })).toEqual({ text: 'No homes within 19 tiles yet', tone: 'muted' });
    expect(en.tools.polices({ ...gain, source: null })).toBeNull(); // 0% funding: the warning says it
    expect(en.tools.effect({ type: 'police', gain }, [])?.text).toBe(en.tools.polices(gain)!.text);
  });

  it('parks: the lots it lifts and by how much; lots at the cap apart; none in reach — a muted line', () => {
    const lift = { radius: 4, lots: 24, lifted: 18, most: 8, capped: 6 };
    expect(en.tools.lifts(lift)).toEqual({ text: 'Lifts 18 home and shop lots by up to +8 desirability; 6 more already get the most parks give', tone: 'gain' });
    expect(en.tools.lifts({ ...lift, lifted: 1, capped: 0 })?.text).toBe('Lifts 1 home or shop lot by up to +8 desirability');
    expect(en.tools.lifts({ ...lift, lifted: 0 })).toEqual({ text: 'Home and shop lots within 4 tiles already get the most parks give', tone: 'muted' });
    expect(en.tools.lifts({ ...lift, lots: 0, lifted: 0, capped: 0 })).toEqual({ text: 'No home or shop lots within 4 tiles to lift yet', tone: 'muted' });
    expect(en.tools.lifts({ ...lift, lifted: 0, capped: 0, most: 0 })).toBeNull(); // parks at 0%
    expect(en.tools.effect({ type: 'park', lift }, ['no_road'])?.text).toMatch(/^Once it works: lifts 18/);
  });
});
