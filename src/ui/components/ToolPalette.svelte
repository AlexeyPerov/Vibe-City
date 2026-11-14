<script lang="ts">
  import { landfillTerms, placeableTerms } from '../../core/sim/placement.ts';
  import type { FundingLevels } from '../../core/state.ts';
  import { TOOL_FAMILIES, type ToolFamily, type ToolId } from '../../game/tools/index.ts';
  import { PLACED_KIND } from '../../game/tools/place.ts';
  import { formatMoney } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import Icon from './Icon.svelte';
  import { TOOL_ICONS } from './tool-icons.ts';

  // The kinds of a tool family (P2-09): parks, services or waste. The toolbar shows it above itself
  // while one of the family's tools is active; a button picks the kind. Prices come from the catalog,
  // upkeep and capacity at the city's current funding from the core (`placeableTerms`).

  let {
    family,
    active,
    funding,
    onselect,
  }: { family: ToolFamily; active: ToolId; funding: FundingLevels; onselect: (id: ToolId) => void } = $props();

  const t = en.tools;
  const tools = $derived(TOOL_FAMILIES.find((f) => f.id === family)?.tools ?? []);

  interface Item {
    id: ToolId;
    price: string;
    upkeep: string;
    label: string;
  }

  function item(id: ToolId): Item {
    const kind = PLACED_KIND[id];
    if (!kind) {
      // The landfill: priced and kept per tile.
      const terms = landfillTerms(funding);
      return { id, price: t.landfillPrice(terms), upkeep: t.paletteUpkeep(terms.upkeep), label: t.landfillPaletteLabel(terms) };
    }
    const terms = placeableTerms(kind, funding);
    return {
      id,
      price: formatMoney(terms.cost),
      upkeep: t.paletteUpkeep(terms.upkeep),
      label: t.paletteLabel(t.names[id], terms, t.placementEffect(terms)),
    };
  }

  const items = $derived(tools.map(item));
</script>

<div class="palette hud-panel" role="group" aria-label={t.palette(family)} data-testid={`tool-palette-${family}`}>
  {#each items as it (it.id)}
    <button
      type="button"
      class={['hud-button', 'option', { active: active === it.id }]}
      aria-label={it.label}
      aria-pressed={active === it.id}
      data-tip={it.label}
      data-testid={`tool-${it.id}`}
      onclick={() => onselect(it.id)}
    >
      <Icon name={TOOL_ICONS[it.id] ?? 'services'} size={24} />
      <span class="text">
        <span class="name">{t.names[it.id]}</span>
        <span class="price num">{it.price} <span class="upkeep">{it.upkeep}</span></span>
      </span>
    </button>
  {/each}
</div>

<style>
  .palette {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px 5px;
    background: var(--hud-panel-strong);
  }

  .option {
    height: 40px;
    padding: 0 9px 0 6px;
    gap: 6px;
    color: var(--hud-muted);
    white-space: nowrap;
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
    line-height: 1.2;
  }

  .name {
    font-size: 12px;
    font-weight: 600;
  }

  .price {
    font-size: 11px;
    color: var(--hud-accent);
  }

  .upkeep {
    color: var(--hud-muted);
  }
</style>
