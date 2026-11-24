<script lang="ts">
  import { isMapKind, mapViewsOf, viewOf, type MapView } from '../../core/sim/maps.ts';
  import { hasViews, overlayLegend, patternCss, type LegendScale, type OverlayKind } from '../../render/overlay-modes.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';

  let { mode, view }: { mode: OverlayKind; view: MapView } = $props();

  const { bridge } = getHud();
  const t = en.overlays;
  const m = en.maps;

  const legend = $derived(overlayLegend(mode, view));
  const labels = $derived(t.categoryLabels(mode));
  const views = $derived(hasViews(mode));
  /** The views of this map (fire has three, P3-12) and the one shown: a view the map lacks falls back to coverage. */
  const choices = $derived(isMapKind(mode) ? mapViewsOf(mode) : []);
  const shown = $derived(isMapKind(mode) ? viewOf(mode, view) : view);

  /** A ramp as a CSS gradient, stops at their 0..100 positions. */
  function gradient(scale: LegendScale): string {
    return `linear-gradient(to right, ${scale.stops.map((s) => `${s.color} ${s.at}%`).join(', ')})`;
  }

  function tick(scale: LegendScale, value: number, last: boolean): string {
    const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
    return last && scale.open ? `${text}+` : text;
  }

  function viewLabel(v: MapView): string {
    return v === 'result' && (mode === 'police' || mode === 'fire' || mode === 'education' || mode === 'health') ? m.resultNames[mode] : m.views[v];
  }
</script>

<div class="legend hud-panel" role="group" aria-label={t.names[mode]} data-testid="overlay-legend" data-mode={mode} data-view={views ? shown : null}>
  <header>
    <strong>{t.names[mode]}</strong>
    <button type="button" class="hud-button" aria-label={t.close} onclick={() => bridge.setOverlay('none')}>
      <Icon name="close" size={14} />
    </button>
  </header>
  {#if views}
    <div class="views" role="radiogroup" aria-label={m.viewGroup} style:grid-template-columns={`repeat(${choices.length}, 1fr)`}>
      {#each choices as v (v)}
        <button
          type="button"
          role="radio"
          class={['hud-button', { active: shown === v }]}
          aria-checked={shown === v}
          data-tip={isMapKind(mode) ? m.viewHint(mode, v) : m.viewHints[v]}
          data-testid={`legend-view-${v}`}
          onclick={() => bridge.setOverlayView(v)}
        >{viewLabel(v)}</button>
      {/each}
    </div>
  {/if}
  {#each legend.sections as section, k (k)}
    {#if section.kind === 'categories'}
      <ul>
        {#each section.items as item (item.key)}
          <li data-testid="legend-item" data-key={item.key} data-pattern={item.pattern}>
            <span class="swatch" style:background-color={item.color} style:background-image={patternCss(item.pattern)}></span>{labels?.[item.key] ?? item.key}
          </li>
        {/each}
      </ul>
    {:else}
      {@const text = t.scales[section.key]}
      <div class="scale" data-testid="legend-scale" data-key={section.key}>
        <span class="scale-title">{text.title}</span>
        <div class="bar" style:background={gradient(section)}></div>
        <div class="ticks num">
          {#each section.ticks as value, i (i)}
            <span>{tick(section, value, i === section.ticks.length - 1)}</span>
          {/each}
        </div>
        <div class="ends"><span>{text.ends[0]}</span><span>{text.ends[1]}</span></div>
      </div>
    {/if}
  {/each}
  <p class="hint">{views && isMapKind(mode) ? m.viewHint(mode, shown) : t.hints[mode]}</p>
  <p class="key">{t.cycleHint}</p>
</div>

<style>
  /*
   * The HUD keeps the left column under the top bar (UX review Medium 7): a legend taller than the room
   * left scrolls instead of reaching under it.
   */
  .legend {
    width: 228px;
    padding: 8px 10px 9px;
    font-size: 12px;
    overflow-y: auto;
    overscroll-behavior: contain;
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

  header .hud-button {
    min-width: 22px;
    height: 22px;
    padding: 0;
    color: var(--hud-muted);
  }

  .views {
    /* Columns: one per view of the map (the markup sets them; fire has three, P3-12). */
    display: grid;
    gap: 3px;
    margin-bottom: 6px;
  }

  .views .hud-button {
    height: 24px;
    min-width: 0;
    padding: 0 4px;
    font-size: 12px;
    color: var(--hud-muted);
  }

  .views .active {
    background: rgb(90 169 255 / 0.22);
    box-shadow: inset 0 0 0 1.5px var(--hud-active);
    color: var(--hud-text);
  }

  ul {
    display: grid;
    gap: 3px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  ul + .scale,
  .scale + ul,
  .scale + .scale,
  ul + ul {
    margin-top: 6px;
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

  .scale-title {
    display: block;
    margin-bottom: 3px;
    color: var(--hud-text);
    font-size: 11px;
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

  /* A short window: the hotkey line goes (the Maps button's tip and the Controls window say it). */
  @media (max-height: 720px) {
    .key {
      display: none;
    }

    .legend {
      padding-top: 6px;
      padding-bottom: 7px;
    }

    ul {
      gap: 2px;
    }
  }
</style>
