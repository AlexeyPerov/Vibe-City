import { describe, expect, it } from 'vitest';
import { RoadMask } from '../../core/rules/roads.ts';
import type { Vec3 } from '../mesh-data.ts';
import {
  DECOR_SCALE_JITTER,
  decorMatrix,
  decorTemplate,
  instancePoint,
  instanceRadius,
  LAMP_ARM_REACH,
  LAMP_EDGE_OFFSET,
  lampPositions,
  TREE_SPACING,
  TREE_SPECIES,
  treeTransforms,
  type DecorInstance,
} from './index.ts';

const SEED = 20251108;
const EPS = 1e-9;

/** Tree tiles of a 40×25 patch for every species. */
function sample(seed = SEED): { x: number; y: number; variant: number; list: DecorInstance[] }[] {
  const out = [];
  for (let variant = 1; variant <= 4; variant++) {
    for (let y = 0; y < 25; y++) for (let x = 0; x < 40; x++) out.push({ x, y, variant, list: treeTransforms(x, y, variant, seed) });
  }
  return out;
}

const SAMPLE = sample();
const NS = RoadMask.N | RoadMask.S;
const EW = RoadMask.E | RoadMask.W;

describe('treeTransforms', () => {
  it('is deterministic and depends on the seed and the tile', () => {
    expect(sample()).toEqual(SAMPLE);
    expect(treeTransforms(5, 7, 2, SEED)).toEqual(treeTransforms(5, 7, 2, SEED));
    expect(treeTransforms(5, 7, 2, SEED)).not.toEqual(treeTransforms(5, 7, 2, SEED + 1));
    // Same tile layout shifted to another tile would read as a repeated stamp.
    const local = (list: DecorInstance[], x: number, y: number) => list.map((d) => [d.x - x, d.z - y]);
    expect(local(treeTransforms(6, 7, 2, SEED), 6, 7)).not.toEqual(local(treeTransforms(5, 7, 2, SEED), 5, 7));
  });

  it('gives nothing for a tile without a tree', () => {
    expect(treeTransforms(3, 3, 0, SEED)).toEqual([]);
    expect(treeTransforms(3, 3, -2, SEED)).toEqual([]);
  });

  it('puts 1-3 trees of the tile species, and every count occurs', () => {
    for (let variant = 1; variant <= 4; variant++) {
      const species = TREE_SPECIES[variant - 1]!;
      const counts = new Set<number>();
      for (const { list } of SAMPLE.filter((s) => s.variant === variant)) {
        const trees = list.filter((d) => d.template.startsWith('tree-'));
        expect(trees.every((d) => d.template === species)).toBe(true);
        expect(trees.length).toBeGreaterThanOrEqual(1);
        expect(trees.length).toBeLessThanOrEqual(3);
        counts.add(trees.length);
        const bushes = list.filter((d) => d.template.startsWith('bush-'));
        expect(bushes.length).toBeLessThanOrEqual(variant === 4 ? 0 : 1);
      }
      expect([...counts].sort(), species).toEqual([1, 2, 3]);
    }
  });

  it('adds an undergrowth bush to roughly a third of the tiles, mostly round ones', () => {
    const tiles = SAMPLE.filter((s) => s.variant !== 4);
    const bushes = tiles.flatMap((s) => s.list).filter((d) => d.template.startsWith('bush-'));
    expect(bushes.length / tiles.length).toBeGreaterThan(0.2);
    expect(bushes.length / tiles.length).toBeLessThan(0.4);
    const flowering = bushes.filter((d) => d.template === 'bush-flowering').length;
    expect(flowering).toBeGreaterThan(0);
    expect(flowering).toBeLessThan(bushes.length / 2);
  });

  it('keeps every footprint inside its tile and trunks apart', () => {
    for (const { x, y, list } of SAMPLE) {
      for (const d of list) {
        const r = instanceRadius(d);
        expect(d.x - r).toBeGreaterThanOrEqual(x - EPS);
        expect(d.x + r).toBeLessThanOrEqual(x + 1 + EPS);
        expect(d.z - r).toBeGreaterThanOrEqual(y - EPS);
        expect(d.z + r).toBeLessThanOrEqual(y + 1 + EPS);
        expect(d.y).toBe(0);
      }
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!;
          const b = list[j]!;
          expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(TREE_SPACING * (instanceRadius(a) + instanceRadius(b)) - EPS);
        }
      }
    }
  });

  it('rotates freely and scales by ±15 % on each axis', () => {
    const all = SAMPLE.flatMap((s) => s.list);
    for (const d of all) {
      expect(d.rotation).toBeGreaterThanOrEqual(0);
      expect(d.rotation).toBeLessThan(Math.PI * 2);
      for (const s of [d.scaleXZ, d.scaleY]) {
        expect(s).toBeGreaterThanOrEqual(1 - DECOR_SCALE_JITTER);
        expect(s).toBeLessThanOrEqual(1 + DECOR_SCALE_JITTER);
      }
    }
    // The whole range is used, not just a sliver of it.
    const scales = all.map((d) => d.scaleXZ);
    expect(Math.min(...scales)).toBeLessThan(0.87);
    expect(Math.max(...scales)).toBeGreaterThan(1.13);
    const turns = all.map((d) => Math.floor(d.rotation / (Math.PI / 2)));
    expect(new Set(turns).size).toBe(4);
  });

  it('keeps instance heights in a tree-like range', () => {
    for (const d of SAMPLE.flatMap((s) => s.list).filter((d) => d.template.startsWith('tree-'))) {
      const h = decorTemplate(d.template).height * d.scaleY;
      expect(h).toBeGreaterThan(0.34);
      expect(h).toBeLessThan(0.95);
    }
  });
});

