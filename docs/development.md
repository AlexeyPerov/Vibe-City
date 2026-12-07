# Development

## Requirements

- **Node.js 24 or newer** and npm.
- A desktop browser with **WebGL2**. The game is tested in Chrome / Chromium.
- For e2e tests, install the browser before the first `npm run test:e2e`:
  `npx playwright install chromium`.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Dev server at http://127.0.0.1:5280; saves go to `./saves/` |
| `npm run build` / `npm run preview` | Static build to `dist/` and its preview at http://127.0.0.1:4280 |
| `npm run check` | `svelte-check` over `.ts` and `.svelte` (warnings fail it) |
| `npm test` | Vitest: unit tests, determinism, balance scenarios |
| `npm run test:e2e` | Playwright (Chromium): a dev server on 5299 and a fresh static build on 4299 |
| `npm run verify` | `check` + `test` + `build`; must pass before every commit |
| `npm run sim -- …` | Plays a city in the console with an autoplayer, no browser |
| `npm run bench` | Simulation benchmark in Node, PASS/FAIL against the performance budget |
| `npm run perf` | Frame rate and frame timings in a real browser window |
| `npm run shots` | Screenshots into `test-results/shots/`: the demo city, its maps (Underground and water pollution among them), a power line, a showcase of every kind and state, the gallery's States and Networks sections |
| `npm run clean:local` | Preview cleanup of local test outputs (`--apply` to remove) |

The ports are deliberately not Vite's defaults (5173/4173). If 5280 is taken, Vite picks the next free
port.

## Testing

- Unit tests sit next to the code: `foo.ts` → `foo.test.ts`.
- **E2E tests act like a player.** They use the mouse on the canvas and the HUD buttons, and read game
  state through `window.__city`. The servers start on their own; `E2E_PORT` and `E2E_PREVIEW_PORT` move
  them, which you need when another copy of the repository runs e2e at the same time. Don't edit `src/`
  while e2e runs: Vite reloads the open pages and the tests fail.
- E2E tests wait for conditions, not for time. Headless Chromium draws WebGL in software (SwiftShader),
  so a frame can take seconds and e2e never measures FPS. Measure frame rate only in a real window
  with `npm run perf` (`--build` for the static build, `--quality low`).
- `test:e2e`, `perf`, `shots`, `bench` and `verify` share one QA lease per checkout. See
  [QA maintenance](qa-maintenance.md).

## Console simulation

`npm run sim -- --strategy reasonable --seed 1 --years 12` prints a city's progress year by year:
growth, the budget, loans, ordinances and strikes, service coverage, education, health, crime, fire risk
and waste flows.

- `--csv <file>` writes every month to a CSV file.
- `--size`, `--tax` and `--save <file>` are also available.
- `--preset <flat|hills|coast|river|lakes>` picks the terrain (flat by default). On terrain the run also prints the
  commands the rules refused and the tiles they skipped for water or slope.
- The strategies (`reasonable`, `demo`, `stress`, `no-fire`, `low-density`, …) are listed in `tools/sim-cli.ts`.
  The autoplayer acts only through game commands: it picks the kind of each service and power or water
  building that brings the most per dollar of upkeep, funds schools, clinics and power plants to what they
  are used for, takes loans when a purchase is short of money and enacts ordinances when crime, health or
  waste call for them (`tools/strategies/planner.ts`). For the networks it keeps a plant site far from the
  first district with free land around it and joins its fuel plants to the city with a power line, lays a pipe
  under every second street (a pipe waters 6 tiles on each side), joins every grid and network to the main one,
  replaces a plant at 10 % condition before it explodes, bulldozes ruins and builds a water treatment plant when
  the water under homes or pumps gets dirty.
- `--targets` checks the balance targets on seeds 1–5 (the reasonable city over 15 years and its paired
  scenarios: funding, strikes, loans, ordinances, fires, waste, rolling blackouts, pollution and parks, and the
  networks — their cost, outages, wear, a shrinking water radius, water pollution, sparks, pipe bursts and utility
  strikes) and writes `targets.md`, `targets.json` and monthly CSVs to `test-results/proto-4/`. The same targets
  run as `tools/balance-proto4.scenario.test.ts` in `npm test`. `--targets --long` adds the 60-year runs (plants
  age to the end of their life and are replaced; `long.md`, `long.json`), outside `npm test`.

## Fixtures

The cities in `fixtures/saves/` (demo, stress and e2e cities) are made with the console simulation.
Their recipes and state hashes are in [`fixtures/saves/README.md`](../fixtures/saves/README.md). A
balance change changes these cities: re-create the fixtures and their hashes, and `tools/fixtures.test.ts`
will tell you which ones are out of date.

## Building gallery

`http://127.0.0.1:5280/gallery.html` (under `npm run dev`) shows every procedural building and decor
template, including parks, services, waste plants, landfill fill stages, street waste and burnt-out
buildings. **States** (`?zone=states`) shows every status pin (the strike among them), buildings lit and
dark in a blackout, the smoke of the working plants and parks kept and run-down; the **Run-down** state
shows the parks below 60 % funding. **Networks** (`?zone=networks`) shows power line shapes (straight, corner, T,
an end by a zone, a jump over a road), pipes as the Underground view draws them (a broken one among them), the
look of age of plants and water buildings, ruins after an explosion or a sinkhole, and the water treatment plant.

The debug-only command `debugSpawnBuilding` (`__city.debugSpawn`) places any kind, civic buildings
included, on free tiles for free: `npm run shots` uses it for its showcases. `debugSetWear`
(`__city.debugSetWear(id, wear)`) sets how much of its life a plant or water building has used, in millionths
(1,000,000 is the end of a power plant's life, 1,100,000 of a water building's); a power plant set to its end
explodes at the next month close. Both are refused outside dev and `?debug=1`.

## Debug API

`window.__city` is available in dev and in the static build with `?debug=1`. It offers `getSnapshot`,
`getTile`, `dispatch`, `step`, `tileToScreen`, `setCamera`, `hash`, `save` and `load`. In e2e tests use it
only to aim the mouse, advance time and read state; perform actions with the mouse and HUD buttons.

## Coding agents

[`AGENTS.md`](../AGENTS.md) holds the rules for coding agents (Claude Code reads it through
`CLAUDE.md`). `.mcp.json` connects the Svelte, Context7, Playwright and Chrome DevTools MCP servers that
agents use for library docs and for checking the game in a browser.
