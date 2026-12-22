# Vibe City

[![](https://img.shields.io/badge/License-MIT-red.svg 'MIT License')](LICENSE)
[![](https://img.shields.io/badge/Node.js-24+-339933?style=flat&logo=nodedotjs&logoColor=white 'Node.js')](https://nodejs.org/en/download/)
[![](https://img.shields.io/badge/Babylon.js-9-BB464B?style=flat&logo=babylondotjs&logoColor=white 'Babylon.js')](https://www.babylonjs.com/)
[![](https://img.shields.io/badge/Svelte-5-FF3E00?style=flat&logo=svelte&logoColor=white 'Svelte')](https://svelte.dev/)
[![](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat&logo=typescript&logoColor=white 'TypeScript')](https://www.typescriptlang.org/)
[![](https://img.shields.io/github/last-commit/AlexeyPerov/Vibe-City 'Last Commit')](https://github.com/AlexeyPerov/Vibe-City/commits/master)

This time, instead of playing SimCity 4, I
decided to vibe-code my own take on it for the browser. The result is a 3D isometric city builder:
mechanics and numbers follow SimCity 4, while all the content is original and generated procedurally.
It runs as one static page, with no backend.

It's open source, so do whatever you like with it: play it, fork it, change it, or contribute back.

![Downtown of the demo city: towers by the highway, schools and plazas, residential blocks of every stage, industry in the corner](docs/images/screenshot-downtown.jpg)

## Features

- Maps with terrain and water: flat land, hills, a coast, a river or lakes, chosen with a preview; bridges,
  slopes that limit roads, zones and buildings, beaches.
- Roads and a highway link to the outside world; residential, commercial and industrial zones in three
  densities.
- Buildings take lots by the road and grow through eight stages, from houses to towers; industry through
  three, farms on low-density industrial land.
- Twelve kinds of developers in three wealth levels — homes, shops, offices, farms and three industries — with
  demand of each kind from jobs and residents, stages opened by the city's population of each kind, richer kinds
  pushing poorer ones out, and occupancy that follows desirability.
- Demand and desirability with SimCity 4 factors: air pollution, crime, education, health, parks and
  street waste.
- Wind, gas, coal and oil power plants with power lines: power runs through lines, buildings and zones in
  separate grids — never along roads —, with rolling blackouts when a grid runs short; water towers and pumps
  feeding underground pipes that water 6 tiles around them, with an Underground view.
- Plants and pumps age with their load and funding: their output falls, their upkeep grows, and a power plant
  at the end of its life explodes into a ruin. Power plants and industry foul the ground water; a water
  treatment plant cleans it.
- Underfunded networks fail: power lines spark and start fires, pipes burst and open sinkholes, and the power
  and water departments strike.
- Budget: three tax rates, department and building funding from 0 to 120 %, strikes, loans, 15
  ordinances, a 12-month forecast and 120 months of history.
- Services: police and fire stations project a strength field; schools and clinics have places within
  their radius.
- Local fires, flammability and hotspots.
- Waste goes to recycling, waste-to-energy plants and landfills, or piles up in the street.
- Fourteen data maps, an inspector that answers "Why isn't it growing?" down to the gap in a power line or
  the pump in dirty water, and City issues with one-click fixes.
- Procedural 3D buildings, trees and decor; colour-blind-friendly maps.
- Deterministic simulation, undo, autosave and quick save, export and import of cities.

![The demo city with the clinics map, amber where clinics have no places left, and the City issues panel](docs/images/screenshot-city-issues.jpg)

## The SimCity 4 economy

Prices, upkeep and the rules behind them follow SimCity 4. Every city starts with $100,000 and 9 % taxes.
What a building costs and what it gives is in the tooltip before you place it, and every price is in
[Gameplay](docs/gameplay.md#prices-and-upkeep).

- **Building is cheap, running is not.** A police station costs $250 but $125 a month; a primary school
  $300 and $400 a month. The start money lasts for years, and upkeep decides whether the city pays its
  way.
- **Funding.** Each department (police, fire, education, health, parks, waste, power, water) has a slider
  from 0 to 120 %, and each building has its own: schools and clinics have two, for staff and for buses or
  ambulances. Upkeep follows funding. Below 100 % a building serves less; up to 120 % it gives up to 10 %
  more for 20 % more money. A plant's output follows its funding up to 100 %.
- **Strikes.** Police and fire underfunded for months, or schools and clinics overcrowded, may go on
  strike: the department works at 20 % until it recovers or the strike runs out. Power, water and waste
  strike by their department's slider, for up to a year.
- **Loans.** Up to 10 loans of $5,000–$200,000 at 8.5 % a year, repaid over 120 months in equal
  payments ($123 a month per $10,000); interest is an expense, borrowed money is not income.
- **Taxes.** 9 % is neutral. A higher rate takes a share of demand (about a quarter at 12 %), a lower one
  adds some (a third at 0 %); demand remembers the highest rate of the last 90 days.
- **Ordinances.** 15 of them, each with a one-off price to enact and to repeal and a monthly price that
  grows with the city. They work in their own system: crime, fire risk, health, air, waste, power and
  water use; Licensed Betting brings money and crime.
- **Services.** Police and fire stations project a strength field that fades with distance and adds up;
  schools and clinics have places within a radius. Fires break out in flammable districts and burn out
  buildings that no fire station reaches.
- **Waste.** Landfills fill up and slowly decompose, a recycling center takes 20 % off the city's waste,
  and a waste-to-energy plant burns it into power the next month. Waste with nowhere to go piles up in the
  street.
- **Power and water.** Four plant kinds, a water tower, a pump and a water treatment plant. Power lines
  cost $2 a tile and pipes $11, both $0.10 a month: networks are cheap, plants are not. Power reaches 4
  tiles from a line, a building or a zone; a pipe waters 6 tiles around it. When power falls short a
  rolling blackout darkens a different part of the city each month; when water falls short the farthest
  buildings go dry first. A dirty plant belongs away from homes, at the end of a power line.
- **Aging.** A coal plant lasts about 75 years at full funding and a normal load: more load or less funding
  ages it faster. Near the end it gives less and costs up to three times as much; bulldoze it and build a
  new one before it explodes. Pumps and towers stop instead.
- **Water pollution.** Plants and industry foul the ground water around them; homes on dirty water lose
  health, and a pump or tower over water dirtier than 512 stops. A treatment plant cleans 48 tiles around it.
- **Network funding.** Below 50 % power lines spark and start fires, pipes burst and the sinkholes wreck
  the buildings around them; above 90 % broken pipes are repaired at the month's end.

### Limitations

The stage keeps some things simpler than SimCity 4. They are planned for the next milestones (see the
roadmap):

- Power lines and pipes do not wear tile by tile: sparks and bursts follow the funding only.
- No buying or selling power and water with neighbours; the treatment plant cleans at once, not over months.
- A plant is replaced by hand (bulldoze and build): there is no replace button.
- Wealth levels have no desirability, land value or demand caps of their own yet; no age groups.
- Tax income per head is our own approximation: SimCity 4 does not publish its scale. One tax slider per zone
  sets all its kinds of building.
- No traffic or commutes; highway noise and nearby customers are only half modelled.
- No mayor rating, rewards or business deals; no neighbours or disasters.

## Quick start

You need Node.js 24+ and a desktop browser with WebGL2 (tested in Chrome).

```bash
npm install
npm run dev
```

Open http://127.0.0.1:5280. A new city starts with a **First steps** checklist. To jump straight into a
grown city of about 20,000 people, open http://127.0.0.1:5280/?load=fixture:demo-64.

To build the static version:

```bash
npm run build
npm run preview
```

`dist/` is plain static files that you can serve from any web host.

Press `?` in the game for every key and mouse action, or see [Controls](docs/controls.md).

## Roadmap

| | Milestone | What it brings |
|---|---|---|
| ✅ | Core loop | Roads, zones, power and water, demand, taxes, budget, saves |
| ✅ | Growing city | Zone density, parks, public services, waste, loans, diagnostics |
| ✅ | SimCity 4 economy and services | Prices and upkeep, funding, loans, taxes, ordinances, safety and education fields, air pollution, more buildings |
| ✅ | Utility networks | Power lines and pipes, aging plants, water pollution, network incidents |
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
