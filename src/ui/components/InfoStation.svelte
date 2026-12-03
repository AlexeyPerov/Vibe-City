<script lang="ts">
  // The station window's part of the inspector (P4-07): for a plant or water building, the grid or network it serves
  // and its load, how fast it ages, its strike, the polluted water under a pump, and — for a ruin, one at the end of
  // its life or below 10 % condition — how to replace it and what that costs (bulldoze and build: no single button).
  import type { BuildingDetails } from '../../game/tile-details.ts';
  import { formatMoney } from '../format.ts';
  import { en } from '../i18n/en.ts';

  let { building }: { building: BuildingDetails } = $props();

  const t = en.station;
  const s = $derived(building.station!);
  const w = $derived(building.wear);
</script>

<section class="station" data-testid="info-station" aria-label={t.title}>
  <dl>
    {#if s.network}
      <dt>{s.network.resource === 'power' ? t.grid : t.network}</dt>
      <dd class="num" data-testid="info-station-network">{t.networkValue(s.network)}</dd>
    {/if}
    {#if w && building.state === 'active' && !w.ended}
      <dt>{t.aging}</dt>
      <dd class="num" data-testid="info-station-aging">{t.agingValue(w.rate, w.load)}</dd>
      {#if Math.round((w.upkeep - 1) * 100) >= 1}
        <dt>{t.upkeepGrowth}</dt>
        <dd class="num" data-testid="info-station-upkeep">{t.upkeepGrowthValue(w.upkeep)}</dd>
      {/if}
      {#if building.output && building.output.asNew > building.output.capacity}
        <dt>{t.asNew}</dt>
        <dd class="num" data-testid="info-station-as-new">{t.asNewValue(building.output.resource, building.output.asNew)}</dd>
      {/if}
    {/if}
  </dl>
  {#if s.strike}<p class="note bad" data-testid="info-station-strike">{t.strike}</p>{/if}
  {#if s.polluted}<p class="note bad" data-testid="info-station-polluted">{t.polluted(s.pollution ?? 0)}</p>{/if}
  {#if s.replace}
    <p class="note warn" data-testid="info-station-replace">{t.replace(formatMoney(s.replace.demolish), formatMoney(s.replace.build))}</p>
  {/if}
</section>

<style>
  .station dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 10px;
    margin: 4px 0 0;
    font-size: 12px;
  }

  .station dt {
    color: var(--hud-muted);
  }

  .station dd {
    margin: 0;
    text-align: right;
  }

  .note {
    margin: 4px 0 0;
    font-size: 12px;
  }

  .bad {
    color: var(--hud-bad);
  }

  .warn {
    color: var(--hud-warn);
  }
</style>
