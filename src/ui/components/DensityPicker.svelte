<script lang="ts">
  import { ZONE_DENSITIES, type ZoneDensity } from '../../core/types.ts';
  import { en } from '../i18n/en.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  // Density of the zone tools and the density brush (P2-09, GAME_DESIGN proto-2 §1): one choice for R,
  // C, I and the brush. The toolbar shows it above itself while one of them is active; the choice stays
  // for the next zoning. The keys - and = step it.

  let { value, onselect }: { value: ZoneDensity; onselect: (density: ZoneDensity) => void } = $props();

  const t = en.density;
  const ICON: Record<ZoneDensity, IconName> = { low: 'densityLow', medium: 'densityMedium', high: 'densityHigh' };
</script>

<div class="density hud-panel" role="group" aria-label={t.group} data-testid="zone-density">
  <span class="caption">{t.title}</span>
  {#each ZONE_DENSITIES as density (density)}
    <button
      type="button"
      class={['hud-button', 'option', { active: value === density }]}
      aria-label={t.label(density)}
      aria-pressed={value === density}
      title={`${t.label(density)}. ${t.keys}`}
      data-testid={`zone-density-${density}`}
      onclick={() => onselect(density)}
    >
      <Icon name={ICON[density]} size={22} />
      <span class="text">
        <span class="name">{t.names[density]}</span>
        <span class="price num">{t.price(density)}</span>
      </span>
    </button>
  {/each}
</div>

<style>
  .density {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px 5px 4px 10px;
    background: var(--hud-panel-strong);
  }

  .caption {
    margin-right: 6px;
    color: var(--hud-muted);
    font-size: 10px;
    font-weight: 650;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .option {
    height: 36px;
    padding: 0 9px 0 6px;
    color: var(--hud-muted);
  }

  .option.active {
    background: rgb(90 169 255 / 0.22);
    box-shadow: inset 0 0 0 1.5px var(--hud-active);
    color: var(--hud-text);
  }

  .text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    line-height: 1.15;
  }

  .name {
    font-size: 12px;
    font-weight: 600;
  }

  .price {
    font-size: 11px;
    color: var(--hud-accent);
  }
</style>
