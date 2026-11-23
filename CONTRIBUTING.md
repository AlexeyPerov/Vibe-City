# Contributing

Bug reports, ideas, documentation fixes and pull requests are welcome.

## Before you start

1. Search existing issues and pull requests before opening a new one.
2. Set up a local checkout with [Development](docs/development.md).
3. Read [Architecture](docs/architecture.md). The simulation in `src/core/` is pure, deterministic
   TypeScript, and tests enforce that.
4. Coding agents (and people who like rules in one place) follow [`AGENTS.md`](AGENTS.md).

## Issues

Use the issue forms. For a bug, include:

- the browser, operating system and GPU;
- whether it happened in `npm run dev` or in the static build;
- the seed and map size, or better, the city exported from **Save / Load** (`.citysave.json`);
- steps to reproduce, and the expected and actual behavior;
- console errors and screenshots.

For an idea, describe what you want to do in the game and why, not only how to implement it.

## Pull requests

Keep each pull request focused, and explain the problem and the approach. Before you ask for a review:

- `npm run verify` passes (`check` + `test` + `build`);
- `npm run test:e2e` passes when the change touches the HUD, input or rendering;
- behavior changes come with tests: unit tests next to the code, e2e tests that act like a player;
- if the change alters balance numbers, the fixtures in `fixtures/saves/` and their hashes are re-created
  (see [Development](docs/development.md#fixtures));
- the matching page in `docs/` is updated for anything a player or contributor would notice;
- code, comments and UI texts are in English.

Mechanics and numbers follow SimCity 4. When you add or change a number, say where it comes from, or
why it was tuned that way.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
