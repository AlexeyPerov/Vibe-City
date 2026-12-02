<script lang="ts">
  import { MAP_KINDS } from '../../core/sim/maps.ts';
  import { tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { OVERLAY_KINDS, type OverlayKind } from '../../render/overlay-modes.ts';
  import { COMPACT_HEIGHT_QUERY } from '../hud-layout.ts';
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
    underground: 'pipe',
    pollution: 'smoke',
    water_pollution: 'waterPollution',
    desirability: 'heart',
    density: 'densityHigh',
    parks: 'park',
    police: 'police',
    fire: 'fire',
    education: 'school',
    health: 'hospital',
    waste: 'waste',
  };

  /**
   * Two rows of seven: the maps of the land — access, the networks, air pollution, desirability, density — then the
   * maps drawn from the whole city: water pollution (P4-04) first, then those of P2-11. The `O` key keeps water
   * pollution right after air pollution (`OVERLAY_KINDS`); the rows keep the panel as wide as it was.
   */
  const isData = (k: OverlayKind): boolean => (MAP_KINDS as readonly string[]).includes(k);
  const ROWS: readonly (readonly OverlayKind[])[] = [
    OVERLAY_KINDS.filter((k) => !isData(k)),
    ['water_pollution', ...OVERLAY_KINDS.filter((k) => isData(k) && k !== 'water_pollution')],
  ];

  const mode = $derived(snapshot.current.overlay);
  /**
   * A short window (UX review Medium 7): one Maps button showing the map that is on, and the fourteen maps,
   * named, in a popover beside it — the legend above and the demand bars below keep under the top bar.
   */
  const compact = new MediaQuery(COMPACT_HEIGHT_QUERY);
  let menuOpen = $state(false);
  /** The popover is open (a window grown out of the compact layout shows the panel instead). */
  const open = $derived(compact.current && menuOpen);
  let root: HTMLElement | undefined = $state();
  let trigger: HTMLButtonElement | undefined = $state();
  let popover: HTMLElement | undefined = $state();

  /** A click shows the overlay; a click on the one shown hides it. */
  function toggle(kind: OverlayKind) {
    bridge.setOverlay(mode === kind ? 'none' : kind);
  }

  /** The popover's maps: the pick closes the popover; the keyboard's focus goes back to the Maps button. */
  function pick(kind: OverlayKind) {
    toggle(kind);
    closeMenu();
  }

  function closeMenu() {
    const focusIn = popover?.contains(document.activeElement) ?? false;
    menuOpen = false;
    if (focusIn) trigger?.focus({ preventScroll: true });
  }

  /** Opening moves the focus to the map that is on (or the first), so the keyboard goes on from there. */
  async function toggleMenu(event: MouseEvent) {
    menuOpen = !menuOpen;
    if (!menuOpen) return;
    // A mouse click keeps the game's keys (the HUD does not let buttons take the focus); Enter or Space do not.
    if (event.detail !== 0) return;
    await tick();
    (popover?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? popover?.querySelector<HTMLElement>('button'))?.focus();
  }

  /** A press anywhere else closes the popover. */
  function closeOutside(event: PointerEvent) {
    if (open && root && event.target instanceof Node && !root.contains(event.target)) menuOpen = false;
  }

  /**
   * Esc closes the open popover and only it (the side panel, the demand panel or City issues stay, and
   * so do the tool and the selection). Mounted with the HUD, before any panel: captured first.
   */
  function closeOnEscape(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape') return;
    event.stopImmediatePropagation();
    closeMenu();
  }
</script>

<svelte:window onpointerdown={closeOutside} onkeydowncapture={closeOnEscape} />

{#if compact.current}
  <div class="menu-root" bind:this={root} data-testid="overlay-toggle" data-compact="true">
    <button
      type="button"
      class={['hud-panel', 'trigger', { active: mode !== 'none', open }]}
      aria-label={t.menuLabel(mode === 'none' ? null : t.names[mode])}
      aria-haspopup="true"
      aria-expanded={open}
      aria-controls="maps-popover"
      data-tip={t.menuHint}
      data-testid="overlay-menu"
      bind:this={trigger}
      onclick={toggleMenu}
    >
      <Icon name={mode === 'none' ? 'maps' : ICON[mode]} size={20} />
      <span class="caption">{t.menu}</span>
    </button>
    {#if open}
      <div class="popover hud-panel" id="maps-popover" role="group" aria-label={t.group} data-testid="overlay-popover" bind:this={popover}>
        {#each ROWS as row, r (r)}
          <div class="column">
            {#each row as kind (kind)}
              <button
                type="button"
                class={['hud-button', 'named', kind, { active: mode === kind }]}
                aria-pressed={mode === kind}
                data-tip={t.hints[kind]}
                data-testid={`overlay-${kind}`}
                onclick={() => pick(kind)}
              >
                <Icon name={ICON[kind]} size={18} />
                <span>{t.names[kind]}</span>
              </button>
            {/each}
          </div>
        {/each}
      </div>
    {/if}
  </div>
{:else}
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
{/if}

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

  .overlay.active,
  .named.active {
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

  /* The short window's Maps button: as wide as the demand bars under it. */
  .menu-root {
    position: relative;
  }

  .trigger {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    width: 84px;
    padding: 6px 0 4px;
    color: var(--hud-muted);
    font: inherit;
    cursor: pointer;
  }

  .trigger:hover {
    background: var(--hud-panel-strong);
  }

  .trigger.active {
    color: var(--hud-text);
  }

  .trigger.open {
    box-shadow:
      inset 0 0 0 1.5px var(--hud-active),
      var(--hud-shadow);
  }

  /* Beside the button, over the map; it closes on a pick, Esc or a press elsewhere. */
  .popover {
    position: absolute;
    left: calc(100% + 8px);
    bottom: 0;
    z-index: 3;
    display: flex;
    gap: 4px;
    padding: 5px;
    background: var(--hud-panel-strong);
  }

  .column {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .named {
    justify-content: flex-start;
    gap: 8px;
    height: 30px;
    padding: 0 10px 0 7px;
    color: var(--hud-text);
    white-space: nowrap;
  }

  .named :global(.icon) {
    color: var(--hud-muted);
  }
</style>
