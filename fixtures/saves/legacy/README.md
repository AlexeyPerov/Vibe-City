# Golden v1 saves

Immutable cities in the first-prototype save format (`format: city-builder-save`, `version: 1`), kept to
test the one v1 → v2 migration (P2-07, `src/persistence/v1-to-v2.ts`). The game writes version 2 since P2-07.

**Never re-save, regenerate or reformat these files.** They are byte copies made at commit `3f1d656`
(T20 balance, before proto-2 changed the writer, P2-00). New fixtures go to `fixtures/saves/`; P2-12
regenerates those, not these. The game does not serve this folder (`?load=fixture:` and the static
build only see `fixtures/saves/*.json`); tests read the files directly and the e2e can import them as files.

| File | Copy of | City | SHA-256 of the file | State hash (T20 code) |
|---|---|---|---|---|
| `golden-v1.json` | `fixtures/saves/demo-64.json` | "Demo City", 64×64, seed 4, Jan 1 2009 (tick 3240, a month boundary): 777 buildings of every zone and stage, 2×2 R/C/I, 5 power plants, 4 water pumps, ~10 200 residents, funds 226 407 | `6de37498a73360cd96157e0c45aad6b6082623ce050d95b6d4733761b19147fa` | `7c3ff984b4fbfa60` |
| `golden-v1-midmonth.json` | `fixtures/saves/e2e-town-32.json` | "Fixture Falls", 32×32, seed 2026, Feb 11 2001 (tick 400, mid-month): 120 buildings, ~580 residents, funds 8 512 | `a9a06fe22d6216c578942f77909e2b24733ba1fa37208e0f92c91e7d74ffcf5f` | `75d24eb8f8d3727e` |

Recipes, as they were run to make the originals (see `fixtures/saves/README.md` at that commit):

```bash
npm run sim -- --strategy reasonable --seed 4 --years 9 --name "Demo City" --save fixtures/saves/demo-64.json
```

`golden-v1-midmonth.json` is the scripted town of `fixtures/saves/README.md` ("Recreating
`e2e-town-32.json`"), 400 days of growth.

The state hash is `hashState` of the loaded city as the T20 code computed it. Loading migrates the file
to v2: the density layer (`high` on R/C/I), neutral proto-2 building fields and state parts, legacy budget
rows without a cash flow, a ledger that opens with the file's funds, and the 24-month adaptation from the
start of the month (`golden-v1`: ticks 3240–3960, `golden-v1-midmonth`: 390–1110). The full hash of a
loaded golden city therefore differs (`2a917ab75f346609`, `3884ef2266a1d866`);
`hashState(v1Projection(state))` (`src/core/v1-projection.ts`) still equals the value above — the
migration kept the buildings, money, date and RNG. `tools/fixtures.test.ts` checks the file hash, the
version, the v1 projection hash and the adaptation; `src/persistence/v1-to-v2.test.ts` checks the rest.
