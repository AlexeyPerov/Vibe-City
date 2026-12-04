import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serialize, saveFileText } from '../src/persistence/format.ts';
import { grownTown } from '../src/persistence/test-cities.ts';
import { MAX_SAVE_BYTES, type SaveMeta } from '../src/persistence/slots.ts';
import { handleSavesRequest, type SavesDirs } from './vite-plugin-saves.ts';

let root: string;
let dirs: SavesDirs;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'city-saves-'));
  dirs = { saves: join(root, 'saves'), fixtures: join(root, 'fixtures') };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const request = (method: string, path: string, body?: string) =>
  handleSavesRequest({ method, path, ...(body === undefined ? {} : { body }) }, dirs);

const town = saveFileText(serialize(grownTown(60), '2026-11-09T12:00:00.000Z'));

describe('saves middleware handlers', () => {
  it('lists nothing before the folder exists, then CRUD on a save', async () => {
    expect(await request('GET', '/')).toEqual({ status: 200, body: '[]' });

    const put = await request('PUT', '/my-city', town);
    expect(put.status).toBe(200);
    const meta = JSON.parse(put.body) as SaveMeta;
    expect(meta).toMatchObject({ name: 'my-city', city: 'Savefield', broken: false, outdated: false, version: 5 });
    expect(meta.summary).toMatchObject({ tick: 60, mapWidth: 64, mapHeight: 64 });
    expect(await readFile(join(dirs.saves, 'my-city.json'), 'utf8')).toBe(town); // readable JSON as sent

    expect(await request('GET', '/my-city')).toEqual({ status: 200, body: town });
    const list = JSON.parse((await request('GET', '/')).body) as SaveMeta[];
    expect(list.map((m) => m.name)).toEqual(['my-city']);
    expect(list[0]!.bytes).toBe(Buffer.byteLength(town));

    expect((await request('PUT', '/my-city', town)).status).toBe(200); // overwrite
    expect(await request('DELETE', '/my-city')).toEqual({ status: 204, body: '' });
    expect((await request('GET', '/my-city')).status).toBe(404);
    expect((await request('DELETE', '/my-city')).status).toBe(404);
    expect(await readdir(dirs.saves)).toEqual([]); // no temp files left behind
  });

  it('refuses names that could leave the folder, empty or too long', async () => {
    for (const path of ['/../x', '/..', '/%2E%2E%2Fx', '/..%2Fx', '/a/b', '/x/', '/', '/UPPER', '/sp ace', `/${'a'.repeat(65)}`, '/%E0%A4%A']) {
      const put = await request('PUT', path, town);
      expect(put.status, path).toBe(path === '/' ? 405 : 400);
      if (path !== '/') expect(JSON.parse(put.body)).toMatchObject({ error: 'invalid_name' });
    }
    expect((await request('GET', '/fixtures/..%2F..%2Fetc')).status).toBe(400);
    expect((await request('PUT', `/${'a'.repeat(64)}`, town)).status).toBe(200);
    await expect(readdir(root)).resolves.toEqual(['saves']);
  });

  it('accepts only save bodies up to 5 MB', async () => {
    expect(JSON.parse((await request('PUT', '/x', '')).body)).toMatchObject({ error: 'invalid_body' });
    expect(JSON.parse((await request('PUT', '/x', '{nope')).body)).toMatchObject({ error: 'invalid_json' });
    expect(JSON.parse((await request('PUT', '/x', '{"format":"other"}')).body)).toMatchObject({ error: 'not_a_save' });
    const huge = JSON.stringify({ format: 'city-builder-save', pad: 'x'.repeat(MAX_SAVE_BYTES) });
    expect((await request('PUT', '/x', huge)).status).toBe(413);
    expect((await request('GET', '/')).body).toBe('[]');
  });

  it('lists broken files and other JSON as broken, ignores other files', async () => {
    await mkdir(dirs.saves, { recursive: true });
    await writeFile(join(dirs.saves, 'bad.json'), '{oops');
    await writeFile(join(dirs.saves, 'other.json'), '{"hello":1}');
    await writeFile(join(dirs.saves, 'Not A Slot.json'), town);
    await writeFile(join(dirs.saves, '.tmp.json.tmp'), town);
    await writeFile(join(dirs.saves, 'notes.txt'), 'x');
    const list = JSON.parse((await request('GET', '/')).body) as SaveMeta[];
    expect(list.map((m) => [m.name, m.broken])).toEqual([
      ['bad', true],
      ['other', true],
    ]);
  });

  it('serves fixtures read-only', async () => {
    await mkdir(dirs.fixtures, { recursive: true });
    await writeFile(join(dirs.fixtures, 'demo.json'), town);
    expect(await request('GET', '/fixtures/demo')).toEqual({ status: 200, body: town });
    expect((await request('GET', '/fixtures/none')).status).toBe(404);
    expect((await request('PUT', '/fixtures/demo', town)).status).toBe(405);
    expect((await request('DELETE', '/fixtures/demo')).status).toBe(405);
  });

  it('other methods are refused', async () => {
    expect((await request('POST', '/x', town)).status).toBe(405);
    expect((await request('DELETE', '/')).status).toBe(405);
  });
});
