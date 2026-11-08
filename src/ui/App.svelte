<script lang="ts">
  import type { ToolStateStore } from '../game/tools/index.ts';
  import { versionLabel } from '../version.ts';
  import ToolTooltip from './components/ToolTooltip.svelte';

  /** `tools` is absent when the renderer could not start (no WebGL 2). */
  let { tools = null }: { tools?: ToolStateStore | null } = $props();

  const label = versionLabel(__APP_VERSION__, import.meta.env.DEV);
</script>

{#if tools}<ToolTooltip {tools} />{/if}
<div class="version" data-testid="version">{label}</div>

<style>
  .version {
    position: absolute;
    right: 8px;
    bottom: 6px;
    font:
      12px/1.2 system-ui,
      sans-serif;
    color: rgb(255 255 255 / 0.7);
    text-shadow: 0 1px 2px rgb(0 0 0 / 0.6);
    user-select: none;
  }
</style>
