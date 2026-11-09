# Save fixtures

Cities in the save format (`src/persistence/format.ts`, format `city-builder-save`, version 1) that tests,
demos and benchmarks load with `?load=fixture:<name>` or `__city.load('fixture:<name>')`.

- `npm run dev` serves them from this folder: `GET /__saves/fixtures/<name>` (`tools/vite-plugin-saves.ts`).
- `npm run build` copies them to `dist/fixtures/<name>.json`, so the static build loads them too.
- File names are slot names: `[a-z0-9_-]{1,64}.json`.

| File | What | Used by |
|---|---|---|
| `e2e-town-32.json` | "Fixture Falls": 32×32, seed 2026, a street grid west of the highway, R/C/I zones, a power plant and a water pump, 400 days of growth (Feb 11, 2001; ~100 buildings, 484 residents) | `tests/e2e/saves.spec.ts` |

T16 adds the demo and stress cities (`demo-64.json`, `stress-128.json`) and a console command that writes
them; until then fixtures are made in the browser.

## Recreating `e2e-town-32.json`

The simulation is deterministic: the same seed and commands give the same city (only `savedAt` and
`meta.createdAt` differ). Open `http://127.0.0.1:5280/?seed=2026&size=32&speed=0&autosave=0` under
`npm run dev` and run in the devtools console:

```js
const c = __city;
const road = (x0, y0, x1, y1) => {
  const path = [];
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let k = 0; k <= n; k++) path.push({ x: x0 + Math.sign(x1 - x0) * k, y: y0 + Math.sign(y1 - y0) * k });
  return { type: 'buildRoad', path };
};
for (const cmd of [
  { type: 'setCityName', name: 'Fixture Falls' },
  road(4, 4, 19, 4), road(4, 10, 19, 10), road(4, 16, 19, 16), road(4, 4, 4, 16), road(12, 4, 12, 16),
  { type: 'zone', rect: { x: 5, y: 5, w: 7, h: 5 }, zone: 'R' },
  { type: 'zone', rect: { x: 5, y: 11, w: 7, h: 5 }, zone: 'R' },
  { type: 'zone', rect: { x: 13, y: 5, w: 7, h: 5 }, zone: 'C' },
  { type: 'zone', rect: { x: 13, y: 11, w: 7, h: 5 }, zone: 'I' },
  { type: 'placeBuilding', kind: 'power_plant', x: 1, y: 5 },
  { type: 'placeBuilding', kind: 'water_pump', x: 2, y: 11 },
]) console.assert(c.dispatch(cmd).ok, cmd);
c.step(400);
await c.save('e2e-town-32');
```

then move `saves/e2e-town-32.json` here. `__city.hash()` of the city was `6d0c79448045c1ce` when the
fixture was made. After balance changes (T16) the same recipe grows a somewhat different town: that is
fine, the e2e test checks the name, the map size, the date and that the town is populated.

## When the format changes

A new save version comes with a migration (`src/persistence/migrations.ts`): fixtures keep loading
through it. Re-save them in the new version when convenient (load, then `__city.save(...)`).
