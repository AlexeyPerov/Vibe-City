# Save fixtures

Cities in the save format (`src/persistence/format.ts`, format `city-builder-save`) that tests, demos and
benchmarks load with `?load=fixture:<name>` or `__city.load('fixture:<name>')`.

- `npm run dev` serves them from this folder: `GET /__saves/fixtures/<name>` (`tools/vite-plugin-saves.ts`).
- `npm run build` copies them to `dist/fixtures/<name>.json`, so the static build loads them too.
- File names are slot names: `[a-z0-9_-]{1,64}.json`.
- `legacy/` holds the immutable golden v1 saves (`legacy/README.md`): never re-saved, not served to the game.

**Two kinds of files.** The autoplayer cities (`demo-64`, `stress-64`, `stress-128`, `e2e-start`, `e2e-fire`) are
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
| `demo-64.json` | "Demo City": 64×64, seed 4, eleven years of the `demo` autoplayer (P2-12) — **all five proto-2 systems**: `high` downtown and `medium` suburbs (homes from the third ring), three plazas, three police stations, two fire stations, two schools and two hospitals, a loan being repaid (5 518 left) and 120 months of budget history, 12 landfill tiles holding ~8 600 units, a recycling center and an incinerator (Jan 1, 2011; ~7 800 residents, 542 buildings of every stage, 4 merged 2×2 R, one C and one I) | visual review, screenshots (T18), e2e |
| `stress-64.json` | "Stress Town": 64×64, seed 4, twelve years of the `stress` autoplayer: every block zoned `high`, 2 616 buildings (mostly stage 1–2, 4 merged 2×2), ~23 800 residents, 19 service buildings, four plazas, a recycling center and an incinerator, 36 landfill tiles (~62 500 units), two buildings lost to fire (~203 KB) — PLAN §7's "built-up 64×64" | performance (T19, P2-13) |
| `stress-128.json` | "Stress City": 128×128, seed 3, twelve years of the `stress` autoplayer: every block zoned `high`, ~9 000 buildings (37 merged 2×2), ~92 200 residents, 85 service buildings, 16 plazas, a recycling center and an incinerator, 222 landfill tiles (~187 000 units) (~0.69 MB) | performance (T19, P2-13) |
| `e2e-start.json` | "Starter Town": 32×32, seed 2026, eight months of the `starter` autoplayer: street grid by the highway, R/C/I blocks zoned `high`, a power plant, a water pump and one landfill row, ~80 stage-1 buildings and 14 construction sites (320 residents), no loan | e2e (T17, the loan flow of `management.spec.ts`) |
| `e2e-fire.json` | "Fire Town": 32×32, seed 2030, 32 months of the `starter` autoplayer (P2-14, re-picked by DECISIONS P2-D56): local fires on (the New City default) and past the start of the population ramp that fires follow (1 879 residents; none below 1 000), no fire station; on a month boundary (Sep 1, 2002; 284 buildings). **The month after it loads a local fire burns out house 69 at (12, 30)** — `tools/fixtures.test.ts` pins it | e2e (P2-14, the local fire of `systems.spec.ts`) |
| `e2e-town-32.json` | "Fixture Falls" (**v1 file**): 32×32, seed 2026, a street grid west of the highway, R/C/I zones, a power plant and a water pump, 400 days of growth (Feb 11, 2001; 120 buildings, ~580 residents) | `tests/e2e/saves.spec.ts` |

## Recreating the autoplayer cities

The simulation is deterministic: the same seed, strategy and balance give the same city (only `savedAt` and
`meta.createdAt` differ). The console run (`tools/sim-cli.ts`, T16) plays it without a browser and writes
the save; the last line prints the state hash to compare with:

```bash
npm run sim -- --strategy demo --seed 4 --years 11 --name "Demo City" --save fixtures/saves/demo-64.json
npm run sim -- --strategy stress --seed 4 --size 64 --years 12 --name "Stress Town" --quiet --save fixtures/saves/stress-64.json
npm run sim -- --strategy stress --seed 3 --size 128 --years 12 --name "Stress City" --quiet --save fixtures/saves/stress-128.json
npm run sim -- --strategy starter --seed 2026 --size 32 --years 0 --months 8 --name "Starter Town" --save fixtures/saves/e2e-start.json
npm run sim -- --strategy starter --seed 2030 --size 32 --years 0 --months 32 --name "Fire Town" --save fixtures/saves/e2e-fire.json
```

State hashes of the v2 files (regrown when local fires began to follow the population ramp, DECISIONS P2-D56; the console
run prints them on its last line): `demo-64` `4cc281c2921788b0`, `stress-64` `6d0fd1d6dc5bb2aa`, `stress-128` `271feb8745309e45`,
`e2e-start` `0e558ded9994f557`, `e2e-fire` `ca7c18bc1ea40a0a`; `e2e-town-32` after the migration `3884ef2266a1d866`. Before them
(P2-D41): `756cf6560db9b938`, `f1448dcf3948a57b`, `30f40a69fe08fcc7`, `f2d3715c261173a0`, `f2400f1aa95c4afa`; P2-12, P2-14:
`6b8e6eae6bd55f7c`, `5b2b62f692d372ee`, `87093f5fa19587d7`, `ff51fec51443cfe9`, `635fa277ab82d75b`.

