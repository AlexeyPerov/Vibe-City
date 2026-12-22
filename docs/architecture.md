# Architecture

One npm package, one static page, no backend: Babylon.js 9 for the 3D scene, Svelte 5 for the HUD,
Vite 8 for the build and TypeScript (strict) throughout.

## Layers

```
src/core/         simulation and world model: pure TypeScript, no DOM, Babylon or Svelte
  config/         balance numbers and the catalog of buildings
  world/          tiles, zones, density, buildings, map generation
  rules/          player commands: validation, apply, undo
  sim/            the daily tick and the month close: growth, economy, utilities, services, waste, fires
src/procgen/      procedural buildings, decor and waste as mesh data (no Babylon)
src/render/       Babylon.js scene: camera, chunked ground, roads and buildings, decor, effects, overlays
src/game/         game session, loop, input, build tools, HUD bridge, saves, debug API
src/ui/           Svelte 5 HUD
src/persistence/  save format, file and IndexedDB stores
src/gallery/      the building gallery page
tools/            Vite saves plugin, console simulation, autoplayer, bench, perf, screenshots
tests/e2e/        Playwright specs
fixtures/saves/   demo, stress and e2e cities
```

`game`, `render` and `ui` build on `core`, and the HUD never imports into `game`. `core` imports
nothing outside itself, and `procgen` imports only `core`. `src/core/architecture.test.ts` enforces those
rules, and also bans `Math.random`, the wall clock and browser APIs in `core` and `procgen`.

## Simulation

- **One way to change the world.** Every player action is a command (`src/core/rules/commands.ts`). The
  command is validated, then applied, with a record for undo. The renderer and the HUD never write state.
- **Ticks and months.** `stepTick` (`src/core/sim/tick.ts`) advances one game day and is the only thing
  that moves time. Growth and utilities run as the days pass. On the last day of a month, the month close
  runs its steps in a fixed order: growth, wear of plants and water buildings, power and water, services and
  strikes, waste, health, fires and network incidents, maps and desirability, demand and the budget, then
  notifications (`SYSTEMS` in `tick.ts`).
- **Networks.** Power and water are networks of tiles, not of roads. `src/core/sim/power-grid.ts` labels the
  power grids (lines, buildings and R/C/I zones conduct; two conductors at most 4 tiles apart join) and
  distributes each grid's supply, with a rolling blackout when it is short. `water-grid.ts` builds the water
  networks from pipes and water buildings and the distance field of their 6-tile reach; when a network is short,
  the farthest consumers go dry first. `water-pollution.ts` keeps the ground-water field (plants, R/C/I, the
  treatment plant), `wear.ts` ages plants and water buildings, `network-incidents.ts` draws sparks and pipe bursts
  at the month close, and `network-diagnosis.ts` explains — read only — why a tile has no power or water. A command
  recomputes power and water at once, keeping the geometry its edit did not change (`rules/after-edit.ts`).
- **Terrain.** Every tile has a height in metres (the `elevation` layer); a tile is water when it lies below the
  map's one water level (`state.map.waterLevel`). `src/core/world/terrain.ts` is the single source of heights,
  water and slope for the rules, the simulation, the renderer and the autoplayer; `world/mapgen-terrain.ts` makes
  the preset's heights from the seed. Heights never change after founding, so nothing about them is saved but the
  layer itself. A bridge is a road tile over water; the rules of roads, zones, placements and landfills refuse water
  and steep ground with `on_water`, `bridge_shape`, `bridge_too_long` and `too_steep`.
- **Lots and stages.** Growing buildings take a lot when they go up (`src/core/sim/lots.ts`): free tiles of their
  zone with a road along the front, the largest size the stage allows. They grow through stages 1–8 (industry 1–3)
  up to what the density allows, in place or onto a larger lot that absorbs lower neighbours. `src/core/sim/stages.ts`
  is the one place for what a stage holds, draws and emits, so no reader keeps a table of its own.
