# Controls

Press `?` or `F1` in the game for the same list.

## Mouse and keys

| Input | Action |
|---|---|
| Left mouse | Use the tool (click or drag) |
| Right / middle mouse drag | Pan the camera |
| Right click (without moving) | Cancel the drag; otherwise back to Inspect |
| Mouse wheel | Zoom to the cursor |
| `W` `A` `S` `D` / arrow keys | Pan the camera |
| `Space` | Pause / resume |
| `[` / `]` | Slower / faster |
| `Esc` | Close the open panel; otherwise cancel the drag, then back to Inspect |
| `Q` | Inspect |
| `R` | Road |
| `1` / `2` / `3` | Residential / commercial / industrial zone |
| `4` | Dezone |
| `5` | Density brush |
| `-` / `=` | Lower / higher zone density (while a zone tool or the density brush is active) |
| `X` | Bulldoze (on the Underground view it takes out pipes only, $1 a tile) |
| `P` | Power: power line, wind turbine, gas, coal or oil power plant (again: the next kind) |
| `U` | Water: water pipe, water tower, water pump or water treatment plant (again: the next kind); the pipe tool shows the Underground view |
| `C` | Police: police post, police station or police headquarters (again: the next kind) |
| `F` | Fire: fire station or fire headquarters (again: the next kind) |
| `E` | Education: primary or secondary school (again: the next kind) |
| `H` | Health: clinic or medical center (again: the next kind) |
| `K` | Parks: eight kinds from a lawn to a large plaza (again: the next kind) |
| `B` | Waste: landfill, recycling center, waste-to-energy plant (again: the next kind) |
| `Shift` + click with a building tool | Replace the homes, shops and factories in the way |
| `G` | Grid on/off |
| `O` | Cycle map overlays |
| `F3` | Performance overlay |
| `?` / `F1` | Controls window |
| `Ctrl+Z` / `⌘Z` | Undo the last build action |
| `Ctrl+S` / `⌘S` | Quick save |
| Click a demand bar | Why that zone's demand is what it is |

Keys go to the game unless a field takes them. Typing into a text field (the city name, a loan amount)
is never a hotkey, and inside the Budget and Services panels the buttons and tabs keep their keys. A
funding or tax slider you have just dragged keeps only the arrow keys, `Home`, `End` and the page keys,
which move it; `Space`, `Esc`, the tool keys and `Ctrl+Z` still work.

## Dragging

How the tools respond to a drag:
- **Roads** follow an L-shaped path from where you pressed to the cursor. `Shift` swaps the bend.
- **Zones, the density brush, landfills, dezoning and bulldozing** take a rectangle.
- **Plants, pumps, parks and public buildings** follow the cursor, and a click places them.

While you drag, the tooltip shows the cost and the tile count. The tiles are coloured:
- **green** tiles change;
- **red** cross-hatched tiles can't change, and the tooltip says why;
- **yellow** tiles change and are paid for, but won't do anything yet (no connected road within
  3 tiles).

Hovering, previewing and cancelling never cost anything.

## Undo

After a build action, an **Undo** button appears left of the toolbar, showing the money it gives back.
`Ctrl+Z` / `⌘Z` does the same. Undo takes back the latest road, zoning, landfill, density change or
building and refunds exactly what it cost. Press it again to undo the action before that, up to 20 times.

You can undo an action only while the month you built it in is still running, and only while the map
still shows what the action did. Bulldozing, dezoning, replacing buildings with `Shift`, and changes to
taxes, funding or loans can't be undone.

## Graphics and window size

**Graphics** (the sliders icon) switches between High quality (sun shadows) and Low quality, and
toggles a tilt-shift "miniature" look.

On smaller windows the HUD gets compact so the map keeps the middle of the screen:
- up to 1260 px wide, top bar buttons show icons only;
- up to 720 px high, the overlays panel is a single **Maps** button;
- below 1600 px wide, City issues and the inspector stack into the side panel's column.
