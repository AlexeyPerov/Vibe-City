# Diagnostics

How to find out why a city is stuck: maps, the inspector, City issues and notifications.

![The demo city with the clinics map, amber where clinics have no places left, and the City issues panel listing causes with Show and Build buttons](images/screenshot-city-issues.jpg)

## Maps

**Overlays** (bottom left, `O` cycles them) show:
- road access, power, water, air pollution, desirability and zone density;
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
- A small **night-blue badge** with a struck-out bolt marks every home, shop or factory left without
  power, in a rolling blackout or with no plant at all. Civic buildings show their red pin instead.
- Working coal, oil and gas plants and the waste-to-energy plant **smoke**: coal heavy and dark, oil
  grey, gas thin and pale.
- When parks funding drops below 60 %, every park looks **run-down**: dry grass, worn ground and litter.

## Inspector

**Inspect** (`Q`, or a right click) a tile. For a home, shop or factory, the panel answers *"Why isn't it
growing?"* with a checklist of everything the next step needs:
- a road to the highway;
- power, and water from stage 2;
- a density that allows the stage;
- demand, desirability and age.

Each condition is ticked or crossed, with its numbers. The list runs in the order to fix things. When
nothing is crossed, it shows the monthly chance to grow.

Below the checklist, foldable sections show:
- each service (served, no places left, out of reach…);
- crime, fire risk, education and health (now → where they are heading);
- street waste;
- *Why this value?*, which breaks desirability down into every term.

For other tiles the panel shows:
- **a public building**: whether it works and why not, its funding, its capacity, how much of the need
  in its reach it serves, and its upkeep;
- **a park**: how much it adds to the lots around it;
- **a landfill tile**: how much it holds and when its zone can be removed.

A pin over a public building means it does not work (no road, power, water or funding) or is
overloaded.

## City issues

**City issues** (the warning icon in the top bar, with a count) lists the causes holding the city back.
Warnings come first, then notes; within each, the causes that affect the most residents and jobs come
first.

The list covers:
- a service with no places left, out of reach or not built yet;
- buildings stopped for lack of a road, power, water or funding;
- power plants and pumps that do not work (no road, no power for a pump, a plant at 0 % funding);
- waste with nowhere to go;
- full landfills;
- density limits;
- a coming deficit.

*Show* flies the camera to the worst place and inspects it. The action button picks the right tool
(with its map) or opens the budget.

While you build a fix, the list folds into a small *Fixing* bar. After each building, the bar shows the
new count of residents and jobs affected, or *Resolved* once the cause is gone. Leave the tool or press
*Back to City issues* to see the whole list again.

## Notifications

Notifications appear at the top right; the bell opens the log. Click one to fly the camera there. Most
notifications have a fix button that picks the tool and its map.

Changes in the city are announced once per cause, not once per house. Examples: a service running out
of places, buildings stopping, waste piling up, a fire, a deficit ahead. The month's end also reports a
department going on strike and back to work, a fire hotspot, a rolling blackout and a loan paid off. They are not repeated while they
last unless the number doubles, and their end is summed up in one "Back to normal".

Notifications remember what they have announced only for the open session. After a load, what was
already wrong shows in City issues, not as a notification.
