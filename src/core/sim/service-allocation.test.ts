import { describe, expect, it } from 'vitest';
import { MAX_FOOTPRINT_SIDE } from '../types.ts';
import { allocationIssue, type FacilityLoad, type FacilityStatus, type ServiceAllocation } from '../contracts.ts';
import {
  allocate,
  allocationGrade,
  centreDistance,
  centreDistance2,
  coverageMap,
  effectCoverage,
  facilityGrade,
  footprintsDistance,
  placesGrade,
  withinRadius,
  type AllocationConsumer,
  type AllocationFacility,
} from './service-allocation.ts';

/** A 2×2 facility at (x, y): its centre is (x + 1, y + 1). `places` defaults to `effective` (no strike). */
function facility(id: number, x: number, y: number, effective: number, radius = 8, status: FacilityStatus = 'working', places = effective): AllocationFacility {
  const working = status === 'working';
  return { id, x, y, w: 2, h: 2, status, nominal: Math.max(places, 100), places: working ? places : 0, effective: working ? effective : 0, radius };
}

/** A 1×1 consumer at (x, y): its centre is (x + 0.5, y + 0.5). */
function consumer(id: number, x: number, y: number, demand: number, extra: Partial<AllocationConsumer> = {}): AllocationConsumer {
  return { id, x, y, w: 1, h: 1, demand, road: true, ...extra };
}

/** A facility load as `allocate` gives it. */
function load(id: number, served: number, users: number, effective: number, status: FacilityStatus = 'working', places = effective, nominal = Math.max(places, 100)): FacilityLoad {
  return { id, status, nominal, places, effective, served, users };
}

/** Every pair checked against every facility: the reference the buckets and the counting sorts must agree with. */
function bruteForce(facilities: AllocationFacility[], consumers: AllocationConsumer[]): ServiceAllocation {
  const fs = [...facilities].sort((a, b) => a.id - b.id);
  const cs = [...consumers].sort((a, b) => a.id - b.id);
  const inReach = (f: AllocationFacility, c: AllocationConsumer): boolean => Math.sqrt(centreDistance2(f, c)) / 2 <= f.radius + 1e-9;
  const pairs: [number, number, number][] = [];
  fs.forEach((f, fi) =>
    cs.forEach((c, ci) => {
      if (f.status === 'working' && c.road && c.demand > 0 && inReach(f, c)) pairs.push([centreDistance2(f, c), fi, ci]);
    }),
  );
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const left = fs.map((f) => (f.status === 'working' ? f.effective : 0));
  const got = cs.map(() => 0);
  const given = fs.map(() => 0);
  for (const [, fi, ci] of pairs) {
    const give = Math.min(left[fi]!, cs[ci]!.demand - got[ci]!);
    left[fi]! -= give;
    got[ci]! += give;
    given[fi]! += give;
  }
  const users = [...given];
  for (const [, fi, ci] of pairs) {
    const unmet = cs[ci]!.demand - got[ci]!;
    if (unmet > 0) users[fi]! += unmet / pairs.filter((p) => p[2] === ci).length;
  }
  const inRange = (c: AllocationConsumer, working: boolean): boolean => fs.some((f) => (f.status === 'working') === working && inReach(f, c));
  const consumersOut = cs
    .map((c, ci) => ({ c, served: got[ci]! }))
    .filter(({ c }) => c.demand > 0)
    .map(({ c, served }) => ({
      id: c.id,
      demand: c.demand,
      served,
      coverage: served / c.demand,
      gap:
        served === c.demand
          ? ('none' as const)
          : !c.road
            ? ('no_road' as const)
            : inRange(c, true)
              ? ('over_capacity' as const)
              : inRange(c, false)
                ? ('not_working' as const)
                : ('out_of_range' as const),
    }));
  return {
    service: 'education',
    demand: consumersOut.reduce((s, c) => s + c.demand, 0),
    served: consumersOut.reduce((s, c) => s + c.served, 0),
    facilities: fs.map((f, fi) => {
      const working = f.status === 'working';
      return { id: f.id, status: f.status, nominal: f.nominal, places: working ? f.places : 0, effective: working ? f.effective : 0, served: given[fi]!, users: users[fi]! };
    }),
    consumers: consumersOut,
    reached: cs.filter((c) => c.demand === 0 && c.road && inRange(c, true)).map((c) => c.id),
  };
}

