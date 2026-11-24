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
  runs its steps in a fixed order: growth, utilities, services and strikes, waste, health, fires, maps and
  desirability, demand and the budget, then notifications (`SYSTEMS` in `tick.ts`).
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

States that change no tile are drawn without rebuilding the city: status pins and the blackout badges
are thin instances (`render/facility-markers.ts`, rules in `facility-status.ts`), and smoke is a batch of
camera-facing discs (`render/vfx.ts`). Only the run-down look of parks is geometry: when parks funding
crosses 60 %, the building layer rebuilds the chunks that hold parks.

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
