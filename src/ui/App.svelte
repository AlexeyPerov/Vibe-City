<script lang="ts">
  import type { UiBridge } from '../game/ui-bridge.ts';
  import { versionLabel } from '../version.ts';
  import Hud from './Hud.svelte';
  import type { HudContext } from './session-context.ts';
  import './styles/theme.css';

  /** Both are absent when the renderer could not start (no WebGL 2): there is no game to show then. */
  let { bridge = null, tools = null }: { bridge?: UiBridge | null; tools?: HudContext['tools'] | null } = $props();

  const label = versionLabel(__APP_VERSION__, import.meta.env.DEV);
</script>

{#if bridge && tools}<Hud {bridge} {tools} />{/if}
<div class="version" data-testid="version">{label}</div>

<style>
  .version {
    position: absolute;
    right: 8px;
    bottom: 6px;
    font:
      11px/1.2 system-ui,
      sans-serif;
    color: rgb(16 24 32 / 0.5);
    text-shadow: 0 1px 0 rgb(255 255 255 / 0.3);
    user-select: none;
  }
</style>