v1-projection hashes (P2-D56): `demo-64` `704213e70eeeb5be`, `stress-64` `c40b93687e29a78d`, `stress-128` `a7166fb0f6de9875`,
`e2e-start` `b812dcbc4860673f` (unchanged: a town below 1 000 residents draws no fire, only the incident stream of the full
state differs), `e2e-fire` `8ed40f9ce17d63fd`, `e2e-town-32` `75d24eb8f8d3727e`. Earlier: P2-D41 `e327ffe8db0ad116`,
`09cc8928737aeed0`, `caa9b1e801ea9c2e`, `b812dcbc4860673f`, `b95534b239995bb2`; P2-12/P2-14
`93afff0535da7150`, `09cc8928737aeed0`, `905c43560fe2d8f3`, `42bd345d948e2d71`, `7faf67b06e4e7d61`; P2-06/P2-07 `8a463370c423f0ed`, `88e5ea580e96f123`,
`70cf4dfad2ea33cb`, `92add168c08a0936`; P2-01 `241b9e849421f8d1`, `4e003adfa4974977`, `1aa371f84b4ac56a`, `36137ca456420415`;
T20 `7c3ff984b4fbfa60`, `bb16a3720d62d80e`, `ceaa10b2c5971997`, `1dbd808c184458d6`.

History of the recipes. Under P2-01 the buildings of `demo-64` and `e2e-start` were the T20 ones; only the money
spent on zoning differed (`high` costs 20 per tile instead of 5), and `stress` built its first power plant at
once. P2-06 wired services, waste and local fires into the month (the planner zoned landfill and built
services), P2-07 re-saved the cities as v2. **P2-12** tuned the balance (service prices and upkeep, the floor of
landfill decomposition — GAME_DESIGN §9, DECISIONS P2-D29/P2-D30) and gave the planner the proto-2 player
(P2-D31: medium blocks until there is water, then high and raising built-up blocks; services by coverage from
1 000 residents; plazas; the loan and funding when money runs short). `demo-64` is now grown by the `demo`
strategy (the reasonable player plus waste plants, more plazas and medium suburbs) so that the demo shows all
five systems; `stress` adds waste plants and never lets services hold zoning back; `e2e-start` grows nearly the
same town (320 residents; the planner now saves up for a short network before zoning more). **After the P2-15
playtest** the floor of landfill decomposition applies only to tiles that take no waste that month (DECISIONS P2-D41):
working landfills hold more, so every autoplayer city was regrown with the same recipes — `e2e-start` and `e2e-fire` have
the same buildings, residents and money (only their landfill mass and its pollution differ) and `e2e-fire` still burns
house 45; `demo-64` zones 18 landfill tiles instead of 12. **When local fires began to follow the population ramp**
of the service penalties (DECISIONS P2-D56: no fire below 1 000 residents) every autoplayer city was regrown again:
cities that lose fewer buildings early grow differently, and the old `e2e-fire` (576 residents) no longer burns — its
recipe was picked again by searching `starter` towns on 32×32 for a damaging fire on the first month close after the
load (seed 2026 first burns a factory at 31 months, seed 2032 a factory at 22, seed 2030 house 69 at 32: kept, the e2e
still finds a burnt house). A balance change (`src/core/config/balance*.ts`) grows
different cities: rerun the commands, check the numbers in the table above and update both hashes
(`tools/fixtures.test.ts`, which also checks what the demo and stress cities contain and that `e2e-fire` still burns
house 69 in its first month — if a regrown town burns another building, pick the recipe again: P2-14 chose 11 months of
seed 2026 and P2-D56 32 months of seed 2030 because the next month's fire there is a `damaged` house past the start of the
population ramp; then update the e2e test that looks for it).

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

## Checking the v1 transition by hand

`legacy/` is not served to the game. To play an old city under `npm run dev`, either **Import** the file in
the Save / Load window, or copy it into the dev saves folder under another name and press **Load** there
(P2-15 did this: `cp fixtures/saves/legacy/golden-v1.json saves/old-v1-city.json`). The game migrates the copy
and writes v2 when you save over it; the original in `legacy/` stays untouched. Delete the copy and your other
dev saves afterwards. `?load=fixture:e2e-town-32` opens the small v1 town without copying anything.

## When the format changes

A new save version comes with a migration step (`src/persistence/migrations.ts`): fixtures keep loading
through it. Re-save the autoplayer cities in the new version by rerunning their recipes (P2-07 did so for
v2); keep `e2e-town-32.json` and `legacy/` as they are.
