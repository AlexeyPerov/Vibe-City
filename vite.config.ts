/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { configDefaults } from 'vitest/config';
import { savesPlugin } from './tools/vite-plugin-saves.ts';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

// Ports are deliberately not Vite's defaults (5173/4173): other Vite projects on this machine
// use those. Dev falls back to the next free port; e2e pins its own port (playwright.config.ts).
export default defineConfig({
  plugins: [svelte(), savesPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  // Multi-page entries.
  input: {
    main: 'index.html',
    gallery: 'gallery.html',
  },
  server: {
    host: '127.0.0.1',
    port: 5280,
  },
  preview: {
    host: '127.0.0.1',
    port: 4280,
  },
  build: {
    target: 'es2022',
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tools/**/*.test.ts'],
    // The balance targets of the first prototype and of proto-2 are historical since proto-3 brought the
    // SimCity 4 catalog (DECISIONS proto-3 P3-D11; their results: GAME_DESIGN proto-2 §9). P3-15 replaces
    // them with the proto-3 targets. They still run on request: `HISTORICAL=1 npm test -- tools/balance`.
    exclude: [
      ...configDefaults.exclude,
      ...(process.env.HISTORICAL ? [] : ['tools/balance.scenario.test.ts', 'tools/balance-proto2.scenario.test.ts']),
    ],
  },
});
