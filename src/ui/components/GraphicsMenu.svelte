<script lang="ts">
  import { fromStore, readable } from 'svelte/store';
  import type { GraphicsQuality, GraphicsSettings } from '../../render/quality.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';

  // Graphics settings of this browser (T18): quality level and tilt-shift. A client setting kept in
  // localStorage by the renderer's GraphicsControl, not part of the game snapshot or of a save.

  const { bridge } = getHud();
  const graphics = bridge.graphics;
  const t = en.graphics;
  const QUALITIES: readonly GraphicsQuality[] = ['high', 'low'];

  const current = fromStore<GraphicsSettings | null>(graphics ?? readable(null));
  const settings = $derived(current.current);

  let open = $state(false);
  let root: HTMLElement | undefined = $state();

  function setQuality(quality: GraphicsQuality) {
    graphics?.set({ quality });
  }

  function toggleTiltShift() {
    if (settings) graphics?.set({ tiltShift: !settings.tiltShift });
  }

  /** A press anywhere else closes the menu. */
  function closeOutside(event: PointerEvent) {
    if (open && root && event.target instanceof Node && !root.contains(event.target)) open = false;
  }

  /**
   * Esc closes the open menu and only it: the side panel or City issues under it stay, and so does the
   * tool. Captured first (the top bar mounts before any panel), so the other Esc listeners never run.
   */
  function closeOnEscape(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape') return;
    event.stopImmediatePropagation();
    open = false;
  }
</script>

<svelte:window onpointerdown={closeOutside} onkeydowncapture={closeOnEscape} />

{#if graphics && settings}
  <div class="graphics" bind:this={root}>
    <button
      type="button"
      class={['hud-button', { active: open }]}
      aria-label={t.open}
      data-tip={t.open}
      aria-expanded={open}
      aria-controls="graphics-menu"
      data-testid="open-graphics"
      onclick={() => (open = !open)}
    >
      <Icon name="sliders" size={17} />
    </button>
    {#if open}
      <div class="menu hud-panel" id="graphics-menu" role="group" aria-label={t.title} data-testid="graphics-menu">
        <div class="title">{t.title}</div>
        <div class="row">
          <span class="label">{t.quality}</span>
          <div class="segmented" role="group" aria-label={t.quality}>
            {#each QUALITIES as quality (quality)}
              <button
                type="button"
                class={['hud-button', 'segment', { active: settings.quality === quality }]}
                aria-pressed={settings.quality === quality}
                data-testid={`graphics-${quality}`}
                onclick={() => setQuality(quality)}>{t.levels[quality]}</button
              >
            {/each}
          </div>
        </div>
        <p class="hint">{t.hints[settings.quality]}</p>
        <button
          type="button"
          class={['hud-button', 'toggle', { active: settings.tiltShift && settings.quality === 'high' }]}
          aria-pressed={settings.tiltShift}
          disabled={settings.quality === 'low'}
          data-testid="graphics-tilt-shift"
          onclick={toggleTiltShift}
        >
          <span class="check" aria-hidden="true"></span>{t.tiltShift}
        </button>
        <p class="hint">{settings.quality === 'low' ? t.tiltShiftLow : t.tiltShiftHint}</p>
      </div>
    {/if}
  </div>
{/if}

<style>
  .graphics {
    position: relative;
  }

  .hud-button.active {
    background: var(--hud-pressed);
  }

  .menu {
    position: absolute;
    top: calc(100% + 12px);
    right: -6px;
    z-index: 5;
    width: 236px;
    padding: 10px 12px 8px;
    box-sizing: border-box;
    background: var(--hud-panel-strong);
  }

  .title {
    margin-bottom: 8px;
    font-weight: 650;
    font-size: 13px;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .label {
    color: var(--hud-muted);
  }

  .segmented {
    display: flex;
    gap: 2px;
    padding: 2px;
    border-radius: var(--hud-radius-sm);
    background: rgb(0 0 0 / 0.25);
  }

  .segment {
    height: 26px;
    min-width: 52px;
  }

  .segment.active {
    background: var(--hud-active);
    color: #0d1620;
    font-weight: 600;
  }

  .hint {
    margin: 4px 0 8px;
    color: var(--hud-faint);
    font-size: 11.5px;
  }

  .toggle {
    justify-content: flex-start;
    width: 100%;
    padding: 0 6px;
  }

  .toggle:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .check {
    width: 14px;
    height: 14px;
    box-sizing: border-box;
    border: 2px solid var(--hud-muted);
    border-radius: 4px;
  }

  .toggle.active .check {
    border-color: var(--hud-active);
    background: var(--hud-active);
    box-shadow: inset 0 0 0 2px var(--hud-panel-strong);
  }
</style>
