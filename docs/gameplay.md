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
4. Power your zones: a plant, and a power line where the plant is more than 4 tiles from them.
5. Water your zones: a water pump or tower, and pipes to the zones.
6. Start the clock.

Each step ticks itself off as soon as the city has it, in any order. Every open step has a button
that picks its tool (with the map that goes with it) or starts the clock; the power and water steps have two,
**Plant** and **Line**, **Pump** and **Pipes**, and the line and pipe buttons take the camera to the gap they
should close. **Skip tutorial** hides the
checklist. The browser remembers that choice in local storage, not in your saves. **Show first steps** in
the Controls window (`?`) brings it back.

## Terrain and water

**New city** (the button at the top) picks the map: a seed, a size and the **terrain**, with a preview of the map
that seed makes.

- **Flat**: level land, no water.
- **Hills**: rolling hills over 100 m high, no water.
- **Coast**: the sea along one edge of the map.
- **River**: a river across the map; the highway crosses it on a bridge.
- **Lakes**: hills with lakes in the hollows.

The highway always crosses the map on a level strip. The land stays as it was made: there is no terraforming.

- **Water.** Zones, buildings and landfills need land: over water the preview turns red with **On water**. Power
  lines run over water on poles, and pipes run under it, at their usual price. Water pumps take ground water, so they
  work anywhere.
- **Bridges.** A road over water is a bridge: straight across, with land at both ends, at most 16 tiles of water.
  A bridge tile costs 5 times a road tile, and the tooltip shows the bridge's length and price. Its upkeep is a
  road's.
- **Slopes.** A road climbs at most 4 m from tile to tile. A zone needs a slope of 8 m or less, and zoning a slope
  costs more: ×(1 + slope / 8), up to twice the price. A placed building needs its ground level within 4 m across
  its footprint. Anything steeper is red with **Too steep**. Buildings stand on a level base.
- **Beach** (Parks, 3×2, $70, $5 a month): it goes on the shore with a long side to the water, and turns to face a
  river. It lifts homes and shops within 10 tiles.

## Roads and zones

- **Roads** (`R`) connect the city to the **highway** that crosses the map. The highway is the
  city's link to the outside world, and only roads connected to it count.
- **Roads to the edge.** Beyond the map lies the rest of the country, SimNation. Both ends of the highway and every
  connected road that runs straight into the map edge are **connections** to it: the road runs on past the edge, and
  the road tool's tooltip says *Connects to SimNation: +10,000 office cap*. Connections raise the caps of offices (see
  *Demand caps*).
- **Zones**: residential (`1`), commercial (`2`), industrial (`3`). A lot develops only within
  **3 tiles** of a connected road. Lots beyond that show **yellow** in the preview: you can zone them
  and pay for them, but nothing is built there until a connected road comes close.
- **Lots.** Nothing marks lots when you zone: a building takes a lot when it goes up, a rectangle of free
  tiles of its zone with a road along its front. Houses and shops face the road with their width (1×1 to
  1×3 at first, up to 4×4 for towers); industry touches a road with any side and reaches up to 6 tiles deep.
  A building that outgrows its lot moves onto a larger one around it, taking the empty tiles and the lower
  buildings next to it — of its own kind, or of a poorer kind it pushes out.
- **Who builds.** Every building is one of twelve kinds: low-, medium- and high-wealth homes; shops of the three
  wealth levels; medium- and high-wealth offices; farms; dirty industry, manufacturing and high-tech industry. The
  zone and its density decide which kinds may come: any homes on residential land; only shops on low-density
  commercial, shops and offices on medium and high; only farms on low-density industrial, the three industries on
  medium and high. Of the kinds that may come, a kind whose demand is positive and that likes the lot is drawn —
  the stronger its demand, the likelier. High-wealth homes, shops and offices and high-tech industry come only with
  water; high tech also needs educated residents, so it waits for schools.
- **Richer kinds push poorer ones out.** A medium-wealth home may replace low-wealth ones as it grows, offices
  replace small shops, high tech replaces manufacturing and dirty industry — never the other way round. When a
  building's own kind stops liking its lot, a poorer kind may move in: the building keeps its stage, a home holds
  40 % more people, and it is worth a quarter less.
- **Density**: pick it above the toolbar while a zone tool is active, or step it with `-` and `=`.
  - Low density lets homes and shops reach stage 3. Industry on low density is **farms**: fields of 4×4 to
    8×8 tiles that need no water.
  - Medium allows stage 6 (industry 2).
  - High allows stage 8 (industry 3).
  
  Denser zoning costs more per tile. The **density brush** (`5`) repaints the density of zoned lots,
  built or not. A building above the new limit stays as it is and simply stops growing.
