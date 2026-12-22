# Save fixtures

Cities in the save format (`src/persistence/format.ts`, format `city-builder-save`) that tests, demos and
benchmarks load with `?load=fixture:<name>` or `__city.load('fixture:<name>')`.

- `npm run dev` serves them from this folder: `GET /__saves/fixtures/<name>` (`tools/vite-plugin-saves.ts`).
- `npm run build` copies them to `dist/fixtures/<name>.json`, so the static build loads them too.
- File names are slot names: `[a-z0-9_-]{1,64}.json`.

**Every file is version 5**, the proto-5 format (P5-00: the elevation layer, the map's terrain preset and water level,
the developer, stage and facing of buildings): strict, every part present, the budget history as a column table. It is
the only version the game reads: old saves are not kept while the game is in active development (DECISIONS proto-3
P3-D02, proto-5 P5-D04) — a v1–v4 file is refused as `outdated_format`, there are no migrations, and the golden v1
saves of proto-2 (`legacy/`) were deleted with the v1 transition.

Each city has one hash: `hashState` of the loaded state (what `__city.hash()` and the console run print).

| File | What | Used by |
|---|---|---|
| `demo-64.json` | "Demo City": 64×64, seed 4, eleven years of the `demo` autoplayer (P5-03: twelve developer types, stages opened by the population of each type): `high` downtown and `medium` suburbs grown to stages 1–6 (homes 85 / 48 / 51 / 31 / 11 / 6 by stage), 11 developer types, five plazas, a police headquarters and three kiosks, three fire stations, two primary schools and two clinics, a recycling center, eight wind turbines and two water towers on ~400 tiles of pipe, power and water departments at 95 % (no sparks, bursts or strikes), four ordinances, 120 months of budget history, landfill blocks (Jan 1, 2011; ~7 600 residents, 501 buildings, 170 KB) | visual review, screenshots (T18), e2e |
| `stress-64.json` | "Stress Town": 64×64, seed 4, twelve years of the `stress` autoplayer: blocks zoned by the thresholds of their types (P5-03), 427 buildings of stages up to 5, ~7 100 residents, 10 service buildings, plazas and 41 landfill tiles; wind turbines and water towers — PLAN §7's "built-up 64×64" | performance (T19, P2-13) |
| `stress-128.json` | "Stress City": 128×128, seed 3, twelve years of the `stress` autoplayer: 423 buildings up to stage 6, ~8 300 residents (P5-03: the larger stages wait for the population of their type), 9 service buildings, plazas, 43 landfill tiles | performance (T19, P2-13) |
| `e2e-start.json` | "Starter Town": 32×32, seed 2026, eight months of the `starter` autoplayer: street grid by the highway, R/C/I blocks zoned `high`, a wind turbine, a water tower on pipes and a landfill, 59 buildings of 10 developer types (~400 residents), ~85 400 in funds, no loan | e2e (T17, the loan flow of `management.spec.ts`) |
| `e2e-capped.json` | "Capped Town": 64×64, seed 1, five years of the `no-parks` autoplayer (P5-04): no park or plaza, so **medium-wealth homes stand at their demand cap** (~2 060 of 2 040: 2 000 and two clinics) and the R bar's main driver is the cap, its fix a plaza; ~5 700 residents, 445 buildings (Jan 1, 2005; 160 KB) | e2e (P5-04: the cap in the demand panel, a plaza lifts it) |
| `e2e-fire.json` | "Fire Town": 32×32, seed 2033, 13 months of the `starter` autoplayer: local fires on, no fire station, a fire hotspot of 61 tiles at (3, 24) (the Hazard map); on a month boundary (Feb 1, 2001; ~590 residents, 96 buildings). **The month after it loads a random fire burns out house 82, a 1×3 lot at (18, 26)** (since P5-03) — `tools/fixtures.test.ts` pins it | e2e (P2-14, the local fire of `systems.spec.ts`) |
| `e2e-town-32.json` | "Fixture Falls": 32×32, seed 2026, a street grid west of the highway, R/C/I zones, a coal plant across the highway and a water pump, 400 days of growth (Feb 11, 2001; 47 buildings on lots, ~260 residents; P5-03) | `tests/e2e/saves.spec.ts` |
| `e2e-aging.json` | "Aging Falls": `e2e-town-32`'s commands, then its coal plant set to the last hundredth of its life (`debugSetWear` 999 900: condition 0 %, 2 MWh of its 6 000, upkeep ×3, the town dark) and its pump to 900 000 (condition 10 %: 55 % of its output, upkeep ×1.5). **The plant explodes at the first close after the load** (Mar 1, 2001) — `tools/fixtures.test.ts` pins it (P4-08) | e2e (P4-09: aging, the ruin and its replacement) |
| `e2e-networks.json` | "Pump Falls": `e2e-town-32`'s commands (named "Pump Falls"), then east of the highway a road (21, 8)–(25, 8), four coal plants at (22, 4), (27, 4), (22, 9), (27, 9) and a water pump at (26, 8) between them with a pipe to (26, 10), on a 50 000 loan; on a month boundary (Mar 1, 2001). **The pump stands in water polluted over 512 (≈ 539) and pumps nothing; a water treatment plant at (5, 17) brings it back** — `tools/fixtures.test.ts` pins the first (P4-09) | e2e (P4-09: a pump over dirty water and the treatment plant) |
| `e2e-terrain.json` | "River Bend": 32×32, seed 2026, the **River** preset (P5-01): the highway runs north–south at x = 20 and bridges the river (rows 19–23); a street grid on the north bank's slopes with R zones (medium) up to 3 m steep, a player bridge at x = 8 from (8, 18) to (8, 24), C zones (low) on the south bank, three wind turbines, a power line over the river at x = 6, a pump with a pipe under the street and the bridge, a beach at (1, 24) facing the river; 400 days of growth (Feb 11, 2001; 41 buildings on lots, ~290 residents, 48 KB; P5-03) | e2e (P5-01: picking on slopes, the bridge, screenshots of terrain) |

