# City services

Parks, police, fire, schools, health and waste. Prices are in [Gameplay](gameplay.md#prices-and-upkeep);
the maps and the inspector that show how services work are in [Diagnostics](diagnostics.md).

## Building public buildings

Public buildings are grouped on the toolbar, and each group shows a palette above the toolbar while it
is in use:

| Key | Group | Kinds |
|---|---|---|
| `K` | Parks | small park, plaza |
| `E` | Services | police station, fire station, school, clinic |
| `B` | Waste | landfill, recycling center, waste-to-energy plant |

The key picks the kind you used last. Press it again for the next kind, or click a kind in the palette.
A building tool opens the map of what it builds, and leaving the tool closes it again.

The tooltip at the cursor shows the price, the upkeep at current funding and the monthly result with
the building, what it can do and how far it reaches (a dashed frame). It also warns, without blocking
you, if the building would stand idle.

It also predicts what the building would do around it:
- **A power plant or waste plant** shades the tiles where homes and shops would lose desirability to
  its smoke, and says how many of them.
- **A police station** says in how many homes it would cut crime.
- **A fire station** says how many buildings would have more of their fires put out.
- **A school or clinic** says how many more pupils or patients it would serve.
- **A park** says how many home and shop lots it would lift.

The number is exact for the city as it is now, with the building finished and working.

Public buildings go straight onto empty zoned lots. Homes, shops and factories in the way are replaced
only while you hold **Shift**: they turn magenta, and their demolition is added to the price.
Service buildings take 45–60 days to build.

A small town needs no services yet. Penalties for missing services start at 1,000 residents and reach
full strength at 5,000.

## Parks

Parks lift the desirability of nearby homes and shops. All parks together add at most +24 to a home lot
and +20 to a shop lot, scaled by parks funding. Below 60 % funding, parks look run down. Industry gets
nothing from parks. Parks with trees also clean the air.

## Police and fire

Police and fire stations have no places. Each station gives a **strength** that fades with distance,
and the strengths of nearby stations add up.

- **Police station**: 200 at its centre, fading to nothing at 24 tiles. It works without a road, power
  or water.
- **Fire station**: 200 at its centre, falling to 50 at 24 tiles and nothing beyond. It works without
  power or water. Without a road it gives 80 % of its strength and radius.

**Crime** is bred by homes: less with better education, more with unemployment. Shops and factories
among the homes carry it. Police prevents up to half of it, and reaches that limit at strength 100.

Funding sets the strength and the radius: at 50 % funding a station has half of both.

## Local fires

Local fires are an option of **New City** and are on by default. They can start from the first month.

- Every building has a **flammability** from 0 to 255:
  - small homes and shops 45, larger ones 40 and 35;
  - factories 80 and 70;
  - a quarter more without water, half more when abandoned, and more still with street waste nearby.
- Where 40 or more tiles of flammability 54+ lie within 8 tiles, a **hotspot** forms. A fire breaks out
  there in a given month with a 7 % chance at 40 tiles, rising to 25 % at 100.
- Any home, shop or factory may also catch fire by chance. There are at most three fires a month.
- In a fire station's reach, a fire goes out with a chance that grows with the strength there: 95 %
  from strength 100. Out of every station's reach, the building burns out and stands abandoned until
  you clear it.

## Schools and health

Schools and clinics have **places** for the homes whose centre lies within their radius, nearest first:

- **Primary school**: 500 pupils within 24 tiles. About one resident in five is a pupil.
- **Clinic**: 500 patients within 24 tiles. One resident in eight is a patient.

Nobody is served twice:
- a home out of every school's reach is *out of reach*, and spare places elsewhere do not help it;
- a home within reach of full schools is *over capacity*.

Schools and clinics work without a road, power or water. Only construction and 0 % funding stop them.

Staff funding sets the places, and bus or ambulance funding sets the radius. A building's **grade**
(0–5) is its places measured against the pupils or patients who want them. Overcrowded schools and
clinics may go on strike.

Education rises slowly, over years; health rises faster, over months.

## Waste

Homes, shops and factories make waste every month, factories the most. A building with a road to the
highway has its waste collected. What the city can't take piles up in the street next to the building.
More than 4 units at a building lowers the desirability of its own lot (not its neighbours') and its
people's health, and raises fire risk.

**Making less waste:**
- A **recycling center** takes 20 % off the waste of the whole city while there are at most 25,000
  residents per center; with more residents the cut shrinks in proportion. Several centers together never
  take more than 20 %. A center needs a road and power; waste funding scales the residents it serves.
- The Paper Reduction, Tire Recycling and Trash Presort ordinances cut waste by 10 %, 3 % and 3 %.

**Taking it away**, in this order (old backlog first, then the month's new waste):

1. **Waste-to-energy plants**: up to 500 units a month each, times their funding. The next month a plant
   gives 10 MWh of power for every unit it burnt, up to 5,000 — no waste, no power. It needs a road, not
   power, and pollutes the air while it works.
2. **Landfills**.

Collection costs $0.005 a unit taken, on the waste line of the budget.

**Landfills**:
- Drag landfills as rectangles of at least 2×2 tiles; a strip one tile wide is refused. Every tile needs a
  connected road within 3 tiles.
- A tile holds 300 units and takes up to 50 a month (times waste funding). It decomposes 7 % of its
  contents a month, but never more than 15 units.
- Homes and shops dislike a landfill: −100 at it, fading to nothing 32 tiles away. Together with parks
  this counts at most −24 for homes and −20 for shops; industry doesn't mind. Landfills don't pollute the
  air.
- A landfill that still holds waste cannot be bulldozed, dezoned or built over. A full tile takes about
  seven game years to decompose after it stops taking waste.
