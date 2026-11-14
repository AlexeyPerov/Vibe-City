<script lang="ts">
  import { MAP_KINDS } from '../../core/sim/maps.ts';
  import { OVERLAY_KINDS, type OverlayKind } from '../../render/overlay-modes.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  const { bridge, snapshot } = getHud();
  const t = en.overlays;

  const ICON: Record<OverlayKind, IconName> = {
    access: 'road',
    power: 'power',
    water: 'water',
    pollution: 'smoke',
    desirability: 'heart',
    density: 'densityHigh',
    parks: 'park',
    police: 'police',
    fire: 'fire',
    education: 'school',
    health: 'hospital',
    waste: 'waste',
  };

  /** Two rows: the maps of the first prototype and density, then the city maps of P2-11. */
  const ROWS: readonly (readonly OverlayKind[])[] = [
    OVERLAY_KINDS.filter((k) => !(MAP_KINDS as readonly string[]).includes(k)),
    MAP_KINDS,
  ];

  const mode = $derived(snapshot.current.overlay);

  /** A click shows the overlay; a click on the one shown hides it. */
  function toggle(kind: OverlayKind) {
    bridge.setOverlay(mode === kind ? 'none' : kind);
  }
</script>

<div class="overlays hud-panel" role="group" aria-label={t.group} data-testid="overlay-toggle">
  {#each ROWS as row, r (r)}
    <div class="buttons">
      {#each row as kind (kind)}
        <div class="slot">
          <button
            type="button"
            class={['hud-button', 'overlay', kind, { active: mode === kind }]}
            aria-label={t.names[kind]}
            aria-describedby={`overlay-tip-${kind}`}
            aria-pressed={mode === kind}
            data-testid={`overlay-${kind}`}
            onclick={() => toggle(kind)}
          >
            <Icon name={ICON[kind]} size={18} />
          </button>
          <div class="tip" id={`overlay-tip-${kind}`} role="tooltip">
            <div class="tip-head">
              <strong>{t.names[kind]}</strong>
              <kbd>{t.hotkey}</kbd>
            </div>
            <div class="tip-hint">{t.hints[kind]}</div>
          </div>
        </div>
      {/each}
    </div>
  {/each}
  <span class="caption">{t.title}</span>
</div>

<style>
  .overlays {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 5px 5px 4px;
  }

  .buttons {
    display: flex;
    gap: 2px;
  }

  .overlay {
    width: 34px;
    height: 32px;
    padding: 0;
    color: var(--hud-muted);
  }

  .overlay.active {
    background: rgb(90 169 255 / 0.22);
    box-shadow: inset 0 0 0 1.5px var(--hud-active);
    color: var(--hud-text);
  }

  .overlay.power.active {
    color: var(--hud-warn);
  }

  .overlay.water.active {
    color: var(--hud-info);
  }

  .caption {
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }

  /* To the right of the panel: above it sits the legend. */
  .tip {
    position: absolute;
    left: calc(100% + 8px);
    bottom: 0;
    z-index: 2;
    width: max-content;
    max-width: 230px;
    padding: 7px 10px;
    border-radius: 8px;
    border: 1px solid var(--hud-border);
    background: var(--hud-panel-strong);
    box-shadow: var(--hud-shadow);
    font-size: 12px;
    visibility: hidden;
    opacity: 0;
    transition: opacity 0.12s;
    pointer-events: none;
  }

  .slot:hover .tip,
  .slot:has(:focus-visible) .tip {
    visibility: visible;
    opacity: 1;
  }

  .tip-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  kbd {
    min-width: 18px;
    padding: 0 5px;
    border-radius: 4px;
    border: 1px solid rgb(255 255 255 / 0.25);
    font: 600 11px/18px var(--hud-font);
    text-align: center;
  }

  .tip-hint {
    margin-top: 2px;
    color: var(--hud-muted);
  }
</style>
