# Vibe City — notes for coding agents

A 3D isometric city builder in the browser: Babylon.js 9 + Svelte 5 + Vite 8 + TypeScript (strict), one
npm package, no backend. The mechanics and numbers follow **SimCity 4** (mechanics and numbers modeled on
it, content our own). Player and contributor docs: [`README.md`](README.md) and [`docs/`](docs/).

## Where to start

- **Plans and design documents live in `specs/`, which is local only** (in `.gitignore`, not in clones or
  worktrees). The SimCity 4 reference (numbers with sources) is in `specs/reference-sc-4/`. Stages:
  `specs/first-proto/`, `specs/proto-2/`, `specs/proto-3/`, `specs/proto-4/`, `specs/proto-5/`.
- **Proto-3 (SimCity 4 economy and services) is done:** P3-00…P3-18, accepted on the K01–K22 table in
  `specs/proto-3/tasks/P3-18-acceptance.md`, with two points open for the user (a human playtest, FPS on
  the target hardware class). Its `README.md`, `PLAN.md`, `ARCHITECTURE.md`, `GAME_DESIGN.md` and
  `DECISIONS.md` describe the rules the code follows now.
- **Proto-4 (utility networks) is done:** P4-00…P4-09, accepted on the K01–K21 table in
  `specs/proto-4/tasks/P4-09-acceptance.md`, with two points open for the user (a human playtest, FPS on the target
  hardware class; the rest was closed on 2026-12-03, DECISIONS P4-D23). Power goes
  through power lines, buildings and zones in separate grids — roads conduct nothing —, water only through
  underground pipes (the Underground view); plants and water buildings age and explode or stop; water pollution
  and the treatment plant; sparks, pipe bursts, sinkholes and utility strikes below 50 % funding. Its `README.md`,
  `PLAN.md`, `ARCHITECTURE.md`, `GAME_DESIGN.md` (§15: the balance report) and `DECISIONS.md` describe the rules the
  code follows now; the user's answers to its five questions are in DECISIONS P4-D02.
- **Proto-5 (wealth and land) is in progress** — planned on 2026-12-03 in `specs/proto-5/`: 12 developer types, lots
  and 8 stages, stage thresholds by own-type population, demand caps and SimNation at the map edge, land value, terrain
  and water with bridges, 12 tax rates (tasks P5-00…P5-10). The user's answers are in DECISIONS P5-D01 (start) and
  P5-D05 (plan questions, 2026-12-04: the set closest to SC4). **P5-00 is done** (2026-12-04): save format v5 — the
  `elevation` layer, `GameState.map` (terrain preset, water level), `Building.stage` (was `level`), `developer` (the
  bridge types R2 / Cs2 / IM until P5-03) and `facing`; the numbers in `src/core/config/balance-proto5.ts`; growth still
  follows proto-4's rules (P5-D17, P5-D18). The former population stage is split: proto-6 is people (EQ/HQ by age, crime
  and jails), traffic is now proto-7 and the mayor proto-8 (`specs/proto-3/ROADMAP.md`). **P5-01 is done** (2026-12-07): terrain and water —
  `src/core/world/terrain.ts` is the one source of heights, water and slope; presets Flat / Hills / Coast / River /
  Lakes in the New city dialog (`?preset=` in the URL); bridges, slope and water rules (`on_water`, `bridge_shape`,
  `bridge_too_long`, `too_steep`); the beach park; the renderer and picking on the terrain (`src/render/terrain/`);
  the autoplayer on every preset (`npm run sim -- --preset river`); the `e2e-terrain` fixture (DECISIONS P5-D19).
  **P5-02 is done** (2026-12-13): lots and stages — buildings take lots by the road (`src/core/sim/lots.ts`) and grow
  through stages 1–8 (I 1–3) up to what the density allows, moving onto larger lots instead of the 2×2 merge; farms on
  I low density; capacity, use and pollution by stage and lot in `src/core/sim/stages.ts` (SC4 capacities, AP-47); 13
  proto-4 balance targets on some seeds are handed to P5-09 (`DEFERRED_P5_09`, DECISIONS P5-D20).
  **P5-03 is done** (2026-12-22): developers and demand by type — `src/core/sim/developers.ts` (allowed types, stage
  thresholds by own-type population and target shares, displacement, wealth decline, occupancy = desirability / 80),
  growth draws a type by demand and may grow a building into a richer type, demand of the twelve types from the SC4
  matrices on ±1 000 (the R/C/I bars are their sums), twelve tax rates in tenths behind the three zone sliders (bridge
  until P5-06), population by type in the history and the CLI; 13 more balance targets by seed handed to P5-09
  (DECISIONS P5-D21). **P5-04 is done** (2026-12-22): demand caps — `src/core/sim/demand-caps.ts` (nine SC4 caps, demand
  at most `1000 · (1 − used / cap)`, relieved by parks × funding and clinics for homes, by connections to SimNation —
  highway ends and roads that run into the map edge (`outwardMask` in `src/core/rules/roads.ts`, drawn running on
  outside) — for offices, by approximate freight for industry); demand ordinances by type and Tourism Promotion; the
  `no-parks` strategy and the `e2e-capped` fixture (DECISIONS P5-D22). Start the next task (P5-05, P5-06) only when the
  user asks.
