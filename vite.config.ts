/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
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
  },
});
