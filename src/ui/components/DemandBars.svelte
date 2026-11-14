<script lang="ts">
  import { ZONE_KEYS, type ZoneKey } from '../../core/types.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';

  interface Props {
    /** The zone the demand panel explains, `null` while it is closed. */
    open: ZoneKey | null;
    /** A bar was clicked: the HUD opens the panel on its zone, switches to it or closes the panel. */
    ontoggle: (zone: ZoneKey) => void;
  }

  let { open, ontoggle }: Props = $props();

  const { snapshot } = getHud();
  const t = en.demand;

  const demand = $derived(snapshot.current.demand);
  const why = $derived(snapshot.current.demandWhy);

  /**
   * Bar length as a share of one half of the track (−100..100 → −1..1). Square-root scale: demand
   * usually sits within ±20, which a linear bar would show as a few pixels; the tooltip has the number.
   */
  const share = (value: number): number => Math.sign(value) * Math.sqrt(Math.min(1, Math.abs(value) / 100));
</script>

<div class="demand hud-panel" role="group" aria-label={t.title} data-testid="demand-bars">
  <div class="bars">
    {#each ZONE_KEYS as zone (zone)}
      {@const value = demand[zone]}
      <button
        type="button"
        class={['column', { active: open === zone }]}
        aria-label={t.barLabel(zone, value)}
        aria-expanded={open === zone}
        aria-controls="demand-panel"
        data-tip={t.bar(why, zone)}
        data-testid={`demand-bar-${zone}`}
        onclick={() => ontoggle(zone)}
      >
        <span class="track" data-testid={`demand-${zone}`} data-value={Math.round(value)} style:--zone={`var(--zone-${zone.toLowerCase()})`}>
          <span class={['fill', { negative: value < 0 }]} style:height={`${Math.abs(share(value)) * 50}%`}></span>
          <span class="zero"></span>
        </span>
        <span class="letter" style:color={`var(--zone-${zone.toLowerCase()})`}>{zone}</span>
      </button>
    {/each}
  </div>
  <span class="caption">{t.title}</span>
</div>

<style>
  .demand {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 6px 6px 6px;
  }

  .bars {
    display: flex;
    gap: 2px;
  }

  /* A bar is a button: a click explains its zone's demand (the demand panel). */
  .column {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 2px 4px 1px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .column:hover {
    background: var(--hud-hover);
  }

  .column.active {
    background: var(--hud-pressed);
  }

  .track {
    position: relative;
    display: block;
    width: 14px;
    height: 64px;
    border-radius: 4px;
    background: rgb(255 255 255 / 0.07);
  }

  .fill {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 50%;
    border-radius: 3px 3px 0 0;
    background: var(--zone);
    transition: height 0.4s ease;
  }

  .fill.negative {
    top: 50%;
    bottom: auto;
    border-radius: 0 0 3px 3px;
    background: color-mix(in srgb, var(--zone) 45%, var(--hud-bad));
    opacity: 0.85;
  }

  .zero {
    position: absolute;
    left: -2px;
    right: -2px;
    top: 50%;
    height: 1px;
    background: rgb(255 255 255 / 0.55);
  }

  .letter {
    font-size: 11px;
    font-weight: 700;
  }

  .caption {
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }
</style>
