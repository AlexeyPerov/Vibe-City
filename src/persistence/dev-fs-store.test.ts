// DevFsStore against the real middleware handler over a temporary folder: the browser side and the
// server side of dev saves agree, without starting a server.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import { createNewGame } from '../core/state.ts';
import { handleSavesRequest, type SavesDirs } from '../../tools/vite-plugin-saves.ts';
import { DevFsStore } from './dev-fs-store.ts';
import { isSaveError } from './errors.ts';
import { deserialize, serialize } from './format.ts';
import { grownTown } from './test-cities.ts';

let root: string;
let dirs: SavesDirs;
const requests: { url: string; keepalive: boolean }[] = [];

/** `fetch` that answers `/__saves/*` with the handler, like the dev server does. */
const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  requests.push({ url, keepalive: init?.keepalive ?? false });
  if (!url.startsWith('/__saves')) return new Response(null, { status: 404 });
  const body = typeof init?.body === 'string' ? init.body : undefined;
  const res = await handleSavesRequest(
    { method: init?.method ?? 'GET', path: url.slice('/__saves'.length), ...(body === undefined ? {} : { body }) },
    dirs,
  );
  return new Response(res.status === 204 ? null : res.body, { status: res.status });
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'city-devfs-'));
  dirs = { saves: join(root, 'saves'), fixtures: join(root, 'fixtures') };
  requests.length = 0;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isSaveError(error) ? error.code : error).toBe(code);
}

describe('DevFsStore', () => {
  it('saves readable JSON files, lists, loads bit for bit, removes', async () => {
    const store = new DevFsStore({ fetch: fakeFetch });
    expect(store.kind).toBe('files');
    expect(await store.list()).toEqual([]);
    const state = grownTown(200);
    await store.save('town', serialize(state, '2026-11-09T12:00:00.000Z'));
    const text = await readFile(join(dirs.saves, 'town.json'), 'utf8');
    expect(text.split('\n').length).toBeGreaterThan(50); // pretty-printed
    expect(JSON.parse(text)).toMatchObject({ format: 'city-builder-save', name: 'Savefield' });

    const [meta] = await store.list();
    expect(meta).toMatchObject({ name: 'town', city: 'Savefield', savedAt: '2026-11-09T12:00:00.000Z', broken: false });
    expect(meta!.summary).toMatchObject({ tick: 200, funds: state.economy.funds });
    expect(hashState(deserialize(await store.load('town')))).toBe(hashState(state));

    await store.remove('town');
    expect(await store.list()).toEqual([]);
    await expectCode(store.load('town'), 'not_found');
    await expectCode(store.remove('town'), 'not_found');
  });

  it('small saves go as keepalive requests (they survive the tab closing), big ones as normal requests', async () => {
    const store = new DevFsStore({ fetch: fakeFetch });
    await store.save('small', serialize(createNewGame({ seed: 1, size: 32 }), 'x'));
    expect(requests.at(-1)).toEqual({ url: '/__saves/small', keepalive: true });
    await store.save('big', serialize(grownTown(1), 'x')); // 64×64 layers alone are ~90 KB
    expect(requests.at(-1)).toEqual({ url: '/__saves/big', keepalive: false });
  });

  it('refuses bad names before any request; a dead server is a storage error', async () => {
    const store = new DevFsStore({ fetch: fakeFetch });
    await expectCode(store.load('../etc'), 'invalid_name');
    await expectCode(store.save('A B', serialize(grownTown(1), 'x')), 'invalid_name');
    expect(requests).toEqual([]);
    const down = new DevFsStore({
      fetch: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    await expectCode(down.list(), 'storage');
  });
});
