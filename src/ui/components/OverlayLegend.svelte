<script lang="ts">
  import { overlayLegend, type OverlayKind } from '../../render/overlay-modes.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';

  let { mode }: { mode: OverlayKind } = $props();

  const { bridge } = getHud();
  const t = en.overlays;

  const legend = $derived(overlayLegend(mode));
  const labels = $derived(t.categoryLabels(mode));
  const ends = $derived(t.scaleLabels(mode));
  /** The ramp as a CSS gradient, stops at their 0..100 positions. */
  const gradient = $derived(
    legend.kind === 'scale'
      ? `linear-gradient(to right, ${legend.stops.map((s) => `${s.color} ${s.at}%`).join(', ')})`
      : '',
  );
</script>

<div class="legend hud-panel" role="group" aria-label={t.names[mode]} data-testid="overlay-legend" data-mode={mode}>
  <header>
    <strong>{t.names[mode]}</strong>
    <button type="button" class="hud-button" aria-label={t.close} onclick={() => bridge.setOverlay('none')}>
      <Icon name="close" size={14} />
    </button>
  </header>
  {#if legend.kind === 'categories' && labels}
    <ul>
      {#each legend.items as item (item.category)}
        <li data-testid="legend-item"><span class="swatch" style:background={item.color}></span>{labels[item.category]}</li>
      {/each}
    </ul>
  {:else if legend.kind === 'scale'}
    <div class="bar" style:background={gradient} data-testid="legend-scale"></div>
    <div class="ticks num">
      <span>{legend.min}</span>
      <span>{(legend.min + legend.max) / 2}</span>
      <span>{legend.max}</span>
    </div>
    {#if ends}
      <div class="ends"><span>{ends[0]}</span><span>{ends[1]}</span></div>
    {/if}
  {/if}
  <p class="hint">{t.hints[mode]}</p>
  <p class="key">{t.cycleHint}</p>
</div>

<style>
  .legend {
    width: 214px;
    padding: 8px 10px 9px;
    font-size: 12px;
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: -3px -5px 5px 0;
  }

  strong {
    font-size: 13px;
    font-weight: 650;
  }

  .hud-button {
    min-width: 22px;
    height: 22px;
    padding: 0;
    color: var(--hud-muted);
  }

  ul {
    display: grid;
    gap: 3px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .swatch {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.25);
  }

  .bar {
    height: 10px;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.25);
  }

  .ticks,
  .ends {
    display: flex;
    justify-content: space-between;
    margin-top: 2px;
  }

  .ticks {
    color: var(--hud-text);
    font-size: 11px;
  }

  .ends {
    color: var(--hud-muted);
    font-size: 11px;
  }

  p {
    margin: 6px 0 0;
    color: var(--hud-muted);
    line-height: 1.3;
  }

  .key {
    margin-top: 3px;
    color: var(--hud-faint);
    font-size: 11px;
  }
</style>
