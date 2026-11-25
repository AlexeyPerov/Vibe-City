# Saves and URL parameters

## Where saves live

- **`npm run dev`**: saves are JSON files in `./saves/` of the project, written by a Vite middleware.
  The folder is not in git.
- **Static build** (`npm run build`, `npm run preview`, any web host): saves live in the browser's
  IndexedDB.

**Save / Load** in the top bar lets you:
- save under a name, load and delete saves;
- **Export** a city to a `.citysave.json` file and **Import** it back.

Exported files move between the dev server and the static build.

## Quick save and autosave

- **Quick save** (`Ctrl+S` / `⌘S`) saves the city at once, without a window and without pausing. It
  writes over the city's own save: the one you loaded it from or last saved it as. Otherwise it uses a
  save named after the city, if that one is free or holds the same city; failing that, `name-2`,
  `name-3`… It never writes over another city's save, the autosave or a previous city.
- **Autosave** runs once every 12 game months, and when you leave or hide the tab (at most every 30 s,
  only if you played since the last one). Opening the game without URL parameters continues the
  autosave.
- **Previous cities**: a city with unsaved progress is never replaced without a copy. Before **New**,
  **Load** or **Import** replaces it, the game keeps it in Save / Load as a *Previous city*. It keeps the
  three newest (`previous-1`…`previous-3`).

## Format

Saves have a version number (`city-builder-save` v3). While the game is in active development, old save
versions are not supported. An older save doesn't load: Save / Load marks it "Saved by an older version"
and offers only to delete it. A built-up 64×64 city takes about 160–220 KB.

## URL parameters

| Parameter | Effect |
|---|---|
| `?seed=42`, `?size=32\|64\|128` | Start a new city with this seed or map size instead of the autosave |
| `?load=<name>` | Load a save by name |
| `?load=fixture:<name>` | Load a city from `fixtures/saves/`, e.g. `fixture:demo-64` |
| `?speed=0..3` | Initial speed (0 = paused) |
| `?autosave=0` | Never write the autosave or previous cities from this tab |
| `?quality=low\|high` | Graphics quality for this page only |
| `?shadows=0` | Same as `?quality=low` |
| `?debug=1` | Performance overlay; in the static build also the `window.__city` debug API (always there in dev) |

Try `http://127.0.0.1:5280/?load=fixture:demo-64` for a grown city of about 23,000 people.
