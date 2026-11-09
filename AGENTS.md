# City Builder — заметки для агентов

Браузерный 3D изометрический city builder (прототип): Babylon.js 9 + Svelte 5 + Vite 8 + TypeScript (strict), один npm-пакет, без бэкенда.

Первый прототип (`specs/first-proto/`, задачи `T00`–`T20`) завершён и принят по 17 критериям (итог — `tasks/T20-readme-acceptance.md`, последняя запись `JOURNAL.md`). Для игроков и людей-разработчиков — [`README.md`](README.md) (EN): запуск, управление, сохранения, URL-параметры, скрипты.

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
| `npm run test:e2e` | Playwright, сам поднимает dev-сервер на 5299 (`E2E_PORT`) и свежую статическую сборку на 4299 (`E2E_PREVIEW_PORT`, D-44) |
| `npm run verify` | `check` + `test` + `build` — обязательно зелёный перед сдачей задачи |
| `npm run bench` | Бенчмарк симуляции в Node (64/128/256), PASS/FAIL по PLAN §6; `--json` — отчёт в `test-results/bench/` |
| `npm run perf` | FPS и кадры в Chromium с окном (свой dev-сервер на 5297, `--build` — сборка), отчёт в `test-results/perf/` |
| `npm run sim -- …` | Консольный прогон города автоигроком (`--strategy --seed --size --years --save …`, `tools/sim-cli.ts`) |
| `npm run shots` | Скриншоты демо-города в `test-results/shots/` (свой dev-сервер на 5298) |

Перед первым `test:e2e`: `npx playwright install chromium` (без него скрипт сразу скажет, что делать).

Порты специально не стандартные для Vite (5173/4173 заняты другими проектами на этой машине, D-24). В соседнем worktree запускай e2e с другими `E2E_PORT` и `E2E_PREVIEW_PORT`, иначе `reuseExistingServer` подхватит чужой dev-сервер, а сборка не поднимется на занятом порту. Не правь `src/` во время `test:e2e`: Vite перезагрузит открытые страницы, и тесты упадут.

## Проверка и отладка

- `window.__city` (debug API, ARCHITECTURE §10) есть в dev и в сборке с `?debug=1`: `getSnapshot`, `getTile`, `dispatch`, `step`, `tileToScreen`, `setCamera`, `hash`, `save`/`load`. В e2e — только чтобы прицелить мышь, промотать время и прочитать состояние; действия — мышью и кнопками HUD (`tests/e2e/helpers.ts`).
- E2E ждут условий, а не времени (D-44): headless Chromium рисует через SwiftShader, кадр под нагрузкой — до ~2 с. Тосты (6 с) и подсказка с причиной (1,5 с) живут реальное время; тост держится, пока указатель над стопкой тостов.
- Сохранения dev — `./saves/*.json` (вне git): после ручной проверки удаляй свои. Фикстуры — `fixtures/saves/` (`?load=fixture:<имя>`), рецепты и хеши — `fixtures/saves/README.md`; правка баланса (`src/core/config/balance.ts`) меняет города — пересоздай фикстуры и хеши (`tools/fixtures.test.ts` подскажет).
- FPS меряется только в браузере с окном (`npm run perf`), не в e2e (PLAN §6).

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
