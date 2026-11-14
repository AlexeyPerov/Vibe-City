# City Builder

A browser city builder in the spirit of SimCity 3000: lay roads, zone residential, commercial and
industrial land, power and water the town, set taxes — and watch the city grow (or stall) on its own.
Real 3D with a fixed isometric orthographic camera; every building, tree and street lamp is generated
procedurally from a seed. No backend: one static page.

This is the **first playable prototype**: a short but real game. In one sitting you grow a town of
several thousand people and see the chain of cause and effect — roads → access → buildings →
population → demand → taxes → budget.

![Downtown of the demo city: offices and towers by the highway, residential blocks of every stage, industry in the corner](docs-assets/screenshot-downtown.jpg)

Built with [Babylon.js](https://www.babylonjs.com/) 9, [Svelte](https://svelte.dev/) 5,
[Vite](https://vite.dev/) 8 and TypeScript (strict).

## Requirements

- **Node.js 24 or newer** and npm (`package.json` → `engines`).
- A desktop browser with **WebGL2**: current Chrome, Edge or Firefox. The prototype is tested in
  Chrome / Chromium only; other browsers with WebGL2 should work but have not been checked. Mouse and
  keyboard; phones and tablets are not supported.

## Quick start

```bash
npm install
npm run dev          # http://127.0.0.1:5280
```

The first visit starts a new 64×64 city; after that the page continues your autosave. **New** in the
top bar starts another city (name, seed, map size 32 / 64 / 128, and whether **local fires** can break
out — on by default; the city keeps the choice in its saves).

Static build, the way players get it (saves go to the browser's IndexedDB):

```bash
npm run build        # → dist/
npm run preview      # http://127.0.0.1:4280
```

`dist/` is plain static files and can be served from any web server.

The ports are deliberately not Vite's defaults (5173/4173). If 5280 is taken, Vite picks the next free
port and prints it.

## How to play

1. Drag a **road** (`R`) off the highway that crosses the map: the highway is the city's link to the
   outside world. Only roads connected to it count.
2. Drag **zones** next to the roads: residential (`1`), commercial (`2`), industrial (`3`). A lot
   develops only within **3 tiles** of a connected road. While a zone tool is active, pick the
   **density** above the toolbar (or step it with `-` and `=`): low lets buildings reach stage 1,
   medium stage 2, high stage 3 and 2×2 merges; denser zoning costs more per tile. The **density brush**
   (`5`) repaints the density of zoned lots, built or not: buildings stay as they are, one
   above the new limit simply stops growing (the tooltip says how many). A 2×2 building changes only as
   a whole — click it, or include all four tiles; tiles of one only partly covered stay red and the
   building is outlined.
3. Start the clock (`Space`, or 1x / 2x / 3x in the top bar). Builders arrive when there is demand
   (bars in the bottom-left corner): homes want jobs, jobs want workers, shops want customers.
4. Build a **power plant** (`P`) and a **water pump** (`U`) by a connected road. Power and water
   travel along the road network. Without power a building cannot reach stage 2, without water it
   cannot reach stage 3; a town with no power at all stays at about a thousand people.
5. Buildings grow through 3 stages (houses → apartments → towers, workshops → factories). Four
   stage-3 neighbours with strong demand and high desirability can merge into a 2×2 landmark.
   Pollution (industry, power plants), highway noise and abandoned buildings lower desirability;
   trees, shops nearby (for homes) and customers nearby (for shops) raise it.
6. **Budget** sets the residential, commercial and industrial tax rates (0–20 %, 7 % to start).
   Income follows the rate at once, demand reacts over a few months; above ~12 % growth slows
   sharply. Roads, plants, pumps and public buildings cost upkeep every month. Running out of money
   does not end the game, but you cannot build until the balance is positive again. The window's tabs:
   - **Overview** — taxes and the month statement: the operating result (taxes minus upkeep and
     interest) apart from loan money, building costs and loan repayments; this month shows what is
     booked so far and, in italics, what the end of the month would book.
   - **Funding** — police, fire, education, health, parks and waste, 0–100 % in steps of 5. While you
     drag a slider it shows the upkeep and capacity the department will have; at 0 % its buildings stop
     but still cost a fifth of their upkeep. Funding is free to change, also in debt.
   - **Loan** — one loan of $10,000 over 60 months at 0.5 % a month: the first payment, the total cost
     and the whole schedule are shown before you press *Take loan*. A second loan waits until the
     first is repaid.
   - **Forecast** — a conditional 12-month forecast (no growth, current taxes and funding, the exact
     loan payments) and the month funds would go below zero.
   - **History** — charts and a table of up to 120 closed months.
7. **Services** (top bar) shows each city service — need, people served, capacity, load and why the
   rest is not served (out of reach, over capacity, buildings that do not work, no road) — plus waste
   (made a month, recycling, incineration and landfill intake, landfill room, waste on the street) and
   the lift that parks give nearby homes and shops.
8. **Public buildings** come in three toolbar groups, each with a palette above the toolbar while it
   is in use: **Parks** (`K`: small park, plaza) lift nearby homes and shops; **Services** (`E`: police
   station, fire station, school, hospital) serve the residents within their radius up to their
   capacity; **Waste** (`B`: landfill, recycling center, incinerator) takes the city's waste. Press the
   key again for the next kind. At the cursor the tooltip shows the price, the upkeep at the current
   funding, what the building can do and how far it reaches (a dashed frame), and warns — without
   blocking — if it would stand idle: no road to the highway, no spare power or water, its department
   funded at 0 %. Service buildings take 45–60 days to build. **Landfills** are dragged as rectangles
   by a road; each tile holds a limited amount and takes some waste every month. A landfill that still
   holds waste cannot be bulldozed, dezoned, rezoned, paved or built over — no tool gets around it;
   once its waste has decomposed (a full tile takes about eight game years after it stops taking
   waste) the zone can be removed.
9. Things go wrong? **Overlays** (bottom left, `O` cycles them) show road access, power, water,
   pollution, desirability and zone density, and — in the second row — the city maps: **parks** (the
   lift they give each lot), **police**, **fire**, **schools** and **hospitals**, and **waste**. A
   service map has two views, switched in its legend: *Coverage* shows what each building really gets —
   served in full, in reach but with no places left, out of reach, only stopped buildings in reach, no
   road — never just the radius; *Result* shows the value the service moves (crime, fire risk,
   education, health, 0–100). The waste map shows street waste above the harmless 4 units a building
   and how full each landfill tile is. Every legend names its unit.
   **Inspect** (`Q`) a tile: the info panel answers *"Why isn't it growing?"* — no road, no demand, no
   power, low desirability, too young, the density limit and so on — and shows the lot's density and the
   stage it allows. For a home or a workplace it lists each service (served, no places left, out of
   reach…), crime, fire risk, education and health (now → where they are heading) and its street waste;
   *Why this value?* breaks desirability down into every term, with service penalties marked by the
   share they count at (small towns and cities in the v1 transition pay less). A public building shows
   whether it works and why not, its funding, capacity and how much of the need in its reach it serves,
   and its upkeep; a park, how much it adds to the lots around it; a landfill tile, how much it holds,
   what it takes and decomposes a month, and when its zone can be removed.
   A pin over a public building says it does not work (no road, power, water or funding) or is
   overloaded; a landfill fills up visibly, uncollected waste piles up by the houses.
10. **City issues** (the warning icon in the top bar, with a count) lists the causes holding the city
   back — a service with no places left or out of reach, buildings stopped for lack of road, power,
   water or funding, waste with nowhere to go, full landfills, density limits, a coming deficit — the
   most residents and jobs affected first. *Show* flies the camera to the worst place and inspects it;
   the action button picks the right tool (with the matching map) or opens the budget on Funding.
11. **Bulldoze** (`X`) removes roads, trees and buildings (the zone stays; the highway cannot be
   demolished). **Dezone** (`4`) clears zoning from empty lots and empty landfill.

Notifications (top right, and the bell for the log) point at problems as they appear; click one to
fly the camera there. Changes of the city — a service running out of places, buildings stopping, waste
piling up, landfills filling, high crime or fire risk, a deficit ahead, a fire, funds back above zero,
the loan repaid, the end of the transition — are announced once per cause (not once per house), not
repeated while they last unless they double, and their end is summed up in one "Back to normal". **Graphics** (sliders icon) switches between High (sun shadows) and Low quality
and toggles a tilt-shift "miniature" look.

## Controls

| Input | Action |
|---|---|
| Left mouse | Use the tool (click, or drag) |
| Right / middle mouse drag | Pan the camera |
| Right click while dragging | Cancel the drag |
| Mouse wheel | Zoom to the cursor |
| `W` `A` `S` `D` / arrow keys | Pan the camera |
| `Space` | Pause / resume (at the last speed) |
| `[` / `]` | Slower / faster |
| `Esc` | Cancel the drag, then back to Inspect |
| `Q` | Inspect |
| `R` | Road |
| `1` / `2` / `3` | Residential / commercial / industrial zone |
| `4` | Dezone |
| `5` | Density brush |
| `-` / `=` | Lower / higher zone density (while a zone tool or the density brush is active) |
| `X` | Bulldoze |
| `P` | Power plant |
| `U` | Water pump |
| `K` | Parks: small park, plaza (again: the next one) |
| `E` | Services: police station, fire station, school, hospital (again: the next one) |
| `B` | Waste: landfill, recycling center, incinerator (again: the next one) |
| `G` | Grid on/off (always on while building) |
| `O` | Cycle map overlays (12 maps; the legend switches a service map between coverage and result) |
| `F3` | Performance overlay |

Dragging: a **road** follows an L-shaped path from where you pressed to the cursor, along the longer
axis first (`Shift` swaps the bend); **zones, the density brush, landfills, dezoning and bulldozing**
take a rectangle; **plants, pumps, parks and public buildings** follow the cursor and a click places
them. While you drag, the tooltip shows the cost and the tile count; red tiles are where the action is
impossible, and the tooltip says why. Hovering, previewing and cancelling never cost anything; without
enough money you can still pick any tool, but the paid action is refused with the reason.

## Saves

- **`npm run dev`**: saves are JSON files in `./saves/` of the project (written by a Vite middleware;
  the folder is not in git).
- **Static build** (`npm run build`, `npm run preview`, any web host): saves live in the browser's
  IndexedDB.
- **Save / Load** in the top bar: save under a name, load, delete, **Export** a city to a
  `.citysave.json` file and **Import** one back — files move between the dev server and the static
  build.
- **Autosave**: once every 12 game months and when you leave or hide the tab (at most every 30 s, only
  if you played since). Opening the game without URL parameters continues the autosave.
- The format is versioned (`city-builder-save` v2) with a migration chain. Saves of the first prototype
  (v1) still load: lots keep their buildings at `high` density, money, date and history are kept, and the
  city gets a 24-month adaptation to the new services and waste rules (no local fires meanwhile); the
  top bar counts down its months (hover the clock badge for details). Growth follows the new rules
  and may differ from the old city's pace. A built-up 64×64 city is about 150–210 KB.

## URL parameters

| Parameter | Effect |
|---|---|
| `?seed=42`, `?size=32\|64\|128` | Start a new city with this seed / map size (instead of the autosave) |
| `?load=<name>` | Load a save by name; `?load=fixture:<name>` loads a city from `fixtures/saves/` (e.g. `fixture:demo-64`) |
| `?speed=0..3` | Initial speed (0 = paused) |
| `?autosave=0` | Never write the autosave from this tab |
| `?quality=low\|high` | Graphics quality for this page only (`?shadows=0` = `low`) |
| `?debug=1` | Performance overlay and the `window.__city` debug API in the static build (always on in dev) |

Try `http://127.0.0.1:5280/?load=fixture:demo-64` for a grown city of ~10 000 people.

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Dev server at http://127.0.0.1:5280, saves in `./saves/` |
| `npm run build` / `npm run preview` | Static build to `dist/` and its preview at http://127.0.0.1:4280 |
| `npm run check` | `svelte-check` over `.ts` and `.svelte` (warnings fail it) |
| `npm test` | Vitest: unit tests, determinism, balance scenarios (`src/**/*.test.ts`, `tools/**/*.test.ts`) |
| `npm run test:e2e` | Playwright (Chromium): the dev server on port 5299 and a fresh static build on 4299 |
| `npm run verify` | `check` + `test` + `build` — must be green before a commit |
| `npm run sim -- …` | Plays a city in the console with an autoplayer, no browser |
| `npm run bench` | Simulation benchmark in Node with PASS/FAIL against the performance budget: grown cities and the demo/stress fixtures, also under pressure (`--fixtures`, `--pressure`, `--json`) |
| `npm run perf` | Frame rate and frame timings in a real browser window: zoom levels, 3x speed with the HUD panels open, edits, funding/build/demolition series, save/load (`--build`, `--quality low`) |
| `npm run shots` | Screenshots of the demo city into `test-results/shots/` |

Notes:

- Before the first `npm run test:e2e`, install the browser: `npx playwright install chromium`.
  E2E starts its own servers; `E2E_PORT` and `E2E_PREVIEW_PORT` move them (needed when another copy of
  the repository runs e2e at the same time). Tests act like a player — the mouse on the canvas, the
  HUD buttons — and read the game state through `window.__city`.
- Headless Chromium draws WebGL in software (SwiftShader), so e2e never measures FPS. Frame rate is
  measured only in a browser window: `npm run perf` (add `--build` for the static build). `npm run
  bench` covers the simulation without a browser.
- `npm run sim -- --strategy reasonable --seed 1 --years 12` prints a city's progress year by year:
  growth, then the budget (operating result, cash flow, debt), service coverage, education, health,
  crime, fire risk and the waste flows; `--csv <file>` writes every month with the expense lines,
  funding and the waste mass report; `--size`, `--tax`, `--save <file>` and the strategies (`reasonable`,
  `demo`, `stress`, `low-density`, …) are in `tools/sim-cli.ts`. The fixture cities in `fixtures/saves/`
  are made this way (recipes and hashes in `fixtures/saves/README.md`).
- `npm run sim -- --targets` checks the balance targets of the plan seed by seed (seeds 1–5, 64×64,
  15 years, with paired scenarios: funding cuts, waste overload, overspending and its fixes, a water
  outage, a park, low density, the v1 transition) and writes `targets.md`, `targets.json` and monthly
  CSVs to `test-results/proto-2/` (`--seeds 1-5`, `--out <dir>`).
- `gallery.html` (`http://127.0.0.1:5280/gallery.html` under `npm run dev`) shows every procedural
  building and decor template; the *Civic* and *Waste* sections show parks, services, waste plants,
  landfill fill stages, street waste and burnt-out buildings.
- The simulation is deterministic: the same seed and the same commands give the same city (state
  hashes are checked by tests).

## Project structure

```
src/core/         simulation and world model — pure TypeScript, no DOM, Babylon or Svelte
src/procgen/      procedural buildings, decor and waste (mesh data, no Babylon)
src/render/       Babylon.js scene: camera, chunks of ground/roads/buildings/waste, decor, effects,
                  facility markers, overlays
src/game/         game session, loop, input, build tools, HUD bridge, saves, debug API
src/ui/           Svelte 5 HUD
src/persistence/  save format, migrations, file and IndexedDB stores
tools/            Vite saves plugin, console simulation, autoplayer, bench, perf, screenshots
tests/e2e/        Playwright specs
fixtures/saves/   demo, stress and e2e cities
```

Coding rules, commands and notes for contributors (and coding agents) are in
[`CLAUDE.md`](CLAUDE.md) (the same text as [`AGENTS.md`](AGENTS.md)). The design documents, the plan
and the work journal of the first prototype remain in the local, ignored `specs/first-proto/` archive.
The [proto-2 plan and agent handoff](specs/proto-2/README.md), including working art references,
are versioned in `specs/proto-2/`: density, parks, services, waste, the budget with a loan, saves v2,
the build tools, the management windows and the diagnostics (maps, inspector, city issues, alerts) are
in the game, the balance is tuned and the performance pass is done; the final e2e regression and
acceptance are still ahead.

## Known limitations

- Prototype scope: no individual citizens or cars, traffic, public transport, disasters (only small
  local fires), terrain or water on the map, weather, day and night, power lines or pipes, mobile
  devices, mods. Services reach by radius, not by travel time.
- Alerts about changes of the city remember what they announced only for the open session: after a
  load the city as it is becomes the baseline, and what was already wrong shows in City issues, not as
  a toast.
- Pacing and economy are tuned for a first playthrough: money piles up after the first few years, and
  at 3x a city passes 5 000 people within a few minutes of play.
- Performance was measured on an Apple M2 Max; the target machine (M1 / Iris Xe integrated graphics)
  has not been measured. 128×128 maps are supported; there is no level of detail for larger ones.

## Credits

- [IsoCity](https://github.com/amilich/isometric-city) by amilich (MIT) was the reference for scope,
  gameplay and accessibility — ideas only (for example, tax rates that catch up with a delay); no code
  or assets were taken from it.
- SimCity 3000 for the look and feel of a living miniature city.

## License

No license has been chosen yet (MIT or Apache-2.0 — the owner decides). Until a `LICENSE` file is
added, all rights are reserved.
