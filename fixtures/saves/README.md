# Save fixtures

Cities in the save format (`src/persistence/format.ts`, format `city-builder-save`, version 1) that tests,
demos and benchmarks load with `?load=fixture:<name>` or `__city.load('fixture:<name>')`.

- `npm run dev` serves them from this folder: `GET /__saves/fixtures/<name>` (`tools/vite-plugin-saves.ts`).
- `npm run build` copies them to `dist/fixtures/<name>.json`, so the static build loads them too.
- File names are slot names: `[a-z0-9_-]{1,64}.json`.
- `legacy/` holds the immutable golden v1 saves (`legacy/README.md`): never re-saved, not served to the game.

Since proto-2 (P2-00) the state has parts that v1 files lack (density layer, proto-2 building fields,
funding, options, incident RNG, adaptation, waste store). Loading a v1 file fills them with neutral
values (R/C/I lots get `high` density). The hashes below are of the v1 projection,
`hashState(v1Projection(state))` (`src/core/v1-projection.ts`), which is what `__city.hash()` showed
under the first prototype. The autoplayer cities were regrown in P2-01, when density started to limit
growth: they are written in the intermediate format (still version 1, with the proto-2 parts and
`adaptation: null`; P2-07 releases v2). `e2e-town-32.json` is still the first prototype's v1 file.

| File | What | Used by |
|---|---|---|
| `demo-64.json` | "Demo City": 64×64, seed 4, nine years of the `reasonable` autoplayer, all zoned `high` (Jan 1, 2009; ~10 200 residents, 777 buildings of every zone and stage, 2×2 of R, C and I, 5 power plants, 4 water pumps) | visual review, screenshots (T18), e2e |
| `stress-64.json` | "Stress Town": 64×64, seed 4, twelve years of the `stress` autoplayer: every block zoned `high`, 2 990 buildings (60% stage 1, 3 merged 2×2: the 7 plants it could fit run at capacity), ~25 300 residents (~200 KB) — PLAN §6's "built-up 64×64" | performance (T19) |
| `stress-128.json` | "Stress City": 128×128, seed 3, twelve years of the `stress` autoplayer: every block zoned `high`, ~11 100 buildings (69 merged 2×2), ~127 000 residents (~0.73 MB) | performance (T19) |
| `e2e-start.json` | "Starter Town": 32×32, seed 2026, eight months of the `starter` autoplayer: street grid by the highway, R/C/I blocks zoned `high`, a power plant and a water pump, ~80 stage-1 buildings and a dozen construction sites (320 residents) | e2e (T17) |
| `e2e-town-32.json` | "Fixture Falls": 32×32, seed 2026, a street grid west of the highway, R/C/I zones, a power plant and a water pump, 400 days of growth (Feb 11, 2001; 120 buildings, ~580 residents) | `tests/e2e/saves.spec.ts` |

## Recreating the autoplayer cities

The simulation is deterministic: the same seed, strategy and balance give the same city (only `savedAt` and
`meta.createdAt` differ). The console run (`tools/sim-cli.ts`, T16) plays it without a browser and writes
the save; the last line prints the state hash to compare with:

```bash
npm run sim -- --strategy reasonable --seed 4 --years 9 --name "Demo City" --save fixtures/saves/demo-64.json
npm run sim -- --strategy stress --seed 4 --size 64 --years 12 --name "Stress Town" --quiet --save fixtures/saves/stress-64.json
npm run sim -- --strategy stress --seed 3 --size 128 --years 12 --name "Stress City" --quiet --save fixtures/saves/stress-128.json
npm run sim -- --strategy starter --seed 2026 --size 32 --years 0 --months 8 --name "Starter Town" --save fixtures/saves/e2e-start.json
```

v1-projection hashes when the fixtures were made (P2-01): `demo-64` `241b9e849421f8d1`, `stress-64` `4e003adfa4974977`,
`stress-128` `1aa371f84b4ac56a`, `e2e-start` `36137ca456420415` (T20: `7c3ff984b4fbfa60`, `bb16a3720d62d80e`,
`ceaa10b2c5971997`, `1dbd808c184458d6`). The buildings of `demo-64` and `e2e-start` are the T20 ones; only the
money spent on zoning differs (`high` costs 20 per tile instead of 5). The `stress` strategy builds its first
power plant at once since P2-01 (it could not save up for one after zoning at `high` prices).
A balance change (`src/core/config/balance.ts`) grows different cities:
rerun the commands, check the numbers in the table above and update them (`tools/fixtures.test.ts`).

## Recreating `e2e-town-32.json`

Open `http://127.0.0.1:5280/?seed=2026&size=32&speed=0&autosave=0` under `npm run dev` and run in the
devtools console:

```js
const c = __city;
const road = (x0, y0, x1, y1) => {
  const path = [];
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let k = 0; k <= n; k++) path.push({ x: x0 + Math.sign(x1 - x0) * k, y: y0 + Math.sign(y1 - y0) * k });
  return { type: 'buildRoad', path };
};
for (const cmd of [
  { type: 'setCityName', name: 'Fixture Falls' },
  road(4, 4, 19, 4), road(4, 10, 19, 10), road(4, 16, 19, 16), road(4, 4, 4, 16), road(12, 4, 12, 16),
  { type: 'zone', rect: { x: 5, y: 5, w: 7, h: 5 }, zone: 'R', density: 'high' },
  { type: 'zone', rect: { x: 5, y: 11, w: 7, h: 5 }, zone: 'R', density: 'high' },
  { type: 'zone', rect: { x: 13, y: 5, w: 7, h: 5 }, zone: 'C', density: 'high' },
  { type: 'zone', rect: { x: 13, y: 11, w: 7, h: 5 }, zone: 'I', density: 'high' },
  { type: 'placeBuilding', kind: 'power_plant', x: 1, y: 5 },
  { type: 'placeBuilding', kind: 'water_pump', x: 2, y: 11 },
]) console.assert(c.dispatch(cmd).ok, cmd);
c.step(400);
await c.save('e2e-town-32');
```

then move `saves/e2e-town-32.json` here. The same commands through `GameSession.dispatch` on a paused
session and `session.step(400)` in Node give the same city. `__city.hash()` was `75d24eb8f8d3727e` when the
fixture was last made (T16 balance, before densities: the commands had no `density`, all lots load as `high`).
Since P2-01 zoning without a density gives `low` lots that never pass stage 1, hence `density: 'high'` above;
`high` also costs more, so the recipe now grows a slightly different town. The e2e test checks the name,
the map size, the date and that the town is populated, so that is fine.

## When the format changes

A new save version comes with a migration (`src/persistence/migrations.ts`): fixtures keep loading
through it. Re-save them in the new version when convenient (load, then `__city.save(...)`).
