<script lang="ts">
  import type { Speed } from '../../game/loop.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';

  const { bridge, snapshot } = getHud();

  const speed = $derived(snapshot.current.speed);
  const RUNNING: readonly Speed[] = [1, 2, 3];
</script>

<div class="speed" role="group" aria-label={en.speed.group} data-tip={en.speed.hotkeys}>
  <button
    type="button"
    class={['hud-button', { active: speed === 0 }]}
    aria-label={speed === 0 ? en.speed.resume : en.speed.pause}
    aria-pressed={speed === 0}
    data-testid="speed-0"
    onclick={() => bridge.togglePause()}
  >
    <Icon name="pause" size={16} />
  </button>
  {#each RUNNING as s (s)}
    <button
      type="button"
      class={['hud-button', { active: speed === s }]}
      aria-label={`${en.speed.speeds[s]} (${s}x)`}
      aria-pressed={speed === s}
      data-testid={`speed-${s}`}
      onclick={() => bridge.setSpeed(s)}
    >
      <span class="arrows" aria-hidden="true">
        {#each { length: s }, i (i)}<Icon name="play" size={11} />{/each}
      </span>
    </button>
  {/each}
</div>

<style>
  .speed {
    display: flex;
    gap: 2px;
  }

  .hud-button {
    min-width: 30px;
    padding: 0 6px;
    color: var(--hud-muted);
  }

  .arrows {
    display: flex;
    margin-inline: -2px;
  }

  .arrows :global(.icon + .icon) {
    margin-left: -5px;
  }

  .active {
    background: var(--hud-pressed);
    color: var(--hud-accent);
  }
</style>
