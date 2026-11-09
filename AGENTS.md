# City Builder — заметки для агентов

Браузерный 3D изометрический city builder (прототип): Babylon.js 9 + Svelte 5 + Vite 8 + TypeScript (strict), один npm-пакет, без бэкенда.

## С чего начинать

План, архитектура, геймдизайн, решения, журнал и задачи `T00`–`T20` лежат в `specs/first-proto/`. Папка `specs/` **не хранится в git** (D-01): она есть только в основной копии репозитория.

1. Прочитай `specs/first-proto/README.md` — там порядок работы над задачей, Definition of Done и правила параллельной работы.
2. Затем `PLAN.md`, `ARCHITECTURE.md`, нужные разделы `GAME_DESIGN.md`, последние записи `JOURNAL.md`, свой файл задачи.
3. В git worktree `specs/` нет — сделай симлинк:
   ```bash
   ln -s /Users/alexeyperov/Projects/City-Builder/specs specs
   ```

## Команды

| Команда | Что делает |
|---|---|
| `npm run dev` | Dev-сервер: http://127.0.0.1:5280 (занят — Vite возьмёт следующий свободный) |
| `npm run build` / `npm run preview` | Статическая сборка в `dist/` и её просмотр на http://127.0.0.1:4280 |
| `npm run check` | `svelte-check` по всему `tsconfig.json` (`.ts` и `.svelte`), предупреждения = ошибки |
| `npm test` | Vitest: `src/**/*.test.ts`, `tools/**/*.test.ts` |
| `npm run test:e2e` | Playwright, сам поднимает dev-сервер на порту 5299 (`E2E_PORT` переопределяет) |
| `npm run verify` | `check` + `test` + `build` — обязательно зелёный перед сдачей задачи |
| `npm run bench` | Бенчмарк симуляции в Node (64/128/256), PASS/FAIL по PLAN §6; `--json` — отчёт в `test-results/bench/` |
| `npm run perf` | FPS и кадры в Chromium с окном (свой dev-сервер на 5297, `--build` — сборка), отчёт в `test-results/perf/` |

Перед первым `test:e2e`: `npx playwright install chromium` (без него скрипт сразу скажет, что делать).

Порты специально не стандартные для Vite (5173/4173 заняты другими проектами на этой машине, D-24). В соседнем worktree запускай e2e с другим `E2E_PORT`, иначе `reuseExistingServer` подхватит чужой сервер.

## Git

- **Не создавай отдельную ветку под свою задачу**, если пользователь явно не попросил. Вся работа — всегда в текущей ветке: коммить прямо в неё, не переключайся на другие ветки.
- **Не создавай git worktree** без явного запроса пользователя — работай в текущей копии репозитория.

## Правила кода

- `src/core/**` — чистый TypeScript: **без DOM, Babylon.js и Svelte**, без `Math.random`/`Date.now`/`performance.now` (детерминизм, D-15).
- Относительные импорты — с расширением `.ts` (`import { x } from './x.ts'`): так `node tools/*.ts` работает без сборки (D-21). Только стираемый синтаксис TS (`erasableSyntaxOnly`): без `enum`, `namespace`, parameter properties.
- Новая зависимость — только с записью причины в `specs/first-proto/DECISIONS.md` (D-22).
- Код, идентификаторы, комментарии и UI — на английском; документация в `specs/` — на русском.
- Unit-тесты рядом с кодом: `foo.ts` → `foo.test.ts`.

## Документация библиотек

Версии свежие — не полагайся на память об API:
- Babylon.js, Vite, Vitest, Playwright — через MCP `context7`;
- Svelte 5 — через MCP `svelte` (`get-documentation`), каждый компонент прогоняй через `svelte-autofixer`.

Проверять игру глазами — MCP `playwright` или `chrome-devtools` (консоль должна быть чистой).
