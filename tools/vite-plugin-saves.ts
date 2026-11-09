// Dev saves on disk (D-03): `npm run dev` serves `/__saves` from `./saves/*.json` and the read-only
// fixtures from `fixtures/saves/*.json`; `npm run build` copies the fixtures to `dist/fixtures/` (the
// static game loads `?load=fixture:<name>` from there and keeps its own saves in IndexedDB).
//
//   GET    /__saves/                list of saves (SaveMeta[])
//   GET    /__saves/<name>          one save
//   PUT    /__saves/<name>          write a save (JSON body ≤ 5 MB, atomically: temp file + rename)
//   DELETE /__saves/<name>          delete a save
//   GET    /__saves/fixtures/<name> a fixture
//
// The request logic is `handleSavesRequest` — plain async code over a folder, tested without a server.

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { isSlotName, MAX_SAVE_BYTES, saveMetaOf, type SaveMeta } from '../src/persistence/slots.ts';

export const SAVES_ROUTE = '/__saves';
/** Folder of dev saves (relative to the project root); e2e points it elsewhere (playwright.config.ts). */
export const SAVES_DIR_ENV = 'CITY_SAVES_DIR';

export interface SavesDirs {
  saves: string;
  fixtures: string;
}

export interface SavesRequest {
  method: string;
  /** Path below `/__saves`, without the query: `/`, `/my-city`, `/fixtures/demo-64`. */
  path: string;
  body?: string;
}

export interface SavesResponse {
  status: number;
  /** JSON text. */
  body: string;
}

const json = (status: number, data: unknown): SavesResponse => ({ status, body: JSON.stringify(data) });
const fail = (status: number, error: string, message: string): SavesResponse => json(status, { error, message });

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

let tmpCounter = 0;

async function listSaves(dir: string): Promise<SaveMeta[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const slots = names.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter(isSlotName).sort();
  return Promise.all(
    slots.map(async (name) => {
      const text = await readFile(join(dir, `${name}.json`), 'utf8');
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
      return saveMetaOf(name, data, Buffer.byteLength(text));
    }),
  );
}

async function readJsonFile(file: string, what: string): Promise<SavesResponse> {
  try {
    return { status: 200, body: await readFile(file, 'utf8') };
  } catch (error) {
    if (isMissing(error)) return fail(404, 'not_found', `No ${what}`);
    throw error;
  }
}

/** Writes through a temp file and a rename, so a crash never leaves half a save behind. */
async function writeAtomically(dir: string, name: string, text: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${name}.${process.pid}.${++tmpCounter}.tmp`);
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, join(dir, `${name}.json`));
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

function checkSaveBody(body: string | undefined): string | SavesResponse {
  if (body === undefined || body.length === 0) return fail(400, 'invalid_body', 'Empty body');
  if (Buffer.byteLength(body) > MAX_SAVE_BYTES) return fail(413, 'too_large', `A save is at most ${MAX_SAVE_BYTES} bytes`);
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return fail(400, 'invalid_json', 'The body is not JSON');
  }
  if ((data as { format?: unknown } | null)?.format !== 'city-builder-save') {
    return fail(400, 'not_a_save', 'The body is not a City Builder save');
  }
  return body;
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Handles one `/__saves` request against the folders. Unexpected I/O errors reject. */
export async function handleSavesRequest(req: SavesRequest, dirs: SavesDirs): Promise<SavesResponse> {
  const method = req.method.toUpperCase();
  const segments = req.path.split('/').filter((s, i) => i > 0 || s !== '');
  if (segments.length === 0 || (segments.length === 1 && segments[0] === '')) {
    return method === 'GET' ? json(200, await listSaves(dirs.saves)) : fail(405, 'method_not_allowed', 'GET only');
  }
  const isFixture = segments.length === 2 && segments[0] === 'fixtures';
  const raw = isFixture ? segments[1]! : segments.length === 1 ? segments[0]! : null;
  const name = raw === null ? null : decodeSegment(raw);
  if (!isSlotName(name)) return fail(400, 'invalid_name', 'Save names are 1–64 characters of a-z, 0-9, _ and -');

  if (isFixture) {
    if (method !== 'GET') return fail(405, 'method_not_allowed', 'Fixtures are read-only');
    return readJsonFile(join(dirs.fixtures, `${name}.json`), `fixture "${name}"`);
  }
  const file = join(dirs.saves, `${name}.json`);
  switch (method) {
    case 'GET':
      return readJsonFile(file, `save "${name}"`);
    case 'PUT': {
      const body = checkSaveBody(req.body);
      if (typeof body !== 'string') return body;
      await writeAtomically(dirs.saves, name, body);
      return json(200, saveMetaOf(name, JSON.parse(body), Buffer.byteLength(body)));
    }
    case 'DELETE':
      try {
        await rm(file);
        return { status: 204, body: '' };
      } catch (error) {
        if (isMissing(error)) return fail(404, 'not_found', `No save "${name}"`);
        throw error;
      }
    default:
      return fail(405, 'method_not_allowed', 'GET, PUT or DELETE');
  }
}

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolveBody, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > limit) {
      reject(new BodyTooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new BodyTooLarge());
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, response: SavesResponse): void {
  res.statusCode = response.status;
  res.setHeader('Cache-Control', 'no-store');
  if (response.body !== '') res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(response.body);
}

async function serve(req: IncomingMessage, res: ServerResponse, dirs: SavesDirs): Promise<void> {
  try {
    const method = req.method ?? 'GET';
    // No URL normalisation: `/../x` must reach the handler as it is and be refused there.
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const body = method.toUpperCase() === 'PUT' ? await readBody(req, MAX_SAVE_BYTES) : undefined;
    send(res, await handleSavesRequest({ method, path, ...(body === undefined ? {} : { body }) }, dirs));
  } catch (error) {
    if (error instanceof BodyTooLarge) send(res, fail(413, 'too_large', `A save is at most ${MAX_SAVE_BYTES} bytes`));
    else send(res, fail(500, 'storage', error instanceof Error ? error.message : String(error)));
  }
}

export interface SavesPluginOptions {
  /** Default: `$CITY_SAVES_DIR` or `saves`, relative to the project root. */
  savesDir?: string;
  /** Default: `fixtures/saves`. */
  fixturesDir?: string;
}

export function savesPlugin(options: SavesPluginOptions = {}): Plugin {
  let dirs: SavesDirs = { saves: resolve('saves'), fixtures: resolve('fixtures/saves') };
  return {
    name: 'city-builder-saves',
    configResolved(config) {
      dirs = {
        saves: resolve(config.root, options.savesDir ?? process.env[SAVES_DIR_ENV] ?? 'saves'),
        fixtures: resolve(config.root, options.fixturesDir ?? 'fixtures/saves'),
      };
    },
    configureServer(server) {
      server.middlewares.use(SAVES_ROUTE, (req, res) => void serve(req, res, dirs));
    },
    // Build: fixtures next to the game, `fixtures/<name>.json` (store.ts `fixtureUrl`).
    async generateBundle() {
      let files: string[];
      try {
        files = await readdir(dirs.fixtures);
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
      for (const file of files.filter((f) => f.endsWith('.json') && isSlotName(f.slice(0, -5))).sort()) {
        this.emitFile({ type: 'asset', fileName: `fixtures/${file}`, source: await readFile(join(dirs.fixtures, file)) });
      }
    },
  };
}
