# Gameplay

How a city grows and what it costs. Services, fires and waste are in [City services](services.md);
maps, the inspector and City issues are in [Diagnostics](diagnostics.md); every key is in
[Controls](controls.md).

The mechanics and the numbers follow SimCity 4. The game is in active development, so some numbers will
still change. The tooltip at the cursor always shows the exact price before you pay.

## First steps

A new city opens with a **First steps** checklist at the top right:

1. Build a road off the highway.
2. Zone homes.
3. Zone jobs.
4. Build a power plant.
5. Build a water pump.
6. Start the clock.

Each step ticks itself off as soon as the city has it, in any order. Every open step has a button
that picks its tool (with the map that goes with it) or starts the clock. **Skip tutorial** hides the
checklist. The browser remembers that choice in local storage, not in your saves. **Show first steps** in
the Controls window (`?`) brings it back.

## Roads and zones

- **Roads** (`R`) connect the city to the **highway** that crosses the map. The highway is the
  city's link to the outside world, and only roads connected to it count.
- **Zones**: residential (`1`), commercial (`2`), industrial (`3`). A lot develops only within
  **3 tiles** of a connected road. Lots beyond that show **yellow** in the preview: you can zone them
  and pay for them, but nothing is built there until a connected road comes close.
- **Density**: pick it above the toolbar while a zone tool is active, or step it with `-` and `=`.
  - Low density lets buildings reach stage 1.
  - Medium allows stage 2.
  - High allows stage 3 and 2×2 merges.
  
  Denser zoning costs more per tile. The **density brush** (`5`) repaints the density of zoned lots,
  built or not. A building above the new limit stays as it is and simply stops growing.
- **Dezone** (`4`) clears the zone from empty lots. **Bulldoze** (`X`) removes roads, trees and
  buildings. The zone stays, and the highway cannot be demolished.

## Time and demand

`Space` starts and pauses the clock. 1x / 2x / 3x set the speed: at 3x a month takes about a second.
**New City**, **Save / Load** and **Controls** pause the clock while they are open. The Budget and
Services panels and City issues do not, so you can watch a change take effect.

Builders come when there is demand, shown as bars in the bottom-left corner:
- homes want jobs;
- jobs want workers;
- shops want customers.