## Recreating the autoplayer cities

The simulation is deterministic: the same seed, strategy and balance give the same city (only `savedAt` and
`meta.createdAt` differ). The console run (`tools/sim-cli.ts`, T16) plays it without a browser and writes
the save; the last line prints the state hash to compare with:

```bash
npm run sim -- --strategy demo --seed 4 --years 11 --name "Demo City" --save fixtures/saves/demo-64.json
npm run sim -- --strategy stress --seed 4 --size 64 --years 12 --name "Stress Town" --quiet --save fixtures/saves/stress-64.json
npm run sim -- --strategy stress --seed 3 --size 128 --years 12 --name "Stress City" --quiet --save fixtures/saves/stress-128.json
npm run sim -- --strategy starter --seed 2026 --size 32 --years 0 --months 8 --name "Starter Town" --save fixtures/saves/e2e-start.json
npm run sim -- --strategy starter --seed 2033 --size 32 --years 0 --months 13 --name "Fire Town" --save fixtures/saves/e2e-fire.json
npm run sim -- --strategy no-parks --seed 1 --years 5 --name "Capped Town" --quiet --save fixtures/saves/e2e-capped.json
```

State hashes (P5-04: demand caps, connections to SimNation, ordinances by type — the autoplayer cities regrown by their
recipes are the same cities with new hashes, the command-built towns regrow through `GameSession` in Node byte for byte;
P5-03 before it: twelve developer types, demand by type, stages opened by the population of each type, occupancy):
`demo-64` `dbbab15f905ea43c`, `stress-64` `179f27c172b29e8d`, `stress-128` `374005691c24a941`, `e2e-start`
`d37d4a5990e770e6`, `e2e-fire` `0e59b75e209f1442`, `e2e-town-32` `cfec4fc7fc778739`, `e2e-aging` `76e00a5d0dce3ac2`,
`e2e-networks` `b35a2248deb87110`, `e2e-terrain` `6f4d42e97c284759`, `e2e-capped` `2f877517762664a4`. Hashes of earlier files are in the git history of this file.

