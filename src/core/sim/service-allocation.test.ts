import { describe, expect, it } from 'vitest';
import { allocationIssue, type FacilityStatus, type ServiceAllocation } from '../contracts.ts';
import {
  allocate,
  coverageMap,
  effectCoverage,
  footprintsDistance,
  type AllocationConsumer,
  type AllocationFacility,
} from './service-allocation.ts';

function facility(id: number, x: number, y: number, effective: number, radius = 5, status: FacilityStatus = 'working'): AllocationFacility {
  return { id, x, y, w: 2, h: 2, status, nominal: Math.max(effective, 100), effective: status === 'working' ? effective : 0, radius };
}

function consumer(id: number, x: number, y: number, demand: number, extra: Partial<AllocationConsumer> = {}): AllocationConsumer {
  return { id, x, y, w: 1, h: 1, demand, road: true, ...extra };
}

/** Every pair checked against every facility: the reference the buckets must agree with. */
function bruteForce(facilities: AllocationFacility[], consumers: AllocationConsumer[]): ServiceAllocation {
  const fs = [...facilities].sort((a, b) => a.id - b.id);
  const cs = [...consumers].sort((a, b) => a.id - b.id);
  const pairs: [number, number, number][] = [];
  fs.forEach((f, fi) =>
    cs.forEach((c, ci) => {
      const d = footprintsDistance(f, c);
      if (f.status === 'working' && c.road && c.demand > 0 && d <= f.radius) pairs.push([d, fi, ci]);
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
  const inRange = (c: AllocationConsumer, working: boolean): boolean =>
    fs.some((f) => (f.status === 'working') === working && footprintsDistance(f, c) <= f.radius);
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
    service: 'police',
    demand: consumersOut.reduce((s, c) => s + c.demand, 0),
    served: consumersOut.reduce((s, c) => s + c.served, 0),
    facilities: fs.map((f, fi) => ({ id: f.id, status: f.status, nominal: f.nominal, effective: f.status === 'working' ? f.effective : 0, served: given[fi]! })),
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

describe('footprintsDistance', () => {
  it('is the Chebyshev distance between the nearest tiles of two footprints', () => {
    const school = { x: 10, y: 10, w: 2, h: 2 };
    expect(footprintsDistance(school, { x: 12, y: 10, w: 1, h: 1 })).toBe(1); // side by side
    expect(footprintsDistance(school, { x: 11, y: 11, w: 1, h: 1 })).toBe(0); // inside
    expect(footprintsDistance(school, { x: 15, y: 7, w: 1, h: 1 })).toBe(4);
    expect(footprintsDistance(school, { x: 5, y: 14, w: 2, h: 2 })).toBe(4); // 4 across, 3 down
    expect(footprintsDistance({ x: 5, y: 14, w: 2, h: 2 }, school)).toBe(4);
  });
});

describe('allocate (GAME_DESIGN §3.2)', () => {
  it('two facilities never serve one consumer over 100%: the nearer one gives first, the other the rest', () => {
    const a = allocate('police', [facility(2, 0, 0, 80), facility(1, 10, 0, 80)], [consumer(5, 5, 0, 100)]);
    expect(allocationIssue(a)).toBeNull();
    // Distance 4 from facility 2 (x 0..1), 5 from facility 1: the nearer one serves first despite its higher id.
    expect(a.facilities).toEqual([
      { id: 1, status: 'working', nominal: 100, effective: 80, served: 20 },
      { id: 2, status: 'working', nominal: 100, effective: 80, served: 80 },
    ]);
    expect(a.consumers).toEqual([{ id: 5, demand: 100, served: 100, coverage: 1, gap: 'none' }]);
    expect(a).toMatchObject({ demand: 100, served: 100 });
  });

  it('much capacity does not help a consumer outside the radius: the far free facility stays idle', () => {
    const far = facility(1, 20, 0, 1000, 5);
    const near = facility(2, 0, 0, 10, 5);
    const a = allocate('fire', [far, near], [consumer(7, 3, 0, 30), consumer(8, 12, 0, 5)]);
    expect(allocationIssue(a)).toBeNull();
    expect(a.facilities.find((f) => f.id === 1)).toMatchObject({ effective: 1000, served: 0 });
    // Consumer 7 is within reach of the near one only (capacity 10); consumer 8 of neither (distance 11 and 8).
    expect(a.consumers).toEqual([
      { id: 7, demand: 30, served: 10, coverage: 1 / 3, gap: 'over_capacity' },
      { id: 8, demand: 5, served: 0, coverage: 0, gap: 'out_of_range' },
    ]);
  });

  it('tells apart a shortage of places, no facility in reach, a facility that does not work and no road', () => {
    const facilities = [facility(1, 10, 10, 50, 4), facility(2, 30, 10, 0, 4, 'no_power')];
    const consumers = [
      consumer(1, 12, 10, 40), // distance 1: served first
      consumer(2, 14, 12, 40), // distance 3: gets the 10 left — over capacity
      consumer(3, 20, 10, 40), // distance 9: nothing in reach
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
    expect(a.facilities).toEqual([
      { id: 1, status: 'working', nominal: 100, effective: 50, served: 50 },
      { id: 2, status: 'no_power', nominal: 100, effective: 0, served: 0 },
    ]);
    expect(a).toMatchObject({ demand: 200, served: 50 });
  });

  it('equal distances go by facility id, then consumer id; the input order does not matter', () => {
    // A consumer 3 tiles from both facilities (x 0..1 and x 7..8): the lower facility id gives first.
    const facilities = [facility(6, 7, 0, 30), facility(3, 0, 0, 30)];
    const tie = allocate('education', facilities, [consumer(5, 4, 0, 20)]);
    expect(allocationIssue(tie)).toBeNull();
    expect(tie.facilities.map((f) => [f.id, f.served])).toEqual([
      [3, 20],
      [6, 0],
    ]);
    expect(allocate('education', [...facilities].reverse(), [consumer(5, 4, 0, 20)])).toEqual(tie);

    // Two consumers 3 tiles from one facility of 30: the lower consumer id is served first.
    const consumers = [consumer(9, 4, 0, 20), consumer(4, 4, 1, 20)];
    const a = allocate('education', [facility(1, 0, 0, 30)], consumers);
    expect(allocationIssue(a)).toBeNull();
    expect(a.consumers.map((c) => [c.id, c.served, c.gap])).toEqual([
      [4, 20, 'none'],
      [9, 10, 'over_capacity'],
    ]);
    expect(allocate('education', [facility(1, 0, 0, 30)], [...consumers].reverse())).toEqual(a);
  });

  it('buildings without demand take no capacity; they are reached only by a working facility, with a road', () => {
    const a = allocate(
      'police',
      [facility(1, 0, 0, 10, 3), facility(2, 20, 0, 0, 3, 'unfunded')],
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

  it('a 2×2 consumer counts from its nearest tile, also when its anchor lies in another bucket', () => {
    // Facility at x 19..20, radius 3: reach x 16..23. A 2×2 anchored at (15, 15) covers x 15..16, y 15..16,
    // its anchor in the bucket left of the reach box.
    const f = facility(1, 19, 19, 100, 3);
    const big = { ...consumer(1, 15, 15, 40), w: 2 as const, h: 2 as const };
    const a = allocate('fire', [f], [big, consumer(2, 15, 19, 5)]);
    expect(footprintsDistance(f, big)).toBe(3);
    expect(a.consumers.map((c) => [c.id, c.served, c.gap])).toEqual([
      [1, 40, 'none'],
      [2, 0, 'out_of_range'], // a 1×1 at x 15 is 4 away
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
    expect(noConsumer.facilities).toEqual([{ id: 1, status: 'working', nominal: 100, effective: 50, served: 0 }]);

    const corner = allocate('health', [facility(1, 0, 0, 50, 2), facility(2, 254, 254, 50, 2)], [consumer(3, 0, 3, 7), consumer(4, 255, 255, 7)]);
    expect(corner.consumers.map((c) => [c.id, c.served])).toEqual([
      [3, 7],
      [4, 7],
    ]);
    for (const a of [none, noFacility, noConsumer, corner]) {
      expect(allocationIssue(a)).toBeNull();
      for (const c of a.consumers) expect(Number.isFinite(c.coverage)).toBe(true);
    }
  });

  it('a facility with radius 0 serves only what overlaps it; 0 effective serves nobody even while working', () => {
    const a = allocate('police', [facility(1, 5, 5, 10, 0), facility(2, 20, 20, 0, 6)], [consumer(1, 6, 6, 4), consumer(2, 7, 5, 4), consumer(3, 21, 21, 4)]);
    expect(allocationIssue(a)).toBeNull();
    expect(a.consumers.map((c) => [c.id, c.served, c.gap])).toEqual([
      [1, 4, 'none'],
      [2, 0, 'out_of_range'],
      [3, 0, 'over_capacity'],
    ]);
  });

  it('rejects bad input instead of allocating it', () => {
    expect(() => allocate('police', [{ ...facility(1, 0, 0, 10), effective: -1 }], [])).toThrow(/facility 1/);
    expect(() => allocate('police', [{ ...facility(1, 0, 0, 10), effective: 2.5 }], [])).toThrow(/facility 1/);
    expect(() => allocate('police', [{ ...facility(1, 0, 0, 10), radius: -1 }], [])).toThrow(/facility 1/);
    expect(() => allocate('police', [], [consumer(1, 0, 0, 1.5)])).toThrow(/consumer 1/);
    expect(() => allocate('police', [], [{ ...consumer(1, 0, 0, 1), w: 3 as 2 }])).toThrow(/consumer 1/);
  });

  it('spatial buckets give exactly the all-pairs answer on dense random layouts', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const rnd = lcg(seed);
      const size = seed === 5 ? 256 : 64;
      const statuses: FacilityStatus[] = ['working', 'working', 'working', 'no_power', 'unfunded'];
      const facilities = Array.from({ length: 12 }, (_, k) =>
        facility(100 + ((k * 7) % 12), Math.floor(rnd() * (size - 1)), Math.floor(rnd() * (size - 1)), Math.floor(rnd() * 300), 4 + Math.floor(rnd() * 13), statuses[k % 5]!),
      );
      const consumers = Array.from({ length: 400 }, (_, k) => {
        const big = rnd() < 0.2;
        return {
          ...consumer(1 + k, Math.floor(rnd() * (size - 1)), Math.floor(rnd() * (size - 1)), Math.floor(rnd() * 60), { road: rnd() < 0.9 }),
          ...(big ? { w: 2 as const, h: 2 as const } : {}),
        };
      });
      const a = allocate('police', facilities, consumers);
      expect(allocationIssue(a)).toBeNull();
      expect(a).toEqual(bruteForce(facilities, consumers));
      expect(a.served).toBeLessThanOrEqual(a.demand);
    }
  });
});