**Click a bar** to open the demand panel. It lists every part of that zone's target with its figures:
- jobs against workers, shoppers against shops, buyers against industry;
- the tax rate in effect;
- ordinances that slow a zone: Clean Air and Power and Water Conservation hold industry back a little,
  Paper Reduction commerce (each takes under 1 % of the zone's balance);
- how attractive homes are;
- a power or water shortage.

It also shows where demand is heading (at each month's end demand moves halfway to its target) and
offers a fix for the biggest problem.

## Power and water

Build a **power plant** (`P`) and a **water pump** (`U`) next to a connected road. Power and water travel
along the road network. Power is counted in MWh a month and water in m³ a month.

- An empty lot is built on only with power, a road, demand and desirability of at least 50.
- Buildings need power from stage 1 and water from stage 2. A 2×2 building needs both.
- What a building draws grows with its stage. A small house takes 1 MWh, a 2×2 tower 12 MWh and 24 m³.
  Industry is the thirstiest: a stage-3 factory takes 6 MWh and 80 m³. A city of ~30,000 people needs
  about one coal plant and two pumps. The Power and Water Conservation ordinances cut use by 10 %.
- A water pump or tower runs on power: 3 MWh for a pump, 1 for a tower. Without power it pumps nothing.
- **Power short of demand: a rolling blackout.** For a month, enough of the city goes dark to bring use
  under what the plants make, and the next month another part does. At 90 % of the power it needs, no
  building stays dark two months in a row. A pump in the dark part leaves its water off too.
- **Water short of demand:** the buildings farthest from the pumps go dry first.
- A power plant's output follows its own funding up to 100 % (50 % gives half). Above 100 % it gives no
  more. At 0 % it makes nothing.
- A building that loses what its stage needs is abandoned or drops a stage. That happens after
  **6 months** without power or water, or **2 months** without a road.
- Keep the coal plant away from homes: its smoke reaches 16 tiles.

| Plant | Price | Upkeep / month | Output a month | Air pollution |
|---|---|---|---|---|
| Wind turbine (2×1) | $500 | $50 | 200 MWh | none |
| Gas plant (4×4) | $9,000 | $400 | 3,000 MWh | 60, reaches 12 tiles |
| Coal plant (4×4) | $10,000 | $250 | 6,000 MWh | 200, reaches 16 tiles |
| Oil plant (4×4) | $17,000 | $600 | 7,000 MWh | 150, reaches 14 tiles |
| Waste-to-energy plant (4×4) | $25,000 | $1,000 | up to 5,000 MWh from burnt waste | 250, reaches 20 tiles |
| Water tower | $150 | $50 | 2,400 m³ for 1 MWh | none |
| Water pump | $1,400 | $350 | 20,000 m³ for 3 MWh | 1 |

For now the toolbar places the coal plant and the water pump.

## Growth and desirability

Buildings grow through 3 stages: houses → apartments → towers, workshops → factories. Four stage-3
neighbours in a square, with strong demand and high desirability, can merge into a 2×2 landmark.

Desirability starts at 50. These factors raise or lower it, depending on the zone:
- air pollution (homes mind it most, industry hardly at all);
- crime;
- street waste;
- the district's education and health (homes);
- parks (homes up to +24, shops up to +20);
- highway noise (homes);
- customers nearby (shops);
- the highway nearby (industry).

Air pollution comes from power plants, industry, waste plants and, a little, from homes and shops.
Trees and parks clean it.

The inspector's *"Why isn't it growing?"* checklist shows which condition stops a building
([Diagnostics](diagnostics.md#inspector)).

## Budget

**Budget** in the top bar opens a panel at the right edge with these tabs:

- **Overview** — taxes and the month statement. It shows the operating result (taxes minus upkeep and
  interest) separately from loan money, building costs and loan repayments.
- **Funding** — police, fire, education, health, parks and waste, from 0 to 120 % in steps of 5 (parks go
  up to 100 %). Upkeep scales with funding. Below 100 % buildings lose strength, places or reach; above
  100 % they gain a little. At 0 % they stop. Funding is free to change, even when you are in debt.
- **Loan** — loans of $5,000–$200,000 in steps of $5,000. You can have up to 10 at once and owe up to
  $2,000,000. Each loan is repaid over 120 months at 8.5 % a year in equal payments: $123 a month per
  $10,000.
- **Forecast** — a 12-month forecast assuming no growth and the current taxes and funding, plus the month
  your funds would go below zero.
- **History** — charts and a table of up to 120 closed months.

**Taxes**:
- The residential, commercial and industrial rates each run from 0 to 20 %. A new city starts at 9 %,
  which is neutral for demand.
- Income follows the rate at once.
- Demand reads the highest rate of the last 90 days. So a raise hurts demand at once, and a cut helps
  only after three months.
- Above about 12 %, growth stops quickly.

Running out of money does not end the game. You just can't build until the balance is positive again.

## Prices and upkeep

The city starts with $100,000. Upkeep is per month at 100 % funding.

| What | Price | Upkeep / month | Does |
|---|---|---|---|
| Road | $10 a tile | $0.10 a tile | Connects lots within 3 tiles to the highway |
| Zoning low / medium / high | $10 / $20 / $50 a tile | — | Lots grow up to stage 1 / 2 / 3 and 2×2 |
| Coal power plant (4×4) | $10,000 | $250 | 6,000 MWh a month along connected roads |
| Water pump | $1,400 | $350 | 20,000 m³ a month; needs 3 MWh of power |
| Small park | $40 | $5 | Lifts homes and shops nearby; cleans the air |
| Plaza (2×2) | $210 | $25 | Lifts shops more than homes |
| Police station (3×2) | $250 | $125 | Strength 200 at its centre, fading out at 24 tiles |
| Fire station (1×2) | $250 | $125 | Strength 200 at its centre, 50 at 24 tiles |
| Primary school (2×2) | $300 | $400 + $100 buses | 500 pupils within 24 tiles |
| Clinic (2×2) | $400 | $400 + $100 ambulances | 500 patients within 24 tiles |
| Landfill (2×2 or more) | $50 a tile | $10 a tile | Holds 300 units a tile, takes 50 a month; homes and shops within 32 tiles dislike it |
| Recycling center (3×2) | $5,000 | $350 | −20 % of the city's waste for up to 25,000 residents |
| Waste-to-energy plant (4×4) | $25,000 | $1,000 | Burns 500 units a month, gives 10 MWh a unit the next month (up to 5,000); pollutes |

Bulldozing a home, shop or factory costs $10 a tile per stage ($5 a tile once it is abandoned). The same
price applies when a building placed with `Shift` replaces it.

At 100 % tax, the smallest buildings bring $7 a resident, $8.50 a shop job and $7 a factory job a month;
the largest bring up to 30 % less. At the starting 9 % that is about $0.44–0.77 a month each.