History of the recipes. P2-12 gave the planner the proto-2 player; `demo-64` is grown by the `demo` strategy so
that the demo shows every system; `stress` never lets services hold zoning back. **P3-00** replaced the
catalog with the SimCity 4 one (SC4 prices and sizes, the proto-2 rules through the bridge of DECISIONS
proto-3 P3-D09) and the 100 000 start: every city was regrown and re-saved as v3. The demo city now takes no
loan and builds no waste-to-energy plant (SC4's costs 25 000 and 1 000 a month): P3-15 regrows it with every
proto-3 system. `e2e-fire` was picked again by searching `starter` towns on 32×32 for a damaging fire on the
first month close after the load: of seeds 2026–2070 only factories burnt (seed 2032 at 22 months, 2064 at 25)
— the first is kept. A balance change (`src/core/config/balance*.ts`)
grows different cities: rerun the commands, check the numbers in the table above and update the hashes in
`tools/fixtures.test.ts` (which also checks what the demo and stress cities contain and that `e2e-fire` still
burns house 130 in its first month — if a regrown town burns another building, pick the recipe again and
update the e2e test that looks for it). **P3-01** (SC4 zoning 10 / 20 / 50, roads 0.10 a tile a month, landfill
50 + 10, a new `ordinances` column of the history) regrew every city by the same recipes; `e2e-fire` now burns house
130 at (27, 24) on the same recipe (the e2e looks for that house), and the demo city took a loan and built a
waste-to-energy plant again. **P3-02** (expense proportional to funding, no base share at 0 %) changed only the
demo city — its autoplayer trims funding in deficit months, which now saves more: it grew larger and needed
neither a loan nor the waste-to-energy plant (the budget e2e takes a loan in it first); the other cities keep
their hashes (they never fund below 100 %). No autoplayer city strikes. **P3-03** (SC4 loans and taxes: 9 % by default and neutral, the tax term as a share of the balance, income by stage, the autoplayer at 9 %) regrew every city by the same recipes, `e2e-town-32` by its commands through `GameSession` in Node; `e2e-fire` now burns house 129 at (27, 26) (the e2e looks for it), and the demo city takes a 10 000 loan in its last months. **P3-04** (ordinances; the `gambling` income line in the ledger, the reports and the history table) regrew every city by the same recipes: no autoplayer enacts an ordinance, so the cities are the same and only the hashes changed (the new zero fields are hashed); `e2e-town-32` again by its commands through `GameSession` in Node. **P3-05** (police as a coverage field without places, crime bred by homes and suppressed at most by half, DECISIONS proto-3 P3-D17) regrew the autoplayer cities by the same recipes: the planner's police coverage is now the share of residents at strength ≥ 100 — met by fewer stations, so `demo-64` (~12 900 residents, no loan) and above all `stress-128` (~2 800 buildings, ~45 000 residents) grow smaller, spending on schools and clinics sooner; `e2e-fire` is the same town (crime moves its desirability, not what it built) and still burns house 129 at (27, 26); `e2e-start` (320 residents, below the penalty ramp) and `e2e-town-32` (~550) keep their hashes. **P3-06** (fire as a coverage field without places, fires by flammability, hotspots and a random chance from the first month, put out by the field's strength, DECISIONS proto-3 P3-D18) regrew every city: every home, shop and factory now draws its fire chance from the incident stream each month, so every hash changed even where nothing burnt (`e2e-start` and `e2e-town-32` are the same towns — 320 and 548 residents, nothing burnt — with another incident stream; `e2e-town-32` again by its commands through `GameSession` in Node). The planner covers the city with fewer fire stations (a field, not 5 000 risk points each): `demo-64` has two instead of five; `stress-64` lost blocks to early fires (~14 700 residents), `stress-128` grew larger (~60 700). The old `e2e-fire` recipe no longer gives a single fire on the first close after the load: a search of `starter` towns (seeds 2026–2070, 8–30 months, no fire station, exactly one damaging fire in the next month) gave seed 2028 at 16 months — a random fire in house 140 at (26, 26), kept so the e2e still burns a house. **P3-07** (schools and clinics with SC4 places within a Euclidean radius of their centre, places and radius by staff and bus or ambulance funding, working without a road, power and water; one patient in eight residents, DECISIONS proto-3 P3-D19) regrew the cities with schools and clinics by the same recipes: they reach farther and need no water, so the planner builds fewer of them and keeps funding up — `demo-64` (~12 600 residents, 1 050 buildings) took a 10 000 loan and a waste-to-energy plant again, `stress-64` (~21 200) and `stress-128` (~85 300, ~7 500 buildings) grew larger. `e2e-start`, `e2e-fire` and `e2e-town-32` have no school or clinic: same towns, same hashes, `e2e-fire` still burns house 140. **P3-08** (growth by SC4: nothing built without power, water from stage 2, 6 / 2 months of trouble, lots built from desirability 50; SC4 desirability terms, air pollution from the footprint's edge, parks Res / Com, DECISIONS proto-3 P3-D20) regrew every city: the `reasonable`, `demo` and `stress` players build power from the first month and count only lots of desirability 50 or more as room to grow (P3-D20), so `demo-64` (~18 650 residents, 1 683 buildings, a loan and a waste-to-energy plant) grew larger, `stress-64` (~18 100, 2 200 buildings) and `stress-128` (~63 400, ~4 200 buildings) smaller (coal plants every few blocks keep homes off their smoke). `e2e-start` is the same town with new desirability (304 residents). The old `e2e-fire` town burnt nothing on its first close: a search of `starter` towns (seeds 2026–2070, 8–30 months, no fire station, exactly one damaging fire in the next month and it a house) gave seed 2029 at 20 months (house at (24, 3), by the top edge) and seed 2033 at 12 months — house 109 at (11, 23), kept. `e2e-town-32` moved its coal plant from (0, 5), next to the homes, where they would no longer grow, to (21, 24) across the highway (the commands below), regrown through `GameSession` in Node. **P3-09** (SC4 waste: landfill tiles of 300 in blocks of at least 2×2 decomposing 7 % a month, at most 15; a landfill NIMBY of −100 within 32 tiles on homes and shops; the collection fee; recycling −20 % of generation; the waste-to-energy plant giving power from what it burnt, DECISIONS proto-3 P3-D21) regrew every autoplayer city: the planner zones landfill 2×2 by 2×2 in blocks far from homes and shops and keeps a block's worth of landfill land claimed ahead. `demo-64` (~19 000 residents, 60 landfill tiles, recycling and a waste-to-energy plant giving 5 000 MWh), `stress-64` (~14 300: its last landfill block is full and no block is left for another — street waste grows) and `stress-128` (~56 800) are smaller; `e2e-start` has a 2×2 landfill instead of a row. The old `e2e-fire` town burnt nothing on its first close: the search (seeds 2026–2070, 8–30 months, no fire station, exactly one damaging fire next month and it a house) gave seed 2033 at 13 months — house 8 at (22, 20), kept. `e2e-town-32` has no landfill: same town, same hash. **P3-10** (power in MWh and water in m³: R/C/I draw by zone and stage, a house 1 MWh, a stage-3 factory 6 MWh and 80 m³; plants give their SC4 output × their funding; a rolling blackout when power is short; DECISIONS proto-3 P3-D22) regrew every city by the same recipes. Power is far cheaper than through the old bridge (a coal plant now covers ~30 000 residents), so the planner builds few plants and spends on growth: `demo-64` (~23 500 residents, one coal plant, no loan), `stress-64` (~33 900) and `stress-128` (~106 500, ~7 550 buildings) grew larger. `e2e-start` and `e2e-fire` are the same towns with new hashes, and `e2e-fire` still burns house 8 at (22, 20). `e2e-town-32` was regrown by its commands through `GameSession` in Node: the P3-09 file no longer matched its recipe (P3-09 kept the P3-08 file), and the regrown town has 120 buildings and ~600 residents. **P3-11** (the news of the month close: strikes, fire
hotspots and repaid loans as core notifications; the demand ordinances as a term of demand) re-saved the autoplayer
cities by the same recipes: no autoplayer enacts an ordinance, so they are the same cities, and the hashes changed
only because a city with a fire hotspot now keeps the cooldown slot of its `fire_hotspot` notification
(`state.cooldowns`). `e2e-town-32` has no hotspot: the same file and hash (checked through `GameSession` in Node);
`e2e-fire` still burns house 8 at (22, 20). **P3-15** (the proto-3 player: the kind of each service, power plant and
water building that brings the most per § of upkeep — wind turbines and water towers while a town is small —, school,
clinic and plant funding to need, SC4 loans of the amount a purchase lacks, ordinances; income tuned to PLAN §6, AP-01
5 / 6 / 5) regrew every city by the same recipes. `demo-64` now shows every proto-3 system (a loan for its
waste-to-energy plant, eight ordinances, schools and plants below 100 %); `stress-64` (~39 600 residents) and
`stress-128` (~53 100) are money-bound. `e2e-start` and `e2e-fire` start with a wind turbine and a water tower instead of
a coal plant and a pump. `e2e-fire` was picked again with a fire hotspot (the P3-17 e2e shows the Hazard map): a search
of `starter` towns (seeds 2026–2060, 8–30 months, no fire station, a hotspot, exactly one damaging fire next month and
it a house) gave seed 2045 at 13 months — house 41 at (22, 27), kept. `e2e-town-32` by its commands through
`GameSession` in Node (the same town: only its funds differ). **P4-00** (the v4 format: power line and pipe layers,
building wear, the power and water departments, utility strikes; the rules are still proto-3's) re-saved every city
by the same recipes: the same cities (`demo-64` 23 386 residents and 2 093 buildings, 221 KB; `stress-64` 39 617;
`stress-128` 53 079 and 3 837 buildings), new hashes only because the new zero fields are hashed. `e2e-town-32` by
its commands through `GameSession` in Node (120 buildings, 600 residents). **P4-01** (power through power lines,
buildings and zones in separate grids, never along roads; the planner joins every grid without a plant to a powered one
with a line) regrew every city by the same recipes: `demo-64` (21 800 residents, 1 967 buildings, 11 line tiles) no
longer takes a loan in its eleven years; `stress-64` (~37 900), `stress-128` (~53 400, 4 114 buildings, 130 line
tiles); `e2e-start` (268 residents) and the old `e2e-fire` town lost their hotspot or fire: a search of `starter` towns
(seeds 2026–2070, 8–30 months, no fire station, a hotspot, exactly one damaging fire next month and it a house) gave
seed 2031 at 22 months, 2033 at 15 and 2044 at 14 — seed 2033, house 153 at (25, 24), kept (not on the map's edge).
`e2e-town-32` gets a power line from its plant across the highway to the town (`(21, 23)` to `(21, 19)`, the recipe
below): the same town, 120 buildings, 600 residents. **P4-02** (water only through pipes: 6 tiles around a pipe or a
water building, a shrinking radius when short; the planner lays pipes under its streets and joins every network to
the main one) regrew every city by the same recipes: `demo-64` 23 795 residents and 2 103 buildings (222 KB),
`stress-64` ~36 000, `stress-128` ~50 600; `e2e-fire` still burns house 153 at (25, 24). `e2e-town-32` gets pipes in
its recipe, from the pump along its middle street and down the cross street (116 buildings, 624 residents). **P4-03**
(wear: plants and water buildings age by funding and load, their output falls and their upkeep grows; a plant at the end
of its life explodes) regrew every city by the same recipes: `demo-64` 23 343 residents and 2 082 buildings,
`stress-64` ~36 400, `stress-128` ~51 500 (2 981 buildings, 43 service buildings); no plant of any fixture is near its
end. `e2e-fire` still burns house 153 at (25, 24); `e2e-town-32` is the same town (116 buildings, 624 residents).
**P4-04** (water pollution: plants and R/C/I foul the ground water, homes lose health, a pump over more than 512 stops;
the water treatment plant cleans) regrew every city by the same recipes: `demo-64` 22 505 residents and 2 074
buildings, `stress-64` ~34 750, `stress-128` ~56 900 (3 750 buildings); no pump of any fixture stands in water over
512. `e2e-fire` still burns house 153; `e2e-town-32` is the same town (116 buildings, 624 residents).
**P4-08** (the proto-4 player: fuel plants in a 2×2-block site far from the first district with free land around it,
joined by a power line; a pipe under every second street; every power grid and water network joined to the main one;
plants funded to need with 5 % spare plus a month's growth; a plant at 10 % replaced before it explodes; ruins
bulldozed; a treatment plant over dirty water; the demo's departments at 95 % in its last year) regrew every
autoplayer city by the same recipes: `demo-64` ~20 100 residents and 1 654 buildings with a treatment plant (211 KB),
`stress-64` ~32 600, `stress-128` ~65 600 (4 713 buildings). The old `e2e-fire` town burnt nothing on its first close: a
search of `starter` towns (seeds 2026–2070, 8–30 months, no fire station, a hotspot, exactly one damaging fire next
month and it a house) gave seed 2027 at 28 months, 2030 at 28, 2032 at 12 and 2033 at 11 — seed 2033 at 11 months,
house 41 at (12, 19), kept (the same seed, not on the map's edge). `e2e-town-32` is not an autoplayer city: the same
file and hash. `e2e-aging` is new (its recipe below). **P5-00** (the v5 format: the elevation layer, the map's terrain
preset and water level, each building's developer type, stage — was `level` — and facing; the rules are still
proto-4's, every new R/C/I building takes its zone's bridge type R2, Cs2 or IM) re-saved every city by the same recipes,
the command-built towns through `GameSession` in Node: the same cities (checked field by field against the v4 files:
nothing differs but the new fields), new hashes only because the new fields are hashed; `demo-64` 221 KB.
**P5-03** (twelve developer types chosen by demand, demand by the SC4 job and resident matrices, stages opened by the
population of each type with their target shares, occupancy by desirability, a building's `declined` wealth levels, the
tax rates of the twelve types in tenths of a percent, population by type in the history) regrew every city by the same
recipes, the command-built towns through `GameSession` in Node. The cities are smaller: the large stages wait for the
population of their type, so `demo-64` has ~7 600 residents (stages up to 6), `stress-64` ~7 100 and `stress-128`
~8 300 (the land of the 64×64 is zoned by year 7; P5-09 retunes the players). A new city starts with the demand of an
empty city. The old `e2e-fire` town burnt nothing on its first close: a search of `starter` towns (seeds 2026–2070,
8–30 months, no fire station, a hotspot, exactly one damaging fire next month and it a house not on the map's edge)
gave seed 2031 at 30 months, 2033 at 13, 2037 at 24 and 2038 at 14 — seed 2033 at 13 months, house 82 at (18, 26),
kept.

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
  { type: 'placeBuilding', kind: 'coal_plant', x: 21, y: 24 }, // across the highway: SC4 coal smoke reaches 16 tiles (P3-08)
  { ...road(21, 23, 21, 19), type: 'buildPowerLine' }, // P4-01: power goes by lines, not along roads
  { type: 'placeBuilding', kind: 'water_pump', x: 2, y: 11 },
  { ...road(2, 10, 12, 10), type: 'buildPipe' }, // P4-02: water goes only through pipes, from beside the pump
  { ...road(12, 4, 12, 16), type: 'buildPipe' },
]) console.assert(c.dispatch(cmd).ok, cmd);
c.step(400);
await c.save('e2e-town-32');
```

then move `saves/e2e-town-32.json` here. The same commands through `GameSession.dispatch` on a paused
session and `session.step(400)` in Node give the same city (P3-00 made the file that way; its `createdAt`
is `2026-11-17T12:00:00.000Z`). The e2e test checks the name, the map size, the date and that the town is
populated.

## Recreating `e2e-aging.json`

`e2e-town-32`'s commands with `setCityName` "Aging Falls", `session.step(400)`, then two dev commands on the session
(`devCommands: true`; in the browser `?debug=1` and `__city.debugSetWear`):

```js
// after the e2e-town-32 commands (city name 'Aging Falls') and c.step(400):
console.assert(c.debugSetWear(1, 999_900).ok); // the coal plant at (21, 24): its last hundredth
console.assert(c.debugSetWear(2, 900_000).ok); // the water pump at (2, 11): condition 10 %
await c.save('e2e-aging');
```

then move `saves/e2e-aging.json` here. P4-08 made the file through `GameSession` in Node with the same commands
(`createdAt` `2026-11-17T12:00:00.000Z`, as `e2e-town-32`).

## Recreating `e2e-networks.json`

`e2e-town-32`'s commands with `setCityName` "Pump Falls", `step(400)`, then (P4-09, through `GameSession` in Node):

```js
for (const cmd of [
  { type: 'takeLoan', amount: 50000 },
  road(21, 8, 25, 8),
  { type: 'placeBuilding', kind: 'coal_plant', x: 22, y: 4 },
  { type: 'placeBuilding', kind: 'coal_plant', x: 27, y: 4 },
  { type: 'placeBuilding', kind: 'coal_plant', x: 22, y: 9 },
  { type: 'placeBuilding', kind: 'coal_plant', x: 27, y: 9 },
  { type: 'placeBuilding', kind: 'water_pump', x: 26, y: 8 },
  { ...road(26, 8, 26, 10), type: 'buildPipe' },
]) console.assert(c.dispatch(cmd).ok, cmd);
c.step(110); // to Mar 1, 2001 (tick 510)
await c.save('e2e-networks');
```

Four coal plants, not a coal, an oil and a waste-to-energy plant: those three give at most 430 on their footprints at
SC4's numbers (DECISIONS P4-D21).

## Recreating `e2e-terrain.json`

A new city of seed 2026, size 32, preset `river` (`http://127.0.0.1:5280/?seed=2026&size=32&preset=river&speed=0&autosave=0`,
or `createNewGame({ seed: 2026, size: 32, preset: 'river' })` in a paused `GameSession` in Node; P5-01 made the file that
way, `createdAt` `2026-12-07T12:00:00.000Z`), then with `road` as above:

```js
for (const cmd of [
  { type: 'setCityName', name: 'River Bend' },
  road(8, 10, 19, 10), road(8, 17, 19, 17), road(8, 10, 8, 24), road(8, 24, 19, 24), // x = 8 bridges rows 19–23
  { type: 'zone', rect: { x: 2, y: 11, w: 6, h: 6 }, zone: 'R', density: 'medium' },
  { type: 'zone', rect: { x: 9, y: 11, w: 10, h: 6 }, zone: 'R', density: 'medium' },
  { type: 'zone', rect: { x: 9, y: 25, w: 10, h: 3 }, zone: 'C', density: 'low' },
  { type: 'placeBuilding', kind: 'wind_turbine', x: 10, y: 8 },
  { type: 'placeBuilding', kind: 'wind_turbine', x: 13, y: 8 },
  { type: 'placeBuilding', kind: 'wind_turbine', x: 16, y: 8 },
  { ...road(6, 17, 6, 24), type: 'buildPowerLine' }, // over the river (DECISIONS P5-D06)
  { type: 'placeBuilding', kind: 'water_pump', x: 9, y: 9 },
  { ...road(9, 9, 9, 10), type: 'buildPipe' },
  { ...road(8, 10, 8, 24), type: 'buildPipe' }, // under the street and the bridge
  { ...road(8, 24, 18, 24), type: 'buildPipe' },
  { type: 'placeBuilding', kind: 'beach', x: 1, y: 24 }, // facing the river to the north
]) console.assert(c.dispatch(cmd).ok, cmd);
c.step(400);
await c.save('e2e-terrain');
```

## When the format changes

There are no migrations (P3-D02): a new saved field comes with a new format version, and every fixture is
re-saved in it by rerunning its recipe.
