# Save fixtures

Cities in the save format (`src/persistence/format.ts`, format `city-builder-save`) that tests, demos and
benchmarks load with `?load=fixture:<name>` or `__city.load('fixture:<name>')`.

- `npm run dev` serves them from this folder: `GET /__saves/fixtures/<name>` (`tools/vite-plugin-saves.ts`).
- `npm run build` copies them to `dist/fixtures/<name>.json`, so the static build loads them too.
- File names are slot names: `[a-z0-9_-]{1,64}.json`.
- `legacy/` holds the immutable golden v1 saves (`legacy/README.md`): never re-saved, not served to the game.

**Two kinds of files.** The autoplayer cities (`demo-64`, `stress-64`, `stress-128`, `e2e-start`) are
**version 2** files, the proto-2 format (P2-07): strict, every proto-2 part present, the budget history as
a column table. `e2e-town-32.json` is kept as the **first prototype's version 1** file on purpose: it
loads through the one v1 → v2 migration (`src/persistence/v1-to-v2.ts`) — density `high` on R/C/I lots,
neutral proto-2 parts, legacy budget rows, and the 24-month adaptation from the start of its month
(390–1110) — so `?load=fixture:e2e-town-32` exercises the v1 path in the dev and static builds. The
immutable goldens in `legacy/` are v1 files too.

Each city has two hashes: `hashState` of the loaded state (what `__city.hash()` and the console run
print) and of its v1 projection, `hashState(v1Projection(state))` (`src/core/v1-projection.ts`) — what
the first prototype would see: buildings, money, date, RNG, without the proto-2 parts.

| File | What | Used by |
|---|---|---|
| `demo-64.json` | "Demo City": 64×64, seed 4, nine years of the `reasonable` autoplayer, all zoned `high` (Jan 1, 2009; ~10 100 residents, 945 buildings: R/C/I of every stage, 2×2 of R and C, 5 power plants, 3 water pumps, one police station, fire station, school and hospital, 30 landfill tiles holding ~26 000 units) | visual review, screenshots (T18), e2e |
| `stress-64.json` | "Stress Town": 64×64, seed 4, twelve years of the `stress` autoplayer: every block zoned `high`, 2 800 buildings (mostly stage 1–2, no merged 2×2: the 7 plants it could fit run at capacity), ~23 300 residents, 2 police and 2 fire stations, a school, a hospital, 36 landfill tiles (~88 000 units), 12 buildings lost to fire (~210 KB) — PLAN §6's "built-up 64×64" | performance (T19) |
| `stress-128.json` | "Stress City": 128×128, seed 3, twelve years of the `stress` autoplayer: every block zoned `high`, ~10 700 buildings (16 merged 2×2), ~106 000 residents, 45 service buildings, 252 landfill tiles (~0.76 MB) | performance (T19) |
| `e2e-start.json` | "Starter Town": 32×32, seed 2026, eight months of the `starter` autoplayer: street grid by the highway, R/C/I blocks zoned `high`, a power plant, a water pump and one landfill row, ~80 stage-1 buildings and a dozen construction sites (320 residents) | e2e (T17) |
| `e2e-town-32.json` | "Fixture Falls" (**v1 file**): 32×32, seed 2026, a street grid west of the highway, R/C/I zones, a power plant and a water pump, 400 days of growth (Feb 11, 2001; 120 buildings, ~580 residents) | `tests/e2e/saves.spec.ts` |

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

State hashes of the v2 files (P2-07; the console run prints them on its last line): `demo-64` `7e2465925f987cd8`,
`stress-64` `ca3d4a76cb8bd66c`, `stress-128` `a5d40d56350b08b0`, `e2e-start` `b7328b75f0a2e96b`; `e2e-town-32` after the
migration `3884ef2266a1d866`.

v1-projection hashes when the fixtures were made (P2-06, unchanged by the v2 re-save in P2-07): `demo-64` `8a463370c423f0ed`, `stress-64` `88e5ea580e96f123`,
`stress-128` `70cf4dfad2ea33cb`, `e2e-start` `92add168c08a0936`, `e2e-town-32` `75d24eb8f8d3727e` (P2-01: `241b9e849421f8d1`, `4e003adfa4974977`,
`1aa371f84b4ac56a`, `36137ca456420415`; T20: `7c3ff984b4fbfa60`, `bb16a3720d62d80e`,
`ceaa10b2c5971997`, `1dbd808c184458d6`). Under P2-01 the buildings of `demo-64` and `e2e-start` were the T20 ones; only the
money spent on zoning differed (`high` costs 20 per tile instead of 5). The `stress` strategy builds its first
power plant at once since P2-01 (it could not save up for one after zoning at `high` prices). Since P2-06
the month close runs services, waste and local fires: the planner zones landfill rows when collection falls
short and builds police, fire stations, schools and hospitals from 4 000 residents, so every city above differs.
P2-07 re-saved the four autoplayer cities as v2 with the same commands (same cities, new format). A
balance change (`src/core/config/balance.ts`) grows different cities: rerun the commands, check the numbers
in the table above and update both hashes (`tools/fixtures.test.ts`).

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
A recreated town is written as **v2**; the committed file stays the first prototype's v1 (a byte copy of
`legacy/golden-v1-midmonth.json`), so do not replace it unless the e2e should stop covering the v1 path.
Since P2-01 zoning without a density gives `low` lots that never pass stage 1, hence `density: 'high'` above;
`high` also costs more, so the recipe now grows a slightly different town. The e2e test checks the name,
the map size, the date and that the town is populated, so that is fine.

## When the format changes

A new save version comes with a migration step (`src/persistence/migrations.ts`): fixtures keep loading
through it. Re-save the autoplayer cities in the new version by rerunning their recipes (P2-07 did so for
v2); keep `e2e-town-32.json` and `legacy/` as they are.