- Start a new stage or implement a stage task only when the user explicitly asks for it.
- Without `specs/`, the code, its tests and `docs/` are the source of truth.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Dev server at http://127.0.0.1:5280 (if it's taken, Vite picks the next free port) |
| `npm run build` / `npm run preview` | Static build to `dist/` and its preview at http://127.0.0.1:4280 |
| `npm run check` | `svelte-check` over `.ts` and `.svelte`; warnings are errors |
| `npm test` | Vitest: `src/**/*.test.ts`, `tools/**/*.test.ts` |
| `npm run test:e2e` | Playwright; starts its own dev server on 5299 (`E2E_PORT`) and a fresh static build on 4299 (`E2E_PREVIEW_PORT`) |
| `npm run verify` | `check` + `test` + `build`; must pass before a task is done |
| `npm run bench` | Simulation benchmark in Node with PASS/FAIL against the budget (`--fixtures`, `--pressure`, `--json`) |
| `npm run perf` | FPS and frame timings in a windowed Chromium (own dev server on 5297, `--build`, `--quality low`) |
| `npm run sim -- …` | Console run of a city by the autoplayer (`--strategy --seed --size --years --save …`, `tools/sim-cli.ts`) |
| `npm run shots` | Screenshots of the demo city into `test-results/shots/` (own dev server on 5298) |
| `npm run clean:local` | Preview cleanup of QA outputs; `--apply` removes |

- Before the first `test:e2e`, run `npx playwright install chromium`.
- The ports are deliberately not Vite's defaults: 5173/4173 belong to other projects on this machine.
- In a second checkout, run e2e with other `E2E_PORT` / `E2E_PREVIEW_PORT`.
- Don't edit `src/` during `test:e2e`: Vite reloads the open pages and the tests fail.

## Checking and debugging

- **Debug API.** `window.__city` exists in dev and in the build with `?debug=1`. It offers `getSnapshot`,
  `getTile`, `dispatch`, `step`, `tileToScreen`, `setCamera`, `hash`, `save` / `load`. In e2e use it only
  to aim the mouse, advance time and read state. Perform actions with the mouse and HUD buttons
  (`tests/e2e/helpers.ts`).
- **E2E waits for conditions, not time.** Headless Chromium renders with SwiftShader, so a frame can take
  ~2 s. Toasts (6 s) and the reason tooltip (1.5 s) run in real time.
- **Old saves are not kept** while the game is in active development. Don't write migrations from old
  formats. Re-create the fixtures in `fixtures/saves/` from their recipes for the current format.
- **Dev saves** are `./saves/*.json` (outside git); delete your own after a manual check.
- **Fixtures.** Load them with `?load=fixture:<name>`. Their recipes and hashes are in
  `fixtures/saves/README.md`. A balance change changes the cities, so re-create the fixtures and hashes;
  `tools/fixtures.test.ts` will tell you which.
- FPS is measured only in a windowed browser (`npm run perf`), never in e2e.
- To check the game by eye, use the MCP `playwright` or `chrome-devtools` server. The console must be
  clean.

## QA outputs

`test:e2e`, `perf`, `shots`, `bench` and `verify` share one lease per checkout. If it is taken, stop.
Don't bypass it with direct debug runs, and don't kill another process.

When your task is done:
- clean your own outputs with `npm run clean:local -- --path test-results/<dir>` (then `--apply`);
- stop your own previews;
- report in chat what you left behind and why.

Keep diagnostics you need in `test-results/retained/<name>/` with a `.qa-keep.json`. New QA commands that
write outputs must join the lease. Details are in [docs/qa-maintenance.md](docs/qa-maintenance.md).

## Git

- **Don't create a branch for your task** unless the user asks. Commit to the current branch.
- **Don't create a git worktree** unless the user asks.

## Code rules

- `src/core/**` is plain TypeScript: **no DOM, Babylon.js or Svelte**, no `Math.random` / `Date.now` /
  `performance.now`. This keeps it deterministic, and `src/core/architecture.test.ts` checks it.
- Relative imports carry the `.ts` extension (`import { x } from './x.ts'`), so `node tools/*.ts` runs
  without a build.
- Use only erasable TS syntax (`erasableSyntaxOnly`): no `enum`, `namespace` or parameter properties.
- A new dependency needs its reason recorded in the current stage's `DECISIONS.md`.
- Every SimCity 4 number in config carries its source; every tuned number carries a note explaining it.
- Code, identifiers, comments, UI and `docs/` are in English. `specs/` is in Russian.
- Unit tests sit next to the code: `foo.ts` → `foo.test.ts`.

## Library docs

The library versions are recent, so don't rely on memory for their APIs:
- Babylon.js, Vite, Vitest and Playwright: use the MCP `context7` server.
- Svelte 5: use the MCP `svelte` server (`get-documentation`), and run every component through
  `svelte-autofixer`.
