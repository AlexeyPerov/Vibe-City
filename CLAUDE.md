# City Builder — заметки для агентов

Браузерный 3D изометрический city builder (прототип): Babylon.js 9 + Svelte 5 + Vite 8 + TypeScript (strict), один npm-пакет, без бэкенда.

Первый прототип (`specs/first-proto/`, задачи `T00`–`T20`) завершён и принят по 17 критериям (итог — `tasks/T20-readme-acceptance.md`, последняя запись `JOURNAL.md`). Для игроков и людей-разработчиков — [`README.md`](README.md) (EN): запуск, управление, сохранения, URL-параметры, скрипты.

## С чего начинать

**Proto-2:** начни с [`specs/proto-2/README.md`](specs/proto-2/README.md), затем прочитай его `PLAN.md`, `ARCHITECTURE.md`, нужные разделы `GAME_DESIGN.md`, `DECISIONS.md`, последние записи `JOURNAL.md` и файл задачи. Этот комплект и рабочий арт **хранятся в git** для передачи между сессиями. `P2-00` (фундамент: классификация, каталог, нейтральное хранилище, контракты, golden v1) и `P2-01` (плотность зон: лимит стадий и слияний, `zone` с density, `setZoneDensity`) и `P2-02` (парк и площадь: размещение, стройка, локальная привлекательность R/C) выполнены. Следующая — оставшаяся задача волны 1 `P2-03`. Эффекты остальных городских механик ещё не реализованы; выбор плотности инструментов зон в HUD сделан заранее из `P2-09` (переключатель над панелью, по умолчанию low, P2-D17), остальное `P2-09` — todo. Набор иконок v4 уже подключён к `Icon`.

**Первый прототип:** план и задачи `T00`–`T20` находятся в локальном архиве `specs/first-proto/`, который по-прежнему исключён из git (D-01). Если работа относится к нему, читай его README и документы в указанном там порядке. Для proto-2 локальный архив не обязателен: актуальная база — код, корневой README и комплект proto-2.

Если в другой копии нужен именно исторический архив, подключи только его, не заменяя отслеживаемую папку proto-2:
   ```bash
   mkdir -p specs
   ln -s /Users/alexeyperov/Projects/City-Builder/specs/first-proto specs/first-proto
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
- Новая зависимость — только с записью причины в `DECISIONS.md` текущего этапа: для proto-2 это `specs/proto-2/DECISIONS.md` (правило D-22).
- Код, идентификаторы, комментарии и UI — на английском; документация в `specs/` — на русском.
- Unit-тесты рядом с кодом: `foo.ts` → `foo.test.ts`.

## Документация библиотек

Версии свежие — не полагайся на память об API:
- Babylon.js, Vite, Vitest, Playwright — через MCP `context7`;
- Svelte 5 — через MCP `svelte` (`get-documentation`), каждый компонент прогоняй через `svelte-autofixer`.

Проверять игру глазами — MCP `playwright` или `chrome-devtools` (консоль должна быть чистой).
