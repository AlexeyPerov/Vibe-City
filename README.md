# Vibe City

[![](https://img.shields.io/badge/License-MIT-red.svg 'MIT License')](LICENSE)
[![](https://img.shields.io/badge/Node.js-24+-339933?style=flat&logo=nodedotjs&logoColor=white 'Node.js')](https://nodejs.org/en/download/)
[![](https://img.shields.io/badge/Babylon.js-9-BB464B?style=flat&logo=babylondotjs&logoColor=white 'Babylon.js')](https://www.babylonjs.com/)
[![](https://img.shields.io/badge/Svelte-5-FF3E00?style=flat&logo=svelte&logoColor=white 'Svelte')](https://svelte.dev/)
[![](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat&logo=typescript&logoColor=white 'TypeScript')](https://www.typescriptlang.org/)
[![](https://img.shields.io/github/last-commit/AlexeyPerov/Vibe-City 'Last Commit')](https://github.com/AlexeyPerov/Vibe-City/commits/master)

A 3D isometric city builder that runs in the browser. Lay roads, zone homes, shops and industry, power
and water the town, fund its services, and watch the city grow (or stall) on its own. The mechanics and
numbers are modeled on SimCity 4; the content is our own. Every building, tree and street lamp is
generated procedurally from a seed. There is no backend: the game is one static page.

![Downtown of the demo city: offices and towers by the highway, residential blocks of every stage, industry in the corner](docs/images/screenshot-downtown.jpg)

## Key features

### A city that grows on its own

Zones develop through three stages, and the densest merge into 2×2 landmarks. That happens when a lot
has a road to the highway, power, water, demand and enough desirability. Desirability depends on air
pollution, crime, education, health, parks and street waste. Click a demand bar to see why residents,
shops or industry want to come, or why they don't.

### A budget that asks for decisions

You set three tax rates, and demand remembers your highest rate for 90 days. You fund each department
from 0 to 120 %. You can take loans with a payment schedule, and watch a 12-month forecast and 120 months
of history. Every building has a visible price and upkeep.

### Services, fires and waste

- Police and fire stations project a strength field that fades with distance.
- Schools and clinics have a limited number of places within their radius.
- Local fires break out in flammable districts.
- Waste flows to recycling, waste-to-energy plants and landfills, or piles up in the street.

### Find out why it's stuck

Twelve maps show what each building really gets. The inspector answers *"Why isn't it growing?"* with
a checklist. City issues ranks the causes holding the city back, and each one comes with a button that
picks the tool for the fix. The maps work without telling red from green.

![The demo city with a service map and the City issues panel](docs/images/screenshot-city-issues.jpg)

### Under the hood

- A deterministic simulation: the same seed and the same commands always give the same city.
- Saves to files in dev and to IndexedDB in the static build, plus autosave and quick save.
- Undo for build actions.
- A console autoplayer for balance runs.

## Quick start

You need Node.js 24+ and a desktop browser with WebGL2 (tested in Chrome).

```bash
npm install
npm run dev
```

Open http://127.0.0.1:5280. A new city starts with a **First steps** checklist. To jump straight into a
grown city of about 10,000 people, open http://127.0.0.1:5280/?load=fixture:demo-64.

To build the static version:

```bash
npm run build
npm run preview
```

`dist/` is plain static files that you can serve from any web host.

## Controls

| Input | Action |
|---|---|
| Left mouse | Use the tool (click or drag) |
| Right / middle drag, `WASD` | Pan the camera |
| Mouse wheel | Zoom |
| `Space` | Pause / resume |
| `R` / `1` `2` `3` | Road / residential, commercial, industrial zone |
| `P` / `U` | Power plant / water pump |
| `K` / `E` / `B` | Parks / services / waste |
| `Q` / `X` | Inspect / bulldoze |
| `O` | Cycle map overlays |
| `Ctrl+Z` / `Ctrl+S` | Undo / quick save |
| `?` | All controls |

## Roadmap

| | Milestone | What it brings |
|---|---|---|
| ✅ | Core loop | Roads, zones, power and water, demand, taxes, budget, saves |
| ✅ | Growing city | Zone density, parks, public services, waste, loans, diagnostics |
| 🚧 | SimCity 4 economy and services | Prices and upkeep, funding, loans, taxes, ordinances, safety and education fields, air pollution, more buildings |
| ⏳ | Utility networks | Power lines and pipes, aging plants, water pollution |
| ⏳ | Population | Wealth levels, more building stages, land value, education and health by age |
| ⏳ | Traffic | Road types, commutes, congestion, public transport, cars on screen |
| ⏳ | Mayor | Mayor rating, rewards, landmarks, business deals |

## Documentation

For players:

- [Gameplay](docs/gameplay.md) — growth, demand, power and water, budget, prices.
- [City services](docs/services.md) — parks, police, fire, schools, health, waste.
- [Diagnostics](docs/diagnostics.md) — maps, inspector, City issues, notifications.
- [Controls](docs/controls.md) — every key, dragging, undo, graphics.
- [Saves and URL parameters](docs/saves.md).

For contributors:

- [Development](docs/development.md) — commands, tests, console simulation, fixtures.
- [Architecture](docs/architecture.md) — layers, simulation, rendering, saves.
- [QA maintenance](docs/qa-maintenance.md) — shared QA lease and cleanup of test outputs.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening an issue or pull request.

## Credits

- [IsoCity](https://github.com/amilich/isometric-city) by amilich (MIT) was a reference for scope,
  gameplay and accessibility. Only ideas were taken from it, no code or assets.
- The mechanics and numbers follow SimCity 4. This project is not affiliated with or endorsed by
  Electronic Arts or Maxis. SimCity is a trademark of Electronic Arts Inc.

**License:** MIT — see [LICENSE](LICENSE).