- **Developers and demand by type.** Every R/C/I building has one of twelve SimCity 4 developer types
  (`Building.developer`). `src/core/sim/developers.ts` holds the rules about them: which types a zone and density
  allow, the stage thresholds by the population of each type and the target shares of stages, who displaces whom,
  the poorer type that takes a building over, and occupancy from desirability. `computeStats` counts residents and
  jobs by type (capacity × occupancy); `computeDemand` gives each type's demand from the SC4 matrices of jobs and
  residents, on ±1 000, taxed at its own rate (`economy.taxRates`, tenths of a percent); the HUD's R/C/I bars are
  the sums of the types. Growth draws the type of a new building, and of a building that grows into a richer type,
  among the candidates by their demand. The census of buildings by type and stage that the shares read is counted
  from the building table each day, so nothing extra is saved.
- **Demand caps and SimNation.** `src/core/sim/demand-caps.ts` gives nine types a cap on their population and the
  most demand they reach near it (`1000 · (1 − used / cap)`), raised by working parks and clinics (homes), by
  connections to SimNation — highway ends and roads that run into the map edge on the highway's network
  (`outwardMask` in `src/core/rules/roads.ts`; offices) — and by approximate freight trips (industry). Everything there
  is derived from the buildings, roads, parks funding and the city's stats, never saved; `computeDemand` bounds each
  type's target by it. The demand ordinances act by type (`ordinanceDemandFactors`): multipliers below 1 always, above
  1 (Tourism Promotion) only on positive demand. The backdrop draws roads to the edge running on outside, like the
  highway, and is rebuilt when they change.
- **Determinism.** Randomness comes from seeded RNG streams kept in the state (`src/core/rng.ts`). The same
  seed and the same commands always give the same city. Tests check this with state hashes
  (`src/core/hash.ts`, `src/core/determinism.test.ts`).
- **State and caches.** Saved state is kept apart from derived data, such as coverage fields, air
  pollution and service allocation. Derived data is rebuilt deterministically and is never saved.
- **Balance.** Numbers live in `src/core/config/`. Each number modeled on SimCity 4 carries its source in a
  comment; each number tuned by hand carries a note explaining why.

## Rendering

The map is drawn in chunks: ground, roads, buildings and waste. A chunk is rebuilt only when its tiles
change. Buildings and decor are generated from the seed as mesh data in `procgen` and turned into Babylon
meshes in `render`. Overlays, previews, map colours and the status markers must stay readable under
protanopia, deuteranopia and tritanopia simulation (`src/render/color-vision.ts`).

Everything stands on the terrain through one height sampler (`src/render/terrain/height-sampler.ts`, built once per
map): a tile is drawn as four triangles around its centre, a corner is the average of the tiles around it, and shore
corners sit at the water level. Ground and road geometry is draped onto it (`terrain/drape.ts`), water is a plane in the
ground chunk over water tiles only, bridges carry their deck straight between the two banks (`terrain/bridges.ts`), and
buildings stand on a level plinth. Picking marches the view ray over the height field (`render/picking.ts`); the camera
keeps its target on the ground. A flat map takes the plain code paths.

States that change no tile are drawn without rebuilding the city: status pins and the blackout badges
are thin instances (`render/facility-markers.ts`, rules in `facility-status.ts`), and smoke, sparks, bursts
and explosions are batches of camera-facing discs (`render/vfx.ts`). Only the run-down look of parks is
geometry: when parks funding crosses 60 %, the building layer rebuilds the chunks that hold parks. Power lines
(pylons and sagging wires) are part of the chunk meshes; the pipes are their own layer, shown only on the
Underground view (`render/underground.ts`), and worn plants and ruins are drawn by their wear stage.

## UI

The HUD reads a UI snapshot that `src/game/ui-bridge.ts` builds from the session. User actions go back
as commands or session calls. Texts live in `src/ui/i18n/`.

## Saves

`src/persistence/format.ts` defines a strict, versioned JSON format. It rejects unknown and missing
fields. The dev server writes saves to `./saves/` through a Vite middleware
(`tools/vite-plugin-saves.ts`); the static build uses IndexedDB. See [Saves](saves.md).

## Performance

`npm run bench` checks simulation timings in Node, and `npm run perf` measures frame rate in a real
browser window. The month close on a 128×128 map stays well inside its budget. See
[Development](development.md).
