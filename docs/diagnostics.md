# Diagnostics

How to find out why a city is stuck: maps, the inspector, City issues and notifications.

![The demo city with the clinics map, amber where clinics have no places left, and the City issues panel listing causes with Show and Build buttons](images/screenshot-city-issues.jpg)

## Maps

**Overlays** (bottom left, `O` cycles them) show:
- road access, power, water, the Underground view (pipes and what they water), air pollution, water pollution,
  desirability and zone density;
- in the second row, the city maps: parks, police, fire, schools, health and waste.

A service map has two views, switched in its legend (the fire map has three):

- **Coverage** shows what each building really gets: served in full, in reach but with no places
  left, out of reach, only stopped buildings in reach, or no road. For police and fire it shows the
  strength of their field on every tile.
- **Hazard** (fire map only) shows how easily each building burns, on the 0–255 flammability scale:
  homes and shops a pale straw, hot buildings (54 and up) amber to plum. The **hotspots** are striped
  discs, each with its monthly fire chance in the legend. The view stays chosen: the other service maps
  show their coverage meanwhile.
- **Result** shows the value the service changes: crime, fire risk, education or health, each on a
  0–100 scale.

Air pollution uses the scale of the plants: a coal plant's own tiles are 200.

The **water pollution** map is signed: blue where a water treatment plant has cleaned the ground water (down to
−300 on its own tiles), untinted at 0, then yellow through vermilion to plum up to 512 — the level at which a water
pump or tower stops. Pumps, towers and treatment plants show as working or stopped.

The power map shows power grids: a tile is teal where a grid with a working plant reaches it with power to
spare (4 tiles from a plant, a power line, a building or a zone), amber where such a grid reaches it but has
nothing to spare for it (a rolling blackout or no spare power), and vermilion where no powered grid reaches
it — a district without a line to a plant is vermilion all over. The water map reads the same way for pipes: teal
watered, amber piped but dry (the network is short or has no working pump), vermilion with no pipe within 6 tiles.

The waste map shows street waste above the harmless 4 units per building, and how full each landfill
tile is. Every legend names its unit.

The maps don't rely on telling red from green. Teal is good, amber is short, and vermilion is missing.
Wherever nothing serves a building, and over fire hotspots, the map and its legend swatch are also **striped**. On a window
720 px high or less, the overlays panel becomes one **Maps** button.

## Signs over buildings

- A **pin** stands over a civic building that does not work, or that works without something:
  - red with a road, a bolt or a drop: no road, power or water;
  - a grey crossed-out coin: unfunded;
  - an amber **!**: overloaded;
  - a violet **picket sign**: its department is **on strike** and works at 20 %.
- Plants and water buildings carry pins of their own: a dark rust pin with a cracked plate when one is
  nearly worn out (under 10 % condition), a teal pin with a muddy drop over a pump or tower in water too
  polluted to pump, a pale blue pin with a cut pipe when a pipe beside a water building is broken, and the
  violet picket sign while the power or water department strikes.
- Plants and water buildings look their age: soot and rust once their condition is below 50 %, more below
  10 %. A plant that exploded is a scorched ruin; anything a sinkhole swallowed is a crater until you
  bulldoze it. An explosion, a power line spark and a burst pipe each show a short effect where they happen.
- Power lines stand on pylons with wires between them. On the **Underground** view the pipes are drawn
  with their joints, broken tiles red with a white cross, and water buildings outlined.
- A small **night-blue badge** with a struck-out bolt marks every home, shop or factory left without
  power, in a rolling blackout of its grid or in a grid with no working plant. Civic buildings show their red pin instead.
- Working coal, oil and gas plants and the waste-to-energy plant **smoke**: coal heavy and dark, oil
  grey, gas thin and pale.
- When parks funding drops below 60 %, every park looks **run-down**: dry grass, worn ground and litter.

## Inspector

**Inspect** (`Q`, or a right click to go back to it) and click a tile. For a home, shop or factory, the panel answers *"Why isn't it
growing?"* with a checklist of everything the next step needs:
- a road to the highway;
- power, and water from the stage its kind needs it (low- and medium-wealth homes, shops and offices 4, dirty
  industry and manufacturing 2, the high-wealth kinds and high tech from the start, farms never);
- a density that allows the stage;
- a lot not too steep for it;
- room for a lot: for a new building free tiles of its zone with a road along one side, for a growing one a
  larger lot around it (free tiles and lower buildings of its zone);
- the demand of its kind and desirability;
- the stage itself: opened by the city's population of its kind, and below its share of that kind's buildings.

Above the checklist the panel names what threatens the building now: a stage it can no longer keep, demand so low
that buildings are abandoned, or a lot so unattractive that it is under 30 % full (it is then abandoned once three
months old).

Each condition is ticked or crossed, with its numbers. The list runs in the order to fix things. When
nothing is crossed, it shows the monthly chance to grow.

Below the checklist, foldable sections show:
- each service (served, no places left, out of reach…); police and fire as the strength of their field
  on the building and the share of crime or fires it stops;
