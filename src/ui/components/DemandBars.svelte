<script lang="ts">
  import { ZONE_KEYS } from '../../core/types.ts';
  import { formatSigned } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';

  const { snapshot } = getHud();

  const demand = $derived(snapshot.current.demand);

  /**
   * Bar length as a share of one half of the track (−100..100 → −1..1). Square-root scale: demand
   * usually sits within ±20, which a linear bar would show as a few pixels; the tooltip has the number.
   */
  const share = (value: number): number => Math.sign(value) * Math.sqrt(Math.min(1, Math.abs(value) / 100));
</script>

<div class="demand hud-panel" role="group" aria-label={en.demand.title} data-testid="demand-bars">
  <div class="bars">
    {#each ZONE_KEYS as zone (zone)}
      {@const value = demand[zone]}
      {@const label = en.demand.bar(en.zones[zone], formatSigned(value))}
      <div class="column">
        <div
          class="track"
          role="meter"
          aria-label={label}
          aria-valuemin={-100}
          aria-valuemax={100}
          aria-valuenow={Math.round(value)}
          data-testid={`demand-${zone}`}
          data-value={Math.round(value)}
          style:--zone={`var(--zone-${zone.toLowerCase()})`}
        >
          <div
            class={['fill', { negative: value < 0 }]}
            style:height={`${Math.abs(share(value)) * 50}%`}
          ></div>
          <div class="zero"></div>
          <span class="tip num" role="tooltip">{label}</span>
        </div>
        <span class="letter" style:color={`var(--zone-${zone.toLowerCase()})`}>{zone}</span>
      </div>
    {/each}
  </div>
  <span class="caption">{en.demand.title}</span>
</div>

<style>
  .demand {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 8px 10px 6px;
  }

  .bars {
    display: flex;
    gap: 8px;
  }

  .column {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
  }

  .track {
    position: relative;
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

  .tip {
    position: absolute;
    left: -6px;
    bottom: calc(100% + 8px);
    padding: 4px 8px;
    border-radius: 6px;
    background: var(--hud-panel-strong);
    box-shadow: var(--hud-shadow);
    white-space: nowrap;
    font-size: 12px;
    visibility: hidden;
    pointer-events: none;
  }

  .track:hover .tip {
    visibility: visible;
  }
</style>
