# Vibe City

[![](https://img.shields.io/badge/License-MIT-red.svg 'MIT License')](LICENSE)
[![](https://img.shields.io/badge/Node.js-24+-339933?style=flat&logo=nodedotjs&logoColor=white 'Node.js')](https://nodejs.org/en/download/)
[![](https://img.shields.io/badge/Babylon.js-9-BB464B?style=flat&logo=babylondotjs&logoColor=white 'Babylon.js')](https://www.babylonjs.com/)
[![](https://img.shields.io/badge/Svelte-5-FF3E00?style=flat&logo=svelte&logoColor=white 'Svelte')](https://svelte.dev/)
[![](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat&logo=typescript&logoColor=white 'TypeScript')](https://www.typescriptlang.org/)
[![](https://img.shields.io/github/last-commit/AlexeyPerov/Vibe-City 'Last Commit')](https://github.com/AlexeyPerov/Vibe-City/commits/master)

Every six months or so I get the urge to play SimCity 4 again. This time, instead of installing it, I
decided to vibe-code my own take on it for the browser. The result is a 3D isometric city builder:
mechanics and numbers follow SimCity 4, while all the content is original and generated procedurally.
It runs as one static page, with no backend.

It's open source, so do whatever you like with it: play it, fork it, change it, or contribute back.

![Downtown of the demo city: offices and towers by the highway, residential blocks of every stage, industry in the corner](docs/images/screenshot-downtown.jpg)

## Features

- Roads and a highway link to the outside world; residential, commercial and industrial zones in three
  densities.
- Buildings grow through three stages and merge into 2×2 landmarks.
- Demand and desirability with SimCity 4 factors: air pollution, crime, education, health, parks and
  street waste.
- Power plants and water pumps.
- Budget: three tax rates, department funding from 0 to 120 %, loans, a 12-month forecast and 120 months
  of history.
- Services: police and fire stations project a strength field; schools and clinics have places within
  their radius.
- Local fires, flammability and hotspots.
- Waste goes to recycling, waste-to-energy plants and landfills, or piles up in the street.
- Twelve data maps, an inspector that answers "Why isn't it growing?", and City issues with one-click
  fixes.
- Procedural 3D buildings, trees and decor; colour-blind-friendly maps.
- Deterministic simulation, undo, autosave and quick save, export and import of cities.

![The demo city with a service map and the City issues panel](docs/images/screenshot-city-issues.jpg)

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
