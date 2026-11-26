<script lang="ts">
  import { onDestroy } from 'svelte';
  import { isFieldKey, isUndoShortcut } from '../../game/input.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import { isMacPlatform, UNDO_FLASH_MS, undoButtonModel, undoFlash, type UndoFlash } from '../undo.ts';
  import Icon from './Icon.svelte';

  // The Undo button left of the toolbar and its shortcut, Ctrl+Z / ⌘Z (DECISIONS P2-D52). It shows while
  // the session has a build action to undo: what it reverses and the refund in its tooltip, or why it no
  // longer can. A press's result stays above it for a moment.

  const { bridge, snapshot } = getHud();
  const t = en.undo;
  const mac = isMacPlatform(typeof navigator === 'undefined' ? undefined : navigator);

  const view = $derived(snapshot.current.undo);
  const model = $derived(view ? undoButtonModel(view, snapshot.current.tick, mac) : null);

  let flash: UndoFlash | null = $state(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(timer));

  function press() {
    const outcome = bridge.undo();
    clearTimeout(timer);
    flash = undoFlash(snapshot.current.mapSize, outcome);
    timer = setTimeout(() => (flash = null), UNDO_FLASH_MS);
  }

  /** Ctrl+Z / ⌘Z: not while typing (a focused slider does not count), and not over a window (the city is not what the player looks at then). */
  function key(event: KeyboardEvent) {
    if (!isUndoShortcut(event) || event.repeat || isFieldKey(event.target, event)) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    press();
  }
</script>

<svelte:window onkeydown={key} />

{#if model || flash}
  <div class="undo">
    {#if flash}
      <div class={['flash', 'hud-panel', { bad: !flash.ok }]} role="status" data-testid="undo-flash">
        <span class="flash-text">{flash.text}</span>
        {#if flash.detail}<span class="flash-detail">{flash.detail}</span>{/if}
      </div>
    {/if}
    {#if model}
      <div class="hud-panel panel">
        <button
          type="button"
          class={['hud-button', 'press', { blocked: model.blocked }]}
          aria-label={model.tip}
          data-tip={model.tip}
          data-testid="undo"
          data-blocked={model.blocked}
          onclick={press}
        >
          <Icon name="undo" size={18} />
          <span class="text">
            <span class="label">{t.button}</span>
            <span class="detail">{model.amount || model.short}</span>
          </span>
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  /*
   * Left of the toolbar, on its row (as tall as the toolbar): the toolbar itself never moves when the button
   * comes and goes. The box keeps the button's width without it, so a press's note stays put.
   */
  .undo {
    position: absolute;
    right: calc(100% + 8px);
    bottom: 0;
    height: 100%;
    min-width: 88px;
    display: flex;
    align-items: flex-end;
    justify-content: flex-end;
  }

  .panel {
    padding: 5px;
  }

  .press {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 40px;
    min-width: 76px;
    padding: 0 10px 0 8px;
    color: var(--hud-text);
  }

  .text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    line-height: 1.15;
  }

  .label {
    font-weight: 650;
    font-size: 13px;
  }

  .detail {
    font-size: 11px;
    color: var(--hud-good);
    white-space: nowrap;
  }

  .blocked {
    color: var(--hud-muted);
    cursor: default;
  }

  .blocked .detail {
    color: var(--hud-bad);
  }

  /*
   * What the last press did: above the button and no wider (at 1024 px the density picker starts right of it
   * and the maps panel ends just above it).
   */
  .flash {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(100% + 6px);
    display: flex;
    flex-direction: column;
    padding: 5px 8px;
    font-size: 11px;
    line-height: 1.25;
    pointer-events: none;
  }

  .flash-text {
    font-weight: 600;
  }

  .flash-detail {
    color: var(--hud-good);
  }

  .flash.bad .flash-detail {
    color: var(--hud-bad);
  }
</style>