- crime, fire risk, flammability, education and health (now → where they are heading);
- *Why this crime?*: for a home, the criminality its education gives, what unemployment adds and the
  ordinances; for a shop or factory, the homes around it; then the share the police strength prevents;
- *Why this flammability?*: its kind and stage, street waste, no water, abandonment and the ordinances;
- a fire hotspot it stands in, and whether a fire station reaches it;
- street waste;
- *Why this value?*, which breaks desirability down into every term.

A building cut off by a rolling blackout says so in the checklist (*Dark this month*), with the months
left before it loses its stage.

Every tile also shows its **networks**: the power grid it belongs to (what its plants make and what it uses),
the water network that waters it and how far its pipes are, a pipe or power line on the tile — and, for a lot or
a building without power or water, why: *a power line of 7 tiles would connect it*, *8 tiles from the nearest
pipe (water reaches 6)*, *dark this month: a rolling blackout*, *the pumps cover 84 % of use*, *a broken pipe cuts
it off*. The growth checklist says the same in its power and water lines.

For other tiles the panel shows:
- **a public building**: whether it works and why not, its funding, its capacity, how much of the need
  in its reach it serves, and its upkeep; police, fire, schools, health and power plants have their own
  funding sliders here, and the strike of their department in words;
- **a power plant or water building**: its output now and at 100 %, and its **condition** — the share of its
  life left, the years left at today's load and funding, and what age has done to its output and upkeep;
  a ruin says it exploded and how to replace it;
- **a power plant or water building** also shows its grid or network and the load on it, how many years of life it
  ages a year at that load and funding, how much more its upkeep costs for its age, what it would make as new,
  a strike of its department, the polluted water that stops a pump, and — for a ruin, a plant at its end or below
  10 % — what bulldozing it and building a new one cost;
- **a park**: how much it adds to the lots around it;
- **a landfill tile**: how much it holds and when its zone can be removed.

A pin over a public building means it does not work (no road, power, water or funding) or is
overloaded.

## City issues

**City issues** (the warning icon in the top bar, with a count) lists the causes holding the city back.
Warnings come first, then notes; within each, the causes that affect the most residents and jobs come
first.

The list covers:
- a department **on strike**: its buildings, the people it serves and why it struck (funding below 100 %
  for police and fire, too few places for schools and health);
- a **fire hotspot without fire cover**: the buildings in it that no fire station reaches;
- homes and workplaces **without police strength** or fire cover, homes counted first; when the
  department is underfunded or on strike, its funding is offered as a fix too;
- a service with no places left (schools and health), out of reach or not built yet;
- buildings stopped for lack of a road, power, water or funding;
- a **rolling blackout** (a grid's plants make less power than it uses), or buildings without power or water
  (a grid with no working plant: connect it with a power line);
- districts **out of a power grid** — a powered grid exists but none reaches within 4 tiles: *Show* flies to the
  gap and the fix picks the power line tool; buildings **out of reach of the pipes** (the nearest pipe's
  distance); a **shrunk water radius** (the share of use the pumps cover, the fix a pump); pumps stopped by
  **polluted water** (the fix a water treatment plant); a **broken pipe** cutting buildings off (raise water
  funding above 90 % or relay it);
- power plants and pumps that do not work (no road, no power for a pump, a plant at 0 % funding, worn out,
  standing in polluted water);
- waste with nowhere to go;
- full landfills;
- density limits;
- a coming deficit, or **loan payments the budget cannot carry** (the forecast goes below zero only
  because of them).

*Show* flies the camera to the worst place and inspects it — for a strike, one of the department's
buildings, with its funding and strike. The action button picks the right tool with its map (a fire
station opens the fire map on its *Hazard* view for a hotspot) or opens the budget on its tab (Funding
for a strike, Loans for unaffordable loans).

While you build a fix, the list folds into a small *Fixing* bar. After each building, the bar shows the
new count of residents and jobs affected, or *Resolved* once the cause is gone. Leave the tool or press
*Back to City issues* to see the whole list again.

## Notifications

Notifications appear at the top right; the bell opens the log. Click one to fly the camera there. Most
notifications have a fix button that picks the tool and its map.

Changes in the city are announced once per cause, not once per house. Examples: a service running out
of places, buildings stopping, waste piling up, a fire, a deficit ahead. The month's end also reports a
department going on strike and back to work, a rolling blackout, a loan paid off, a plant or water building
at 25 % and 10 % condition, and one at the end of its life — exploded or stopped, with the bulldozer as its fix;
power lines that sparked, pipes that burst (and what their sinkholes wrecked) and pipes repaired — with
Funding as the fix. A **new fire
hotspot** is announced when it appears, not again while it lasts or when it comes back to the same place
within six months. Other causes are not repeated while they last unless the number doubles, and their end
is summed up in one "Back to normal".

One cause is one toast: a newer notice replaces the older one — a strike that ended replaces the strike
that started, a rolling blackout the "Buildings need power" hint. The fix buttons: Funding for a police or
fire strike, more schools or clinics for theirs, a fire station on the Hazard map for a hotspot, a power
plant for a blackout, the Loans tab when loan payments take funds below zero.

Notifications remember what they have announced only for the open session. After a load, what was
already wrong shows in City issues, not as a notification.
