# City Builder

A browser city builder in the spirit of SimCity 3000: lay roads, zone residential, commercial and
industrial land, power and water the town, set taxes — and watch the city grow (or stall) on its own.
Real 3D with a fixed isometric orthographic camera; every building, tree and street lamp is generated
procedurally from a seed. No backend: one static page.

This is the **second prototype** (proto-2). The first one was a short but real game about the chain
roads → access → buildings → population → demand → taxes → budget. Proto-2 keeps that loop and makes a
growing city ask for decisions after its first few thousand residents: where to allow **denser zoning**,
which **public services** (police, fire, schools, hospitals) to build and how much to **fund** them, when
to take a **loan**, how to lift a district with a **park**, and where the city's **waste** goes. Every
choice has a visible price and an upkeep, and the budget no longer pays for everything on its own.

![Downtown of the demo city: offices and towers by the highway, residential blocks of every stage, industry in the corner](docs-assets/screenshot-downtown.jpg)

Built with [Babylon.js](https://www.babylonjs.com/) 9, [Svelte](https://svelte.dev/) 5,
[Vite](https://vite.dev/) 8 and TypeScript (strict).

## Requirements

- **Node.js 24 or newer** and npm (`package.json` → `engines`).
- A desktop browser with **WebGL2**: current Chrome, Edge or Firefox. The prototype is tested in
  Chrome / Chromium only; other browsers with WebGL2 should work but have not been checked. Mouse and
  keyboard; phones and tablets are not supported.
- A window of **1024×640 or larger**. On narrow and short windows the HUD gets compact so the map keeps
  its middle: up to 1260 px wide the top bar's buttons show icons only (hover for the name), up to
  720 px high the overlays panel is a single **Maps** button, and below 1600 px wide City issues and
  the inspector stack into the Budget / Services panel's column instead of standing beside it.

## Quick start

```bash
npm install
npm run dev          # http://127.0.0.1:5280
```

The first visit starts a new 64×64 city with a **First steps** checklist (see below); after that the
page continues your autosave. **New** in the top bar starts another city (name, seed, map size
32 / 64 / 128, and whether **local fires** can break out — on by default; the city keeps the choice in
its saves).

Static build, the way players get it (saves go to the browser's IndexedDB):

```bash
npm run build        # → dist/
npm run preview      # http://127.0.0.1:4280
```

`dist/` is plain static files and can be served from any web server.

The ports are deliberately not Vite's defaults (5173/4173). If 5280 is taken, Vite picks the next free
port and prints it.

## How to play

A new city opens with a **First steps** checklist at the top right: build a road off the highway, zone
homes, zone jobs, build a power plant and a water pump, start the clock. Each step ticks itself off when
the city has it, in any order; the next one says why, and every open one has a button that picks its
tool (with the map that goes with it) or starts the clock. While you inspect a tile only the next step
shows, and City issues (or its *Fixing* bar) or the notification log take its place while they are open. It never blocks the
game: **Skip tutorial** in its header hides it at any moment with one click (no confirmation). When all
six are done it says so with two tips and goes away by itself (its button then reads **Close**). Either
way this browser remembers it (in its local storage, not in your saves) and it does not come back for
later cities; a city that already has every step when it opens (a grown save) never shows it. **Show
first steps** at the top of the Controls window (`?`) brings it back.

1. Drag a **road** (`R`) off the highway that crosses the map: the highway is the city's link to the
   outside world. Only roads connected to it count.
2. Drag **zones** next to the roads: residential (`1`), commercial (`2`), industrial (`3`). A lot
   develops only within **3 tiles** of a connected road. Lots beyond that show **yellow** in the
   preview, and the tooltip counts them — "no road to the highway within 3 tiles", or a road nearby
   that does not reach the highway; you can still zone them (and pay for them), but nothing is built
   there until a connected road comes close; the tooltip also counts lots without power yet — nothing is
   built anywhere before a power plant feeds the roads. Industrial zoning also shades the homes and shops
   its factories will pollute at the stage the density allows (see 8). While a zone tool is active, pick the
   **density** above the toolbar (or step it with `-` and `=`): low lets buildings reach stage 1,
   medium stage 2, high stage 3 and 2×2 merges; denser zoning costs more per tile. Each button shows its
   price and stage, and a power or water mark where those stages need them. The **density brush**
   (`5`) repaints the density of zoned lots, built or not: buildings stay as they are, one
   above the new limit simply stops growing (the tooltip says how many). A 2×2 building changes only as
   a whole — click it, or include all four tiles; tiles of one only partly covered stay red and the
   building is outlined.
3. Start the clock (`Space`, or 1x / 2x / 3x in the top bar; a game day passes 4, 10 or 30 times a
   second, so at 3x a month takes about a second). **New City**, **Save / Load** and **Controls** pause the
   clock while they are open and give the speed back when they close; the Budget and Services panels and
   City issues do not — the city runs on beside them so you can watch a funding change work (press
   `Space` to think).
   Builders arrive when there is demand (bars in the bottom-left corner): homes want jobs, jobs want
   workers, shops want customers. A bar's tooltip names the main reason; **click a bar** to see why
   that zone's demand is what it is. The demand panel lists the parts of its target — jobs against
   workers (homes), shoppers against shops, buyers against industry (residents and trade over the
   highway), the tax rate in effect, how attractive homes are, a power or water shortage, the cap of a
   town without power, the ±100 limit — each with its figures, shows where demand is heading (at
   each month's end it moves halfway to that target) and says what to do about the biggest part,
   with a button for it (a zone tool, a power plant, the budget, the desirability map). The R / C / I
   tabs or another bar switch the zone; the same bar, `×` or `Esc` close it. It and the Budget or
   Services panel take turns.
4. Build a **power plant** (`P`) and a **water pump** (`U`) by a connected road. Power and water
   travel along the road network. Nothing is built without power, and without water a building stays at
   stage 1 (SimCity 4). A building that loses what its stage needs is abandoned or drops a stage after
   **6 months** without power or water and after **2 months** without a road. Keep the coal plant away
   from homes: its smoke reaches 16 tiles.
5. Buildings grow through 3 stages (houses → apartments → towers, workshops → factories). An empty lot
   is built on only at **desirability 50** or more. Four stage-3 neighbours with strong demand and high
   desirability can merge into a 2×2 landmark. Desirability starts at 50 and follows SimCity 4's factors
   for the zone: air pollution (homes mind it most, industry hardly), crime, street waste, education and
   health of the district (homes), parks (homes up to +24, shops up to +20), highway noise (homes),
   customers nearby (shops) and the highway nearby (industry). Air comes from power plants, industry,
   waste plants and a little from homes and shops; trees and parks clean it.
6. **Budget** sets the residential, commercial and industrial tax rates (0–20 %, 9 % to start and
   neutral). Income follows the rate at once; demand reads the highest rate of the last 90 days, so a
   raise bites at once and a cut helps only after three months. Below 9 % a zone's demand gains up to
   a third more, above it loses up to three and a half times as much (at 20 %) — above ~12 % growth
   stops fast. Roads, plants, pumps and public buildings cost upkeep every month. Running out of money
   does not end the game, but you cannot build until the balance is positive again. The panel's tabs:
   - **Overview** — taxes and the month statement: the operating result (taxes minus upkeep and
     interest) apart from loan money, building costs and loan repayments; this month shows what is
     booked so far and, in italics, what the end of the month would book.
   - **Funding** — police, fire, education, health, parks and waste, 0–100 % in steps of 5. While you
     drag a slider it shows the upkeep and capacity the department will have; at 0 % its buildings stop
     but still cost a fifth of their upkeep. Funding is free to change, also in debt.
   - **Loan** — loans of $5,000–$200,000 (steps of $5,000), up to 10 at once and $2,000,000 owed,
     each repaid over 120 months at 8.5 % a year in equal payments ($123 a month per $10,000): the
     payment, the total cost and the schedule are shown before you press *Take loan*; with loans
     running, the tab lists them and the schedule of all of them together.
   - **Forecast** — a conditional 12-month forecast (no growth, current taxes and funding, the exact
     loan payments) and the month funds would go below zero.
   - **History** — charts and a table of up to 120 closed months.
7. **Services** (top bar) shows each city service — need, people served, capacity, load and why the
   rest is not served (out of reach, over capacity, buildings that do not work, no road) — plus waste
   (made a month, recycling, incineration and landfill intake, landfill room, waste on the street) and
   the lift that parks give nearby homes and shops. Every card has **Build** (its building tool with
   its map; the panel closes so the whole map is yours), **Show map** (the map beside the panel, which
   stays open) and **Funding** (the budget on Funding, in the panel's place).

   Budget and Services open as a **panel at the right edge**, under the top bar — one at a time; the top
   bar button opens it in place of the other one and closes it when pressed again. Nothing dims or
   covers the middle of the map: the clock runs, the open map and the markers change as you move a
   slider, and the camera, clicks on the map (inspecting a building) and the tools work as usual. On a
   window 1600 px wide or wider the notifications, City issues and the inspector stand left of the
   panel; on a narrower one they would cover the middle of the map, so City issues (or the notification
   log) take the top of the panel's column, the inspector its bottom, and the panel the height between
   them (toasts still show left of the panel, at the top). The first steps checklist steps aside until
   the panel closes. Keys go where you last clicked: in the panel they move its sliders and
   tabs and pick no tool; after a click on the map they are the game's again. `Esc` closes the panel from
   anywhere — before City issues or the notification log, so a budget opened from a fix closes first.
8. **Public buildings** come in three toolbar groups, each with a palette above the toolbar while it
   is in use: **Parks** (`K`: small park, plaza) lift nearby homes and shops; **Services** (`E`: police
   station, fire station, school, hospital) serve the residents within their radius up to their
   capacity; **Waste** (`B`: landfill, recycling center, incinerator) takes the city's waste. The key
   picks the kind of its group you used last (the first one at the start); pressed again, the next
   kind — or click a kind in the palette. Picking a building tool opens the map of what it builds —
   power for a plant, water for a pump, a service's coverage for its station, parks, waste (and road
   access for roads) — and leaving the tool closes it again; a map you opened yourself stays as it is.
   At the cursor the tooltip shows the price, the upkeep at the current funding, the monthly result
   with it (last month's taxes minus upkeep and interest, red when it goes below zero), what the
   building can do and how far it reaches (a dashed frame), and warns —
   without blocking — if it would stand idle: no road to the highway within 3 tiles, no spare power or
   water, its department funded at 0 %. Service buildings take 45–60 days to build. Prices and upkeep
   are in the table below.
   - **What it will do around it.** A **power plant** or a **waste plant** shows its smoke before you
     buy it: a charcoal shade over the tiles around it where homes and shops would lose desirability
     (darker where they lose more; homes in it are veiled), and the tooltip says *Pollutes 9 homes, 5
     shops and 12 empty lots nearby: up to -20 desirability* — the building's own air added to today's,
     as the next month's update will count it (a waste plant pollutes only while it works). Far from
     homes the smoke is still drawn, and no line comes. Industrial zoning shows the same for the
     industry it will grow (at the highest stage its density allows), a landfill its nuisance within 3
     tiles. A **school or clinic** says how many more pupils or patients it would serve — *Would
     treat 149 more patients*, "of 230 in its reach without health care now" when its places or nearer
     ones leave some short; *Everyone within 24 tiles already has health care* when it would add
     nothing. A **police station** says in how many homes its strength would cut crime — *Would cut
     crime in 34 homes (812 residents) by up to 21* — with the crime of every home it reaches counted
     with and without it. A **fire station** says how many buildings would have more of their fires put
     out — *Would put out more fires in 201 buildings (2,580 people): up to +95%, 76 of them newly in fire
     cover* — at its strength on that spot (80 % without a road).
     The number is the city's service allocation now with the building added, finished and working at
     today's funding — exact for the city as it is, people elsewhere that a relieved station can now take
     included ("Once it works:" when it lacks a road, power or water). A **park** or **plaza** says how
     many home and shop lots it would lift and by how much at most; lots that already get the most parks
     give (+24 homes, +20 shops) are counted apart.
   - **Building over zoned land and houses.** Parks, public buildings, plants and pumps go straight onto
     zoned lots: the empty lots (and an empty landfill tile) under them lose their zone as part of the
     placement, free — the tooltip says *Clears the zone of 3 lots* — and an Undo brings the zones back.
     Homes, shops and factories in the way are never demolished by a plain click: the footprint is red
     (cross-hatched, over the buildings) and the tooltip says *3 buildings in the way: hold Shift to
     replace them (+$30 to demolish)*. Hold **Shift** and the preview turns into a replacement — the
     buildings to go are marked magenta, the price includes their demolition (what the bulldozer
     charges) and the tooltip says how many residents lose their homes and how many jobs go; a Shift
     click places it. A replacement cannot be undone. Roads, the highway, public buildings, plants and
     pumps stay obstacles — bulldoze those yourself — and so does a landfill that still holds waste. So
     the fix *Build a fire station* in City issues can put the station right inside a district out of
     reach.
   - **How services work.** Police and fire have no places (proto-3): each station gives a *strength* —
     200 at the centre of a police station, fading to nothing 24 tiles away; 200 at the centre of a fire
     station, falling to 50 at 24 tiles and nothing beyond — and the strengths of stations add up; they
     work without power or water and police without a road (a marker shows what they lack); a fire
     station without a road gives 80 % of its strength and radius. Crime is bred by homes (less
     with better education, more with unemployment) and carried by the shops and factories among them;
     police prevents up to half of it, all it can from strength 100. Schools and clinics (proto-3, SimCity 4
     numbers) have places for the homes whose centre lies within their radius of their own centre, nearest
     first: a primary school teaches 500 pupils within 24 tiles (about one resident in five is a pupil), a
     clinic treats 500 patients within 24 (one resident in eight is a patient). A building out of reach of
     every school or clinic is *out of reach* — spare places elsewhere do not help it; one in reach of
     those whose places are taken is *over capacity*, and nobody is served twice. Like police and fire,
     schools and clinics work without a road, power and water (a marker shows what they lack); only
     construction and 0 % funding stop them. Their funding sets the places (50 % funding, half the places;
     above 100 % barely more) and the reach of their buses or ambulances (50 %, half the radius); for police
     and fire it sets half the strength and radius. A school's or clinic's *grade* (the inspector and the
     services window) is its places for the pupils or patients who want them, 5 of 5 when everyone has one;
     overcrowded schools and clinics may go on strike. Police lowers crime, fire stations put
     out fires, schools raise education slowly (years) and clinics raise health faster (months);
     crime, poor education and health and street waste lower a district's desirability, low crime and
     good education and health raise it. Shortage penalties start at 1,000 residents and reach full
     strength at 5,000, so a small town needs no services yet.
   - **Local fires** (an option of **New**), from the first month. Every building has a *flammability*
     0–255: small homes and shops 45, larger ones 40 and 35, factories 80 and 70, a building without
     water a quarter more, an abandoned one half more, street waste more still; the Smoke Detectors
     ordinance takes off 5 %. Where 40 or more tiles of flammability 54+ lie within 8 tiles a *hotspot*
     forms (an industrial district, a block of small homes without water): a fire there 7 % a month at
     40 tiles up to 25 % at 100. Every home, shop and factory may also catch fire by chance, likelier the
     more flammable it is. At most three fires a month. In a fire station's reach a fire goes out with a
     chance that grows with the strength there (about half at the edge of a station, 95 % from strength
     100); beyond every station the building burns out and stands abandoned until you clear it. There is
     no fire spread and no trucks to send. The inspector shows a building's flammability and its
     hotspot.
   - **Waste.** Homes, shops and factories make waste every month (factories the most). A building
     with a road to the highway has it collected; what the city cannot take piles up in the street
     next to it, and more than 4 units a building lower desirability and health and raise fire risk.
     Collection goes, in this order, to **recycling centers** (only new waste: at most 40 % of the
     month's waste, up to 250 units each), **incinerators** (500 units each; they pollute while they
     burn) and **landfills**; incinerators and landfills also take the old backlog, which is how a city
     recovers after an overload. **Landfills** are dragged as rectangles; every tile needs a road
     connected to the highway within 3 tiles (tiles without one show yellow and the tooltip counts
     them), holds 2,500 units and takes up to 50 a month. A tile decomposes 1.5 % of what it holds a
     month, so a working landfill fills up; in a month it takes no waste (no road, waste funding at
     0 %, or the city's waste goes to other tiles first) it loses at least 25 units. A landfill is a
     nuisance to homes and shops within 3 tiles, and the fuller it is, the more it pollutes. A landfill
     that still holds waste cannot be bulldozed, dezoned, rezoned, paved or built over — no tool gets
     around it; once its waste has decomposed (a full tile takes about eight game years after it stops
     taking waste) the zone can be removed.
9. Things go wrong? **Overlays** (bottom left, `O` cycles them) show road access, power, water,
   air pollution (SimCity 4's scale: a coal plant puts 200 on its footprint), desirability and zone density, and — in the second row — the city maps: **parks** (the
   lift they give each lot), **police**, **fire**, **schools** and **hospitals**, and **waste**. A
   service map has two views, switched in its legend: *Coverage* shows what each building really gets —
   served in full, in reach but with no places left, out of reach, only stopped buildings in reach, no
   road — never just the radius (police and fire have no places: their *Coverage* is the strength of
   their field on every tile, on a scale); *Result* shows the value the service moves (crime, fire risk,
   education, health, 0–100). The waste map shows street waste above the harmless 4 units a building
   and how full each landfill tile is. Every legend names its unit. The maps read without telling red
   from green: teal is good, amber is short (connected or in reach, but not enough), vermilion is
   missing — and every state where nothing serves a building (no road in reach, out of reach, only
   stopped buildings in reach, no road) or a public building is stopped is also **striped**, on the map
   and on its legend swatch. Scales run from vermilion through yellow to teal-blue. On a window 720 px
   high or less the overlays panel is one **Maps** button showing the map that is on: it opens the
   twelve maps, named, beside it (from the keyboard too: `Enter` opens it on the current map, `Esc`
   closes it); a legend taller than the room under the top bar scrolls instead of covering it.
   **Inspect** (`Q`) a tile: the info panel answers *"Why isn't it growing?"* with a checklist of
   everything the next step needs — *Stage 2 needs all of these*: a road to the highway, power, water
   (from stage 2), a density that allows the stage, demand, desirability and age, each ticked or crossed
   with its numbers (a merge into 2×2 needs four stage-3 neighbours in a square; an empty lot needs a
   road, power, demand and desirability 50). Every cross must go, and the list runs in the order to fix
   them: a low-density house in a town without a water pump shows water crossed first, then the
   density. A building losing its stage says so above the list; with nothing crossed it shows the
   monthly chance. The panel also shows the lot's density and the stage it allows. For a home or a workplace it lists each service (served, no places left, out of
   reach…; muted, with a note, while a missing service costs nothing yet — below 1,000 residents),
   crime, fire risk, education and health (now → where they are heading) and its street waste;
   *Why this value?* breaks desirability down into every term, with service penalties marked by the
   share they count at (small towns pay less). The checklist comes
   right after what stands on the tile; **Services**, **Indicators** and **Power, water and land** fold
   below it under a one-line gist (*All served*, *Crime 6 · fire risk 13*, *Desirability 67* or *No
   power or water*): open on a window 900 px tall or taller, folded on a shorter one until you open
   them, and they stay as you left them for every tile you inspect. A checklist with nothing crossed
   folds the same way to one line, *Stage 3: all 7 conditions met*. A public building shows
   whether it works and why not, its funding, capacity, how much of the need in its reach it serves —
   and how much of the rest other buildings of the service serve and how much is left without a place —
   and its upkeep; a park, how much it adds to the lots around it; a landfill tile, how much it holds,
   what it takes and decomposes a month, and when its zone can be removed.
   A pin over a public building says it does not work (no road, power, water or funding) or is
   overloaded; a landfill fills up visibly, uncollected waste piles up by the houses.
10. **City issues** (the warning icon in the top bar, with a count) lists the causes holding the city
   back — a service with no places left, out of reach or not built yet, buildings stopped for lack of
   road, power, water or funding, homes and workplaces without power or water (or whose growth waits
   for it), power plants and pumps that do not work (no road, a pump without power), waste with nowhere
   to go or landfill tiles without a road, full landfills, density limits (only for buildings whose next
   stage already has power and water — the others are listed under power or water first: build the
   plant, then raise the density), a coming deficit — the
   most urgent first (warnings, then notes), within that the most residents and jobs affected first.
   Service gaps of a town that does not pay for them yet (below 1,000 residents) are folded into
   *Not needed yet* at the end. *Show* flies the camera to the worst place
   and inspects it; the action button picks the right tool (with the matching map) or opens the budget
   on Funding. While you build a fix, the list folds into a small *Fixing* bar at the top right that
   follows that cause: after each building it shows the new count of residents and jobs (and what it
   was), or *Resolved* once the cause is gone; *Show* there flies the camera to the worst place left
   without dropping the tool. Leave the tool (`Esc` or a right click) or press *Back to City issues*
   and the list comes back scrolled where you left it, the cause marked *Your last fix* — or
   *Resolved* where it stood, with the next cause right below. Closing the list ends the fix.
11. **Bulldoze** (`X`) removes roads, trees and buildings (the zone stays; the highway cannot be
   demolished). **Dezone** (`4`) clears zoning from empty lots and empty landfill.

Notifications (top right, and the bell for the log) point at problems as they appear; click one to
fly the camera there. Most have a fix button — build a road, a power plant, a landfill, the station of
a service short of places, open the budget or its funding — that picks the tool and its map at the
place. A newer notice of the same cause replaces its toast. Changes of the city — a service running out of places, buildings stopping, waste
piling up, landfills filling, high crime or fire risk, a deficit ahead, a fire, funds back above zero,
the loan repaid — are announced once per cause (not once per house), not
repeated while they last unless they double, and their end is summed up in one "Back to normal". **Graphics** (sliders icon) switches between High (sun shadows) and Low quality
and toggles a tilt-shift "miniature" look.

![The demo city with a service map in its Coverage view (a proto-2 screenshot of the fire map, from before fire became a field in proto-3: teal — served, striped vermilion — out of reach of any station, amber — in reach but no places left; pins mark public buildings that are overloaded or stopped) and the City issues panel listing the causes with Show and Build buttons](docs-assets/screenshot-city-issues.jpg)

## Prices and upkeep

Proto-3 is moving the economy to SimCity 4's numbers (`specs/proto-3/`): the buildings below already have
SC4 sizes, prices, upkeep and demolition prices, the city starts with $100,000, and the services, parks,
power and waste still work by the proto-2 rules until their proto-3 tasks rewrite them. The toolbar places
one kind per tool for now; the other kinds of the catalog (police post and headquarters, fire headquarters,
secondary school, medical center, six more parks, wind, gas and oil plants, the water tower) come with the
proto-3 palettes. Upkeep is per month at 100 % funding; a department's funding scales the upkeep and the
capacity of its buildings (at 0 % they stop and cost 20 %). A home, shop or factory costs $10 a tile per
stage to bulldoze ($5 a tile once abandoned) — also when a building placed with `Shift` replaces it. The
tooltip always shows the exact price before you pay.

| What | Price | Upkeep / month | Demolition | Does |
|---|---|---|---|---|
| Road | $10 a tile | $2 a tile | $5 | Connects lots (within 3 tiles) to the highway |
| Zoning low / medium / high | $5 / $10 / $20 a tile | — | — | Lots grow up to stage 1 / 2 / 3 and 2×2 |
| Coal power plant (4×4) | $10,000 | $250 | $450 | 500 power along connected roads |
| Water pump | $1,400 | $350 | $100 | 250 water; needs 1 power |
| Small park | $40 | $5 | $10 | Homes +50 and shops +30 next to it, fading out at 15 tiles; cleans the air |
| Plaza (2×2) | $210 | $25 | $20 | Homes +25 fading out at 25 tiles, shops +60 at 15 |
| Police station (3×2) | $250 | $125 | $20 | Strength 200 at its centre, fading out at 24 tiles; needs no road, power or water |
| Fire station (1×2) | $250 | $125 | $20 | Strength 200 at its centre, 50 at 24 tiles; needs no power or water, 80 % without a road |
| Primary school (2×2) | $300 | $400 | $30 | 500 pupils within 24 tiles of its centre; needs no road, power or water |
| Clinic (2×2) | $400 | $400 | $40 | 500 patients (one in 8 residents) within 24 tiles of its centre; needs no road, power or water |
| Landfill | $40 a tile | $4 a tile | — | Holds 2,500 units, takes 50 a month |
| Recycling center (3×2) | $5,000 | $350 | $450 | Up to 250 units of new waste a month |
| Waste-to-energy plant (4×4) | $25,000 | $1,000 | $2,250 | Burns 500 units a month; pollutes |
| Loan | $5,000–$200,000 in steps of $5,000 | $123 per $10,000 | — | up to 10 loans and $2,000,000 owed; 120 months at 8.5 % a year, equal monthly payments |

All parks together add at most +24 to a home lot and +20 to a shop lot, scaled by parks funding (below
60 % they look run down); industry gets nothing. Taxes bring
$7 a resident, $8.50 a shop job and $7 a factory job a month at 100 % in the smallest buildings and up
to 30 % less in the largest; at the starting 9 % that is about $0.44–0.77 a month each.

## Controls

| Input | Action |
|---|---|
| Left mouse | Use the tool (click, or drag) |
| Right / middle mouse drag | Pan the camera |
| Right click (without moving) | Cancel the drag; otherwise back to Inspect (the selection stays) |
| Mouse wheel | Zoom to the cursor |
| Click a demand bar | Why that zone's demand is what it is (the demand panel; the same bar again closes it) |
| `W` `A` `S` `D` / arrow keys | Pan the camera |
| `Space` | Pause / resume (at the last speed) |
| `[` / `]` | Slower / faster |
| `Esc` | Close the demand panel, the Budget or Services panel, City issues or the notification log (in that order) if one is open; otherwise cancel the drag, then back to Inspect (after a City issues fix the list comes back) |
| `Q` | Inspect |
| `R` | Road |
| `1` / `2` / `3` | Residential / commercial / industrial zone |
| `4` | Dezone |
| `5` | Density brush |
| `-` / `=` (also numpad `-` / `+`) | Lower / higher zone density (while a zone tool or the density brush is active) |
| `X` | Bulldoze |
| `P` | Coal power plant |
| `U` | Water pump |
| `K` | Parks: small park, plaza (the kind used last; again: the next one) |
| `E` | Services: police station, fire station, school, hospital (the kind used last; again: the next one) |
| `B` | Waste: landfill, recycling center, incinerator (the kind used last; again: the next one) |
| `Shift` + click with a building tool | Replace the homes, shops and factories in the way (their demolition is added to the price; see *Building over zoned land and houses*) |
| `G` | Grid on/off (always on while building) |
| `O` | Cycle map overlays (12 maps; the legend switches a service map between coverage and result; on a short window the **Maps** button lists them by name) |
| `F3` | Performance overlay |
| `?` or `F1` (or the `?` button in the top bar) | Controls: every mouse action and key, the build tools from the toolbar, **Show first steps** (pauses the clock) |
| `Ctrl+Z` (`⌘Z` on a Mac), or **Undo** left of the toolbar | Undo the last build action — road, zone, landfill, density, building — with its full price back, until the month ends (see below) |
| `Ctrl+S` (`⌘S` on a Mac) | Quick save: the city to its own save right away, without a window or a pause (see *Saves*) |

Dragging: a **road** follows an L-shaped path from where you pressed to the cursor, along the longer
axis first (`Shift` swaps the bend); **zones, the density brush, landfills, dezoning and bulldozing**
take a rectangle; **plants, pumps, parks and public buildings** follow the cursor and a click places
them (with `Shift` held, over the homes and shops in the way: magenta tiles are demolished). While you drag, the tooltip shows the cost and the tile count; green tiles change, red cross-hatched tiles
are where the action is impossible, and the tooltip says why; yellow tiles change and are paid for too, but
will stand idle as things are (zone lots and landfill tiles with no connected road within 3 tiles).
Hovering, previewing and cancelling never cost anything; without enough money you can still pick any
tool, but the paid action is refused with the reason.

**Undo.** After a build action an **Undo** button appears left of the toolbar, with the money it gives
back (`+$5,000`); `Ctrl+Z` (`⌘Z` on a Mac) does the same, except while you type in a field, while the
keys are in the Budget or Services panel, or while a dialog is open. It takes back the latest road, zoning, landfill, density change or building — the tiles get their
zones, density and trees back — and refunds exactly what the action cost; press again for the one
before it (up to 20). Its tooltip says what, where, how much and until when. An undo is possible only
while the month in which you built is still running (the month's end bills upkeep and counts the
building in the city, so a plant cannot work for free), and only while the map still shows what the
action did: once a house has started on the zoned lots, a building has appeared within 3 tiles of the
new road, or the building was bulldozed, the button reads *can't* and its tooltip says why — and the
older actions below it wait. Bulldozing and dezoning cannot be undone, nor can a building that replaced
houses with `Shift` (its button reads *can't — buildings were demolished*), nor tax, funding and loan
changes. While paused there is no hurry; at 3x a month passes in about a second.

## Saves

- **`npm run dev`**: saves are JSON files in `./saves/` of the project (written by a Vite middleware;
  the folder is not in git).
- **Static build** (`npm run build`, `npm run preview`, any web host): saves live in the browser's
  IndexedDB.
- **Save / Load** in the top bar: save under a name, load, delete, **Export** a city to a
  `.citysave.json` file and **Import** one back — files move between the dev server and the static
  build.
- **Quick save**: `Ctrl+S` (`⌘S` on a Mac) saves the city as it is, without a window and without pausing;
  a note under the top bar says where: *Saved “Demo City” as demo-city*. It writes over the city's own
  save — the one you loaded it from or last saved it as — and otherwise uses a save named after the city,
  if that one is free or holds this same city (not further on in game time); else `demo-city-2`, `-3`…
  It never writes over another city's save of the same name, the autosave or a previous city. Save / Load
  starts its name field at that save (*Ctrl+S quick-saves here*). If the save fails (the dev server is
  down, the browser storage is full), the note says why and stays, with a **Save / Load** button — the
  city stays in play, untouched. The key is the browser's own while you type in a field or a dialog is
  open. There is no quick load: use Load in Save / Load, which says first what happens to the current city.
- **Autosave**: once every 12 game months and when you leave or hide the tab (at most every 30 s, only
  if you played since). Opening the game without URL parameters continues the autosave.
- **Previous cities**: a city with unsaved progress (played since it was last saved, loaded or imported,
  or kept only in the autosave) is never replaced without a copy. Before **New**, **Load** or **Import**
  replaces it, the game keeps it in Save / Load as a **Previous city** — below the autosave, the newest three;
  a fourth takes the place of the oldest, and the dialog names that one before you confirm. Load or
  delete them like any save (`previous-1`…`previous-3` are reserved names); loading one while your
  current city needs keeping swaps the two, so no other previous city is lost. The New City and
  Save / Load dialogs say what happens to the current city. If the copy cannot be written, the city is
  not replaced: the dialog says why and offers to replace it anyway.
- The format is versioned (`city-builder-save` v3, since the SimCity 4 catalog of proto-3). While the
  game is in active development old saves are not kept: a save of an older version (the first
  prototype's v1, proto-2's v2) does not load — Save / Load marks it "Saved by an older version" and
  offers only to delete it. A built-up 64×64 city is about 160–220 KB.

## URL parameters

| Parameter | Effect |
|---|---|
| `?seed=42`, `?size=32\|64\|128` | Start a new city with this seed / map size (instead of the autosave; once you play it, the old autosave moves to the previous cities before it is written over — `?load=` too) |
| `?load=<name>` | Load a save by name; `?load=fixture:<name>` loads a city from `fixtures/saves/` (e.g. `fixture:demo-64`) |
| `?speed=0..3` | Initial speed (0 = paused) |
| `?autosave=0` | Never write the autosave from this tab — nor previous cities: New / Load / Import keep no copy (Save and quick save still write: you ask for them) |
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
  HUD buttons — and read the game state through `window.__city`. They run as a returning player whose
  browser closed the First steps checklist long ago (`storageState` in `playwright.config.ts`); tests of
  the checklist and of the HUD layout use `NEW_PLAYER` from `tests/e2e/helpers.ts`.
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
  outage, a park, low density) and writes `targets.md`, `targets.json` and monthly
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
src/persistence/  save format, file and IndexedDB stores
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
in the game, the balance is tuned, the performance pass and the end-to-end regression are done, and the
acceptance table A01–A22 is in `specs/proto-2/tasks/P2-15-acceptance.md` (two points still wait for the
owner: a frame-rate check on the target machine class and a human playtest).

## Known limitations

- Prototype scope: no individual citizens or cars, traffic, public transport, disasters (only small
  local fires), terrain or water on the map, weather, day and night, power lines or pipes, mobile
  devices, mods. Services reach by radius, not by travel time.
- Alerts about changes of the city remember what they announced only for the open session: after a
  load the city as it is becomes the baseline, and what was already wrong shows in City issues, not as
  a toast.
- Pacing and economy: services, their upkeep and the loan take a large share of the taxes, so the
  operating result of a grown city is a modest surplus, not a pile of money; at 3x a month passes in
  about a second, and a reasonably played 64×64 city reaches 5,000 residents in roughly 6–7 game years
  — under two minutes of running at 3x; the rest of a session is the time spent paused, deciding. The
  numbers are tuned against an autoplayer; so far the game has had an agent's playtest through the
  browser, not a human one.
- A landfill tile decomposes 1.5 % of its contents a month, so a full tile still takes about 37 units a
  month: a landfill much bigger than the city's waste settles part-full instead of filling to the brim.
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

## QA maintenance

`test:e2e`, `perf`, `shots`, `bench` and `verify` share a checkout-wide QA lease; competing
runs fail before starting. Builds still use their fixed output directories. Selected
failure diagnostics can be protected with `.qa-keep.json` outside the overwritten outputs.
`npm run clean:local` previews eligible cleanup; `--apply` removes it while preserving
protected dependencies and current work. See [QA maintenance](docs/qa-maintenance.md) for
scoped cleanup, completed-task outputs and explicit stale-owner recovery.