describe('lampPositions', () => {
  it('puts lamps only on straight pieces: never on crossings, tees, corners or dead ends', () => {
    for (let mask = 0; mask < 16; mask++) {
      let lamps = 0;
      for (let i = 0; i < 24; i++) lamps += lampPositions(mask, i, 3).length + lampPositions(mask, 3, i).length;
      if (mask === NS || mask === EW) expect(lamps, `mask ${mask}`).toBeGreaterThan(0);
      else expect(lamps, `mask ${mask}`).toBe(0);
    }
  });

  it('spaces lamps 3 or 4 tiles apart along a street and alternates the sidewalks', () => {
    const periods = new Set<number>();
    for (let street = 0; street < 30; street++) {
      for (const ns of [true, false]) {
        const hits: { along: number; lamp: DecorInstance }[] = [];
        for (let along = 0; along < 64; along++) {
          const [lamp, ...rest] = ns ? lampPositions(NS, street, along) : lampPositions(EW, along, street);
          expect(rest).toEqual([]);
          if (lamp) hits.push({ along, lamp });
        }
        const gaps = hits.slice(1).map((h, i) => h.along - hits[i]!.along);
        expect(new Set(gaps).size, `street ${street}`).toBe(1);
        expect([3, 4]).toContain(gaps[0]);
        periods.add(gaps[0]!);
        expect(hits[0]!.along).toBeLessThan(4);
        // Alternating sides: consecutive lamps sit on opposite edges of the road.
        for (let i = 1; i < hits.length; i++) {
          const a = hits[i - 1]!.lamp;
          const b = hits[i]!.lamp;
          const offset = (l: DecorInstance) => (ns ? l.x - street : l.z - street);
          expect(Math.abs(offset(a) - offset(b))).toBeCloseTo(1 - 2 * LAMP_EDGE_OFFSET, 9);
        }
      }
    }
    expect([...periods].sort()).toEqual([3, 4]);
  });

  it('stands on the sidewalk and turns its arm over the road', () => {
    const lamp = decorTemplate('street-lamp');
    const head: Vec3 = [0, lamp.height, -LAMP_ARM_REACH];
    for (const [mask, x, y] of [[NS, 4, 0], [NS, 4, 1], [NS, 4, 2], [NS, 4, 3], [EW, 0, 9], [EW, 1, 9], [EW, 2, 9], [EW, 3, 9]] as const) {
      for (const d of lampPositions(mask, x, y)) {
        expect(d.template).toBe('street-lamp');
        expect([d.scaleXZ, d.scaleY, d.y]).toEqual([1, 1, 0]);
        // Pole: mid-tile along the road, LAMP_EDGE_OFFSET in from one edge across it.
        const across = mask === NS ? d.x - x : d.z - y;
        const along = mask === NS ? d.z - y : d.x - x;
        expect(along).toBeCloseTo(0.5, 9);
        expect(Math.min(across, 1 - across)).toBeCloseTo(LAMP_EDGE_OFFSET, 9);
        // The luminaire is closer to the centre line than the pole.
        const tip = instancePoint(d, head);
        const centre = (p: Vec3) => (mask === NS ? Math.abs(p[0] - (x + 0.5)) : Math.abs(p[2] - (y + 0.5)));
        expect(centre(tip)).toBeCloseTo(centre([d.x, 0, d.z]) - LAMP_ARM_REACH, 6);
        // Every vertex of the lamp stays within the road tile.
        const p = lamp.meshData.positions;
        for (let i = 0; i < p.length; i += 3) {
          const [wx, , wz] = instancePoint(d, [p[i]!, p[i + 1]!, p[i + 2]!]);
          expect(wx).toBeGreaterThanOrEqual(x);
          expect(wx).toBeLessThanOrEqual(x + 1);
          expect(wz).toBeGreaterThanOrEqual(y);
          expect(wz).toBeLessThanOrEqual(y + 1);
        }
      }
    }
  });

  it('is a pure function of the mask and the tile', () => {
    for (let i = 0; i < 50; i++) expect(lampPositions(EW, i, 17)).toEqual(lampPositions(EW, i, 17));
  });
});

describe('decorMatrix', () => {
  it('writes the same transform as instancePoint, in Babylon layout (translation in 12-14)', () => {
    const inst: DecorInstance = { template: 'tree-poplar', x: 12.3, y: 0, z: 40.7, rotation: 1.1, scaleXZ: 0.9, scaleY: 1.12 };
    const out = new Float32Array(40).fill(7);
    decorMatrix(inst, out, 20);
    expect(out[19]).toBe(7);
    expect([...out.slice(32, 36)]).toEqual([inst.x, inst.y, inst.z, 1].map(Math.fround));
    expect([out[23], out[27], out[31]]).toEqual([0, 0, 0]);
    for (const p of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.3, 0.7, -0.2]] as const) {
      // Row vector times matrix, as Babylon applies it.
      const m = out.subarray(20, 36);
      const q = [0, 1, 2].map((c) => p[0] * m[c]! + p[1] * m[4 + c]! + p[2] * m[8 + c]! + m[12 + c]!);
      const expected = instancePoint(inst, p);
      for (let c = 0; c < 3; c++) expect(q[c]).toBeCloseTo(expected[c]!, 5);
    }
  });

  it('turns +Z to +X for a quarter turn, like MeshBuilder.rotateY(1)', () => {
    const inst: DecorInstance = { template: 'street-lamp', x: 0, y: 0, z: 0, rotation: Math.PI / 2, scaleXZ: 1, scaleY: 1 };
    const p = instancePoint(inst, [0, 0, 1]);
    expect(p[0]).toBeCloseTo(1, 12);
    expect(p[2]).toBeCloseTo(0, 12);
  });
});
