import { mount } from 'svelte';
import App from './ui/App.svelte';

const canvas = document.querySelector<HTMLCanvasElement>('canvas#game');
const uiRoot = document.querySelector<HTMLElement>('#ui');
if (!canvas || !uiRoot) {
  throw new Error('index.html must contain <canvas id="game"> and <div id="ui">');
}

// The Babylon renderer attaches to `canvas` in T02; for now only the Svelte overlay is mounted.
mount(App, { target: uiRoot });