/** A small deterministic generator for layouts (tests only). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('distances (GAME_DESIGN proto-3 §12)', () => {
  it('footprintsDistance is the Chebyshev distance between the nearest tiles of two footprints', () => {
    const school = { x: 10, y: 10, w: 2, h: 2 };
    expect(footprintsDistance(school, { x: 12, y: 10, w: 1, h: 1 })).toBe(1); // side by side
    expect(footprintsDistance(school, { x: 11, y: 11, w: 1, h: 1 })).toBe(0); // inside
    expect(footprintsDistance(school, { x: 15, y: 7, w: 1, h: 1 })).toBe(4);
    expect(footprintsDistance({ x: 5, y: 14, w: 2, h: 2 }, school)).toBe(4);
  });

  it('the reach of schools and health is Euclidean between footprint centres, compared exactly in half tiles', () => {
    const school = { x: 10, y: 10, w: 2, h: 2 }; // centre (11, 11)
    const home = { x: 12, y: 10, w: 1, h: 1 }; // centre (12.5, 10.5)
    expect(centreDistance2(school, home)).toBe(10); // 4 · (1.5² + 0.5²)
    expect(centreDistance(school, home)).toBeCloseTo(Math.sqrt(2.5), 12);
    expect(centreDistance({ x: 0, y: 0, w: 3, h: 3 }, { x: 0, y: 0, w: 3, h: 3 })).toBe(0);
    // A medical centre 3×3 at (0, 0): centre (1.5, 1.5); a home 37 tiles to the right of it is at 37.
    const centre = { x: 0, y: 0, w: 3, h: 3 };
    expect(withinRadius(centre, { x: 38, y: 1, w: 1, h: 1 }, 37)).toBe(true);
    expect(withinRadius(centre, { x: 39, y: 1, w: 1, h: 1 }, 37)).toBe(false);
    // Flat inside: nothing but in or out.
    expect(withinRadius(school, home, Math.sqrt(2.5))).toBe(true);
    expect(withinRadius(school, home, 1.5)).toBe(false);
  });
});

describe('allocate (GAME_DESIGN §3.2, proto-3 §12)', () => {
  it('two facilities never serve one consumer over 100%: the nearer one gives first, the other the rest', () => {
    // Consumer centre (5.5, 0.5): 4.53 from facility 2 (centre (1, 1)), 5.52 from facility 1 (centre (11, 1)).
    const a = allocate('education', [facility(2, 0, 0, 80), facility(1, 10, 0, 80)], [consumer(5, 5, 0, 100)]);
    expect(allocationIssue(a)).toBeNull();
    expect(a.facilities).toEqual([load(1, 20, 20, 80), load(2, 80, 80, 80)]);
    expect(a.consumers).toEqual([{ id: 5, demand: 100, served: 100, coverage: 1, gap: 'none' }]);
    expect(a).toMatchObject({ demand: 100, served: 100 });
  });

  it('many places do not help a consumer outside the radius: the far free facility stays idle', () => {
    const far = facility(1, 20, 0, 1000, 5);
    const near = facility(2, 0, 0, 10, 5);
    const a = allocate('health', [far, near], [consumer(7, 3, 0, 30), consumer(8, 12, 0, 5)]);
    expect(allocationIssue(a)).toBeNull();
    // Consumer 7 is 2.55 from the near one only; consumer 8 is 11.5 and 8.5 away — out of both.
    expect(a.facilities).toEqual([load(1, 0, 0, 1000), load(2, 10, 30, 10)]);
    expect(a.consumers).toEqual([
      { id: 7, demand: 30, served: 10, coverage: 1 / 3, gap: 'over_capacity' },
      { id: 8, demand: 5, served: 0, coverage: 0, gap: 'out_of_range' },
    ]);
  });

  it('tells apart a shortage of places, no facility in reach, a facility that does not work and no road', () => {
    const facilities = [facility(1, 10, 10, 50, 4), facility(2, 30, 10, 0, 4, 'unfunded')];
    const consumers = [
      consumer(1, 12, 10, 40), // 1.58 from the centre: served first
      consumer(2, 14, 12, 40), // 3.81: gets the 10 left — over capacity
      consumer(3, 20, 10, 40), // 9.51: nothing in reach
      consumer(4, 33, 10, 40), // only the stopped facility reaches it
      consumer(5, 11, 13, 40, { road: false }), // in reach, but no road of its own
    ];
    const a = allocate('health', facilities, consumers);
    expect(allocationIssue(a)).toBeNull();
    expect(a.consumers.map((c) => [c.id, c.served, c.gap])).toEqual([
      [1, 40, 'none'],
      [2, 10, 'over_capacity'],
      [3, 0, 'out_of_range'],
      [4, 0, 'not_working'],
      [5, 0, 'no_road'],
    ]);
    // Users of the working one: its 50 and the 30 its consumer 2 still lacks; the stopped one has none.
    expect(a.facilities).toEqual([load(1, 50, 80, 50), load(2, 0, 0, 0, 'unfunded', 0)]);
    expect(a).toMatchObject({ demand: 200, served: 50 });
  });

  it('equal distances go by facility id, then consumer id; the input order does not matter', () => {
    // A consumer centre (4.5, 0.5) equally far from both centres (1, 1) and (8, 1): the lower facility id gives first.
    const facilities = [facility(6, 7, 0, 30), facility(3, 0, 0, 30)];
    const tie = allocate('education', facilities, [consumer(5, 4, 0, 20)]);
    expect(allocationIssue(tie)).toBeNull();
    expect(tie.facilities.map((f) => [f.id, f.served])).toEqual([
      [3, 20],
      [6, 0],
    ]);
    expect(allocate('education', [...facilities].reverse(), [consumer(5, 4, 0, 20)])).toEqual(tie);

    // Two consumers (centres (4.5, 0.5) and (4.5, 1.5)) equally far from one facility of 30: the lower id first.
    const consumers = [consumer(9, 4, 0, 20), consumer(4, 4, 1, 20)];
    const a = allocate('education', [facility(1, 0, 0, 30)], consumers);
    expect(allocationIssue(a)).toBeNull();
    expect(a.consumers.map((c) => [c.id, c.served, c.gap])).toEqual([
      [4, 20, 'none'],
      [9, 10, 'over_capacity'],
    ]);
    expect(allocate('education', [facility(1, 0, 0, 30)], [...consumers].reverse())).toEqual(a);
  });

  it('buildings without demand take no places; they are reached only by a working facility, with a road', () => {
    const a = allocate(
      'education',
      [facility(1, 0, 0, 10, 4), facility(2, 20, 0, 0, 4, 'unfunded')],
      [consumer(1, 3, 0, 0), consumer(2, 4, 0, 10), consumer(3, 2, 1, 0, { road: false }), consumer(4, 22, 0, 0), consumer(5, 9, 0, 0)],
    );
    expect(allocationIssue(a)).toBeNull();
    expect(a.reached).toEqual([1]);
    expect(a.consumers).toEqual([{ id: 2, demand: 10, served: 10, coverage: 1, gap: 'none' }]);
    expect([1, 2, 3, 4, 5, 99].map((id) => effectCoverage(a, id))).toEqual([1, 1, 0, 0, 0, 0]);
    expect([...coverageMap(a)]).toEqual([
      [2, 1],
      [1, 1],
    ]);
  });

  it('a 2×2 consumer counts from its centre, also when its anchor lies in another bucket', () => {
    // Facility centre (18, 18), radius 3. A 2×2 anchored at (15, 15) — the bucket left of and above the
    // facility's — has its centre at (16, 16): 2.83 away. A 1×1 at (15, 15) has its centre 3.54 away.
    const f = facility(1, 17, 17, 100, 3);
    const big = { ...consumer(1, 15, 15, 40), w: 2 as const, h: 2 as const };
    const a = allocate('health', [f], [big, consumer(2, 15, 15, 5)]);
    expect(centreDistance(f, big)).toBeCloseTo(2 * Math.SQRT2, 12);
    expect(a.consumers.map((c) => [c.id, c.served, c.gap])).toEqual([
      [1, 40, 'none'],
      [2, 0, 'out_of_range'],
    ]);
  });

  it('empty lists, zero demand and map corners give finite, stable results', () => {
    const none = allocate('health', [], []);
    expect(none).toEqual({ service: 'health', demand: 0, served: 0, facilities: [], consumers: [], reached: [] });
    expect(allocationIssue(none)).toBeNull();

    const noFacility = allocate('health', [], [consumer(1, 0, 0, 5), consumer(2, 0, 0, 0)]);
    expect(noFacility.consumers).toEqual([{ id: 1, demand: 5, served: 0, coverage: 0, gap: 'out_of_range' }]);
    expect(noFacility.reached).toEqual([]);

    const noConsumer = allocate('health', [facility(1, 0, 0, 50)], []);
    expect(noConsumer.facilities).toEqual([load(1, 0, 0, 50)]);

    const corner = allocate('health', [facility(1, 0, 0, 50, 3), facility(2, 254, 254, 50, 3)], [consumer(3, 0, 3, 7), consumer(4, 255, 255, 7)]);
    expect(corner.consumers.map((c) => [c.id, c.served])).toEqual([
      [3, 7],
      [4, 7],
    ]);
    for (const a of [none, noFacility, noConsumer, corner]) {
      expect(allocationIssue(a)).toBeNull();
      for (const c of a.consumers) expect(Number.isFinite(c.coverage)).toBe(true);
    }
  });

  it('radius 0 reaches only a consumer centred on its own centre; 0 places serve nobody even while working', () => {
    const big = { ...consumer(1, 5, 5, 4), w: 2 as const, h: 2 as const };
    const a = allocate('education', [facility(1, 5, 5, 10, 0), facility(2, 20, 20, 0, 6)], [big, consumer(2, 6, 6, 4), consumer(3, 21, 21, 4)]);
    expect(allocationIssue(a)).toBeNull();
    expect(a.consumers.map((c) => [c.id, c.served, c.gap])).toEqual([
      [1, 4, 'none'],
      [2, 0, 'out_of_range'],
      [3, 0, 'over_capacity'],
    ]);
    // The working one without places has the 4 it cannot serve as users: grade 0.
    expect(a.facilities.map((f) => [f.id, f.users, facilityGrade(f)])).toEqual([
      [1, 4, 5],
      [2, 4, 0],
    ]);
  });

  it('a fractional radius (a bus funding below 100 %) counts exactly', () => {
    // Centre (1, 1); home centres (9.5, 3.5) at 8.86 and (10.5, 0.5) at 9.51 — the radius 9.3 between them.
    const f = facility(1, 0, 0, 100, 9.3);
    const a = allocate('education', [f], [consumer(1, 9, 3, 5), consumer(2, 10, 0, 5)]);
    expect(a.consumers.map((c) => [c.id, c.gap])).toEqual([
      [1, 'none'],
      [2, 'out_of_range'],
    ]);
  });

  it('rejects bad input instead of allocating it', () => {
    expect(() => allocate('education', [{ ...facility(1, 0, 0, 10), effective: -1 }], [])).toThrow(/facility 1/);
    expect(() => allocate('education', [{ ...facility(1, 0, 0, 10), effective: 2.5 }], [])).toThrow(/facility 1/);
    expect(() => allocate('education', [{ ...facility(1, 0, 0, 10), places: 1.5 }], [])).toThrow(/facility 1/);
    expect(() => allocate('education', [{ ...facility(1, 0, 0, 10), radius: -1 }], [])).toThrow(/facility 1/);
    expect(() => allocate('education', [{ ...facility(1, 0, 0, 10), radius: Number.NaN }], [])).toThrow(/facility 1/);
    expect(() => allocate('education', [], [consumer(1, 0, 0, 1.5)])).toThrow(/consumer 1/);
    // A lot is at most 8 tiles a side (P5-02: farms up to 8×8): a wider consumer is bad input, 8 is not.
    expect(() => allocate('education', [], [{ ...consumer(1, 0, 0, 1), w: MAX_FOOTPRINT_SIDE + 1 }])).toThrow(/consumer 1/);
    expect(() => allocate('education', [], [{ ...consumer(1, 0, 0, 1), w: MAX_FOOTPRINT_SIDE }])).not.toThrow();
  });

  it('spatial buckets and the counting sorts give exactly the all-pairs answer on dense random layouts', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const rnd = lcg(seed);
      const size = seed === 5 ? 256 : 64;
      const statuses: FacilityStatus[] = ['working', 'working', 'working', 'construction', 'unfunded'];
      const facilities = Array.from({ length: 12 }, (_, k) => {
        const places = Math.floor(rnd() * 300);
        // Some on strike (20 %), radii whole and fractional.
        const effective = k % 4 === 3 ? Math.floor(places * 0.2) : places;
        const radius = k % 2 === 0 ? 4 + Math.floor(rnd() * 13) : 4 + Math.round(rnd() * 13e6) / 1e6;
        return facility(100 + ((k * 7) % 12), Math.floor(rnd() * (size - 1)), Math.floor(rnd() * (size - 1)), effective, radius, statuses[k % 5]!, places);
      });
      const consumers = Array.from({ length: 400 }, (_, k) => {
        const big = rnd() < 0.2;
        return {
          ...consumer(1 + k, Math.floor(rnd() * (size - 1)), Math.floor(rnd() * (size - 1)), Math.floor(rnd() * 60), { road: rnd() < 0.9 }),
          ...(big ? { w: 2 as const, h: 2 as const } : {}),
        };
      });
      const a = allocate('education', facilities, consumers);
      expect(allocationIssue(a)).toBeNull();
      const ref = bruteForce(facilities, consumers);
      expect({ ...a, facilities: a.facilities.map((f) => ({ ...f, users: Math.round(f.users * 1e6) })) }).toEqual({
        ...ref,
        facilities: ref.facilities.map((f) => ({ ...f, users: Math.round(f.users * 1e6) })),
      });
      expect(a.served).toBeLessThanOrEqual(a.demand);
    }
  });
});

describe('the places grade (BALANCE §5, §21–§23; P3-07)', () => {
  it('5 of 5 with a place for every user, less in proportion', () => {
    expect(placesGrade(500, 0)).toBe(5);
    expect(placesGrade(500, 500)).toBe(5);
    expect(placesGrade(800, 500)).toBe(5);
    expect(placesGrade(400, 500)).toBe(4);
    expect(placesGrade(0, 500)).toBe(0);
  });

  it('overcrowded: the grade falls below 5 and coverage falls in proportion — two schools never above 100 %', () => {
    // 500 places, 1 000 pupils in reach: half are taught, grade 2.5.
    const homes = Array.from({ length: 20 }, (_, k) => consumer(k + 1, 2 + (k % 5), 2 + Math.floor(k / 5), 50));
    const one = allocate('education', [facility(1, 0, 0, 500, 24)], homes);
    expect(allocationIssue(one)).toBeNull();
    expect(one.served).toBe(500);
    expect(one.served / one.demand).toBe(0.5);
    expect(one.facilities[0]!.users).toBe(1000);
    expect(facilityGrade(one.facilities[0]!)).toBe(2.5);
    expect(allocationGrade(one)).toEqual({ places: 500, users: 1000, grade: 2.5 });
    // Coverage is the grade over 5.
    expect(one.served / one.demand).toBe(allocationGrade(one).grade / 5);

    // A second school of 500 beside it: everyone is taught, nobody twice; the users split by who serves them.
    const two = allocate('education', [facility(1, 0, 0, 500, 24), facility(2, 0, 2, 500, 24)], homes);
    expect(allocationIssue(two)).toBeNull();
    expect(two.served).toBe(two.demand);
    for (const c of two.consumers) expect(c.coverage).toBe(1);
    expect(two.facilities.reduce((n, f) => n + f.users, 0)).toBe(1000);
    expect(allocationGrade(two).grade).toBe(5);

    // Three schools of 500 for 1 000 pupils: a third more places than users, still 5 and never above 100 %.
    const three = allocate('education', [facility(1, 0, 0, 500, 24), facility(2, 0, 2, 500, 24), facility(3, 2, 0, 500, 24)], homes);
    expect(three.served).toBe(1000);
    expect(Math.max(...three.consumers.map((c) => c.coverage))).toBe(1);
  });

  it('users split the unmet demand evenly among the full facilities that reach it', () => {
    // Two schools of 10 both reaching one home of 40: each serves 10, the 20 unmet go 10 + 10.
    const a = allocate('education', [facility(1, 0, 0, 10, 10), facility(2, 6, 0, 10, 10)], [consumer(1, 4, 0, 40)]);
    expect(a.facilities.map((f) => [f.id, f.served, f.users])).toEqual([
      [1, 10, 20],
      [2, 10, 20],
    ]);
    expect(allocationGrade(a)).toEqual({ places: 20, users: 40, grade: 2.5 });
  });

  it('a strike cuts the places served, not the places the grade counts', () => {
    const homes = Array.from({ length: 8 }, (_, k) => consumer(k + 1, 3 + k, 3, 50));
    const calm = allocate('education', [facility(1, 0, 0, 500, 24)], homes);
    const strike = allocate('education', [facility(1, 0, 0, 100, 24, 'working', 500)], homes);
    expect(calm.served).toBe(400);
    expect(strike.served).toBe(100);
    expect(strike.facilities[0]).toMatchObject({ places: 500, effective: 100, users: 400 });
    expect(allocationGrade(strike).grade).toBe(5);
    expect(allocationGrade(calm).grade).toBe(5);
  });

  it('stopped facilities have no grade and do not count towards the department', () => {
    const a = allocate('health', [facility(1, 0, 0, 0, 24, 'unfunded'), facility(2, 0, 4, 50, 24)], [consumer(1, 2, 2, 100)]);
    expect(facilityGrade(a.facilities[0]!)).toBeNull();
    expect(allocationGrade(a)).toEqual({ places: 50, users: 100, grade: 2.5 });
  });
});