- **Dezone** (`4`) clears the zone from empty lots. **Bulldoze** (`X`) removes roads, trees and
  buildings. The zone stays, and the highway cannot be demolished.

## Time and demand

`Space` starts and pauses the clock. 1x / 2x / 3x set the speed: at 3x a month takes about a second.
**New City**, **Save / Load** and **Controls** pause the clock while they are open. The Budget and
Services panels and City issues do not, so you can watch a change take effect.

Builders come when there is demand. Demand is counted for each of the twelve kinds of building, from −1,000 to
+1,000; the bars in the bottom-left corner show the sum of a zone's kinds:
- every job wants two residents of the wealth that works there (a high-tech plant wants mostly medium-wealth
  workers, a dirty factory only low-wealth ones), and the staff of schools, clinics, stations and plants want
  residents too;
- every resident wants half a job, of the kinds their wealth and education go with: educated residents want offices
  and high tech, the less educated want shops and dirty industry;
- farms are wanted by the least educated residents only.

**Click a bar** to open the demand panel. It lists every part of that zone's target with its figures:
- what the jobs or residents want against what the city has;
- the tax rate in effect;
- ordinances, each on its own kinds: Factory Smoke Limits holds dirty industry back a little, Power Saving all three
  industries, Water Saving farms and industry, Less Paper offices; Visit Our City draws shops while they are wanted
  (each moves under 1 % of a kind's balance);
- a power or water shortage;
- the demand caps of the zone's kinds, when one is full;

and, folded under *By kind*, each kind of the zone with its demand and its cap, used of cap (hover it for how many
residents or jobs it has of those wanted and where its cap comes from).

### Demand caps

Nine kinds have a cap on how many residents or jobs the city may hold of them, as in SimCity 4: low-wealth homes
20,000, medium-wealth homes 2,000, high-wealth homes 1,000; medium-wealth offices 3,000, high-wealth offices 2,000;
farms 30,000, dirty industry 14,000, manufacturing 7,000, high tech 4,000. Shops have none. The nearer a kind is to its
cap, the less demand it can reach: at 1,800 of 2,000 at most a tenth of the scale, at the cap none — it stops growing
whatever else wants it. The farms' cap fills with the jobs of every other shop, office and industry.

What raises the caps:
- **homes** — every working park raises the cap of all three kinds of homes, by its kind: a lawn, a small park or a
  beach 250, a playground, a small plaza or a medium park 1,000, a large park 2,500, a medium plaza 4,000, a large plaza
  9,000 — times parks funding (half at 50 %); every clinic and medical center 20;
- **offices** — connections to SimNation: the first, second and third highway end 100,000, 58,496 and 41,504, the
  first, second and third road to the edge 10,000, 5,850 and 4,150, less for each more;
- **industry** (not farms) — freight to the map edge: until traffic comes (a later stage), each job of dirty industry,
  manufacturing and high tech counts as a tenth of a truck a month, and each truck raises their caps by 20.

Tear a park or a road to the edge down and the cap falls back. When a cap holds a zone back, the demand panel says so
and offers to build a plaza (homes) or a road to the edge (offices).

It also shows where demand is heading (at each month's end demand moves halfway to its target) and
offers a fix for the biggest problem.

## Power and water

Build a **power plant** (`P`) next to a connected road and carry its power to your zones; build a **water pump**
(`U`) and pipes. Power is counted in MWh a month and water in m³ a month. The power palette starts with the
**power line**, then the wind turbine, gas, coal and oil plants; the water palette starts with the **water pipe**,
then a water tower and a pump
([City services](services.md#building-public-buildings) explains the palettes).

- **Power travels through power lines, buildings and R/C/I zones**, built on or not — never along roads.
  It reaches 4 tiles from a plant, a line, a building or a zone, so it jumps a road or a gap of three
  tiles. Everything that power reaches this way is one **power grid**. A plant 3 tiles from a zone needs
  no line; one 12 tiles away needs a line of 8 tiles between them. Landfill, trees and bare land carry
  nothing.
- **The power line tool** works like the road: drag from the plant towards the zones (Shift swaps the
  bend). Its tooltip says what the line would connect — *Connects coal power plant to 214 lots* — and warns
  when it joins two grids that each have a plant. A tile costs $2 and $0.10 a month, scaled by the power department's funding. Roads, zones and
  buildings on the way are skipped for free. Zoning a line tile or building a road over it removes the
  line without a refund: the zone carries the power. A building is not placed on a line: bulldoze it
  first ($5 a tile). Undo takes a new line back with its price.
- Each grid has its own supply and demand. A plant feeds only its grid, and a grid without a working
  plant gives nobody power. The **Power** map shows each tile: teal where a powered grid reaches it with
  power to spare, amber where a powered grid reaches it but has none for it, vermilion where no powered
  grid reaches it.
- **Water goes only through pipes.** A pipe waters every tile within 6 tiles of it; a pump or tower waters
  6 tiles around itself and feeds every pipe it touches (a pipe under it or beside it). Pipes lie underground,
  under roads, zones and buildings: bulldozing a road or a building leaves them. Nothing else carries water.
- **The pipe tool** works like the road: drag it ($11 a tile, $0.10 a month by the water department's funding).
  Its tooltip counts the buildings the pipes would water, and warns when the network's pumps cannot water them
  all.
  While it is in use the view goes **Underground**: the pipes, the tiles they water (teal) and those piped but
  dry (amber), the surface dimmed; leaving the tool brings back the map you had. Underground is also in the
  maps panel. On that view the bulldozer takes out pipes only ($1 a tile). Undo takes new pipes back with
  their price.
- A pump or tower needs a road and power from its grid. Each pipe network has its own supply; a building
  watered by two networks takes the nearer.
- An empty lot is built on only with power, a road, a kind with positive demand and desirability of at least 50.
- Buildings need power from stage 1. Low- and medium-wealth homes, shops and offices need water from stage 4,
  dirty industry and manufacturing from stage 2; the high-wealth kinds and high tech need it from the start; farms
  never.
- What a building draws grows with the people it holds. A small house takes 1 MWh; a stage-8 tower of
  4,000 people about 270 MWh and 440 m³. Industry is the thirstiest: about 3 m³ a job. A city of ~30,000 people needs
  about one coal plant and two pumps. The Power Saving and Water Saving ordinances cut use by 10 %.
- A water pump or tower runs on power: 3 MWh for a pump, 1 for a tower. Without power it pumps nothing.
- **Power short of demand in a grid: a rolling blackout.** For a month, enough of the grid goes dark to
  bring use under what its plants make, and the next month another part does. At 90 % of the power it needs, no
  building stays dark two months in a row. A pump in the dark part leaves its water off too. City issues names the blackout and the
  inspector of a dark building says *Dark this month*.
- **Water short of demand: the radius shrinks.** The buildings farthest from the pipes go dry first; more
  pipes into a short network bring nearer buildings in and cut the far ones more. Another pump fixes it.
- A power plant's output follows its own funding up to 100 % (50 % gives half). Above 100 % it gives no
  more. At 0 % it makes nothing.
- A building that loses what its stage needs is abandoned or drops a stage. That happens after
  **6 months** without power or water, or **2 months** without a road.
- Keep the coal plant away from homes: its smoke reaches 16 tiles.
- **Water pollution.** Gas, coal and oil plants and the waste-to-energy plant foul the ground water while they
  work (a coal plant 150 on its own tiles, fading out over 14 tiles); homes, shops and factories add a little,
  industry most. Homes on dirty water lose health: 1 point of their target for every 10 units. A water pump or
  tower over water dirtier than **512** pumps nothing — keep pumps away from plants and heavy industry. The
  **water treatment plant** (7×6, $15,000, $350 a month, needs a road and power) cleans −300 on its own tiles and
  still −250 at 48 tiles; it follows the water department's funding and its own age. The **Water pollution** map
  shows it all; desirability does not read the water.
- **Plants and water buildings age.** Each has a life in years (wind turbine and water tower 100, gas, coal and
  oil plants, the water pump and the treatment plant 75, the waste-to-energy plant 80). At full funding and a
  load of about 80 % a year of play uses about a year of life; a busier grid ages it faster (up to twice as
  fast at 110 % of its output), a quiet one much slower, and funding at 0 % ages it 10 % faster, 120 % 10 %
  slower. As it ages its output falls and its upkeep grows: a coal plant at half its life gives 92 % for
  105 % of the upkeep, at 90 % of its life 35 % for 185 %. The inspector shows its **condition** and the years
  left; the city warns at 25 % and 10 % condition.
- **At the end of its life** a gas, coal or oil plant or the waste-to-energy plant **explodes**: a ruin that gives
  and costs nothing but still carries power. The wind turbine stops. A water building stops at 110 % of its life
  (from 100 % it pumps 30 %). Replace it yourself: bulldoze the ruin or the old building (its usual demolition
  price) and build a new one, which starts as new.

| Plant | Price | Upkeep / month | Output a month | Air pollution |
|---|---|---|---|---|
| Wind turbine (2×1) | $500 | $50 | 200 MWh | none |
| Gas plant (4×4) | $9,000 | $400 | 3,000 MWh | 60, reaches 12 tiles |
| Coal plant (4×4) | $10,000 | $250 | 6,000 MWh | 200, reaches 16 tiles |
| Oil plant (4×4) | $17,000 | $600 | 7,000 MWh | 150, reaches 14 tiles |
| Waste-to-energy plant (4×4) | $25,000 | $1,000 | up to 5,000 MWh from burnt waste | 250, reaches 20 tiles |
| Water tower | $150 | $50 | 2,400 m³ for 1 MWh | none |
| Water pump | $1,400 | $350 | 20,000 m³ for 3 MWh | 1 |

`P` and `U` start on the coal plant and the water pump; press the key again, or pick in the palette, for
the other kinds.

## Growth and desirability

Homes and shops grow through 8 stages, industry through 3: houses → apartment blocks → towers, workshops →
factories. Each stage holds more people a tile: a small house 6 a tile, a stage-8 tower 250. A stage opens when
the city has enough of that kind: 300 medium-wealth residents for stage 2, 1,114 for stage 4, 25,952 for stage 7
(low-wealth homes and shops get there sooner — stage 8 of low-wealth homes from 9,571); dirty industry, manufacturing
and high tech reach stage 3 from 1,289 and 2,447 jobs. Even then builders keep a mix: a stage is built only while
it is below its share of that kind's buildings, so a young city is mostly small buildings. A step also needs the
kind's demand, desirability of 50 and the density; where steep, a lot rising over 4 m grows to stage 5 at most
(industry 2), one over 6 m not at all.

**How full a building is** follows desirability: full from 80, about half at 40. Residents and jobs count only
those who are there. A building under 30 % full (desirability below 24) is abandoned once it is three months old;
when its kind is wanted again and likes the spot, people move back in — the city waits for them rather than clearing
it. A burnt-out or sunken building is cleared once its zone is wanted.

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

**Budget** in the top bar opens a panel at the right edge with these tabs (on a narrow window they stand
in two rows):

- **Overview** — taxes and the month statement. It shows the operating result (taxes minus upkeep and
  interest) separately from loan money, building costs and loan repayments. Under *Upkeep and interest*
  every expense line is listed: roads, power plants, water, police, fire, education, health, parks, waste
  (with the collection fee), ordinances and loan interest — this month's expected figure and last month's.
- **Funding** — police, fire, education, health, parks, waste, power and water, from 0 to 120 % in steps of 5 (parks go
  up to 100 %); a mark under each slider shows 100 %. While you drag, the row shows the upkeep and the
  capacity after the change. Upkeep scales with funding. Below 100 % buildings lose strength, places or
  reach; above 100 % they gain a little. At 0 % they stop. Funding is free to change, even when you are in
  debt. A department on strike says until when, a department below 100 % its chance of a strike a month, power and
  water the risks of their level (sparks and bursts below 50 %, repairs above 90 %), and parks below 60 % say they look run down. One building's
  own funding is set in its [building window](services.md#the-building-window).
- **Underfunded networks are dangerous.** With power funding below 50 % power lines spark: each line tile
  about 1 % a month at 0 %, and a spark can set fire to a home, shop or factory next to it (a fire station
  in reach puts most such fires out). With water funding below 50 % pipes burst (each tile about 0.5 % a
  month at 0 %) and the bursts spread along the pipe month by month; a broken tile carries no water, and
  the sinkhole under it wrecks every building next to it — homes, shops and factories are abandoned, any
  other building becomes a ruin. Above 90 % the crews repair every broken pipe at the next month's end;
  the pipe tool relays one by hand. The Power, Water and Waste departments also strike below 100 %, as the
  services do: for up to a year their plants, pumps, treatment plants, landfills and waste plants work at
  20 %, until the funding is back at 90 %.
- **Ordinances** — the 16 ordinances in groups (safety, health, clean air, less waste, power and water, business,
  income). Each shows whether it is in force, available or why not (none in a city's first month; some
  need a building, such as police for Street Watch Groups), its one-off prices to enact and to repeal, its
  monthly price now, and what it does. **Enact** and **Repeal** charge the one-off price at once; the
  monthly price and the effect count at each month's end while it is in force.
- **Loans** — loans of $5,000–$200,000 in steps of $5,000: pick an amount with a button ($5k–$200k) or
  type it. You can have up to 10 at once and owe up to $2,000,000. Each loan is repaid over 120 months at
  8.5 % a year in equal payments: $123 a month per $10,000. Before you take it the tab shows the payment,
  the total cost and the **overpayment** (all the interest, about half the amount), a chart of the
  payments by year (interest and principal) and the whole schedule. Loans being repaid are listed with
  what is still owed. Loans cannot be repaid early: if their payments are what takes the forecast below zero,
  City issues says so and its button opens this tab.
- **Forecast** — a 12-month forecast assuming no growth and the current taxes and funding, plus the month
  your funds would go below zero.
- **History** — charts and a table of up to 120 closed months.

**Taxes**:
- The residential, commercial and industrial rates each run from 0 to 20 %. A new city starts at 9 %,
  which is neutral for demand; a mark under each slider shows it. Each kind of building has its own rate: for now
  a slider sets all the kinds of its zone.
- Income follows the rate at once.
- Demand reads the highest rate of the last 90 days. So a raise hurts demand at once, and a cut helps
  only after three months.
- Above about 12 %, growth stops quickly.

Running out of money does not end the game. You just can't build until the balance is positive again.

## Prices and upkeep

Every city starts with $100,000 and 9 % taxes; there is no difficulty to choose. Upkeep is per month at
100 % funding.

| What | Price | Upkeep / month | Does |
|---|---|---|---|
| Road | $10 a tile | $0.10 a tile | Connects lots within 3 tiles to the highway |
| Bridge | $50 a tile of water | $0.10 a tile | A road over water: straight, land at both ends, up to 16 tiles |
| Zoning low / medium / high | $10 / $20 / $50 a tile | — | Lots grow up to stage 3 / 6 / 8 (industry: farms / 2 / 3); up to twice the price on slopes |
| Wind turbine (2×1) | $500 | $50 | 200 MWh a month; no pollution |
| Gas power plant (4×4) | $9,000 | $400 | 3,000 MWh a month; air +60 within 12 tiles |
| Coal power plant (4×4) | $10,000 | $250 | 6,000 MWh a month; air +200 within 16 tiles |
| Oil power plant (4×4) | $17,000 | $600 | 7,000 MWh a month; air +150 within 14 tiles |
| Water tower | $150 | $50 | 2,400 m³ a month; needs 1 MWh of power |
| Water pump | $1,400 | $350 | 20,000 m³ a month; needs 3 MWh of power |
| Lawn, small park | $40 | $5 | Lift homes and shops nearby; clean the air |
| Playground, square | $90 | $10 | Lift homes (the playground, which also cleans the air) or shops (the square) |
| Park green (2×2) | $160 | $15 | Lifts homes; cleans the air |
| Plaza (2×2) | $210 | $25 | Lifts shops more than homes |
| Large park (3×3) | $320 | $25 | Lifts homes most; cleans the air |
| Large plaza (3×3) | $400 | $35 | Lifts shops most |
| Beach (3×2) | $70 | $5 | On the shore, a long side to the water; lifts homes and shops within 10 tiles |
| Police post | $80 | $40 | Strength 100 at its centre, fading out at 12 tiles |
| Police station (3×2) | $250 | $125 | Strength 200 at its centre, fading out at 24 tiles |
| Police headquarters (3×3) | $800 | $250 | Strength 300 at its centre, fading out at 37 tiles |
| Fire station (1×2) | $250 | $125 | Strength 200 at its centre, 50 at 24 tiles |
| Fire headquarters (3×2) | $800 | $250 | Strength 200 at its centre, 50 at 37 tiles |
| Primary school (2×2) | $300 | $400, $100 of it buses | 500 pupils within 24 tiles |
| Secondary school (4×4) | $1,050 | $750, $100 of it buses | 750 pupils within 32 tiles |
| Clinic (2×2) | $400 | $400, $100 of it ambulances | 500 patients within 24 tiles |
| Medical center (3×3) | $1,100 | $1,200, $100 of it ambulances | 3,000 patients within 37 tiles |
| Landfill (2×2 or more) | $50 a tile | $10 a tile | Holds 300 units a tile, takes 50 a month; homes and shops within 32 tiles dislike it |
| Recycling center (3×2) | $5,000 | $350 | −20 % of the city's waste for up to 25,000 residents |
| Waste-to-energy plant (4×4) | $25,000 | $1,000 | Burns 500 units a month, gives 10 MWh a unit the next month (up to 5,000); pollutes |

Bulldozing a home, shop or factory costs $10 a tile per stage ($5 a tile once it is abandoned). The same
price applies when a building placed with `Shift` replaces it.

At 100 % tax, the smallest buildings bring $5 a resident, $6 a shop job and $5 a factory job a month;
the largest bring up to 30 % less, and a building taken over by poorer occupants a quarter less a level. Only the
people who are there pay. At the starting 9 % that is about $0.32–0.54 a month each.
