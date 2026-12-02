<script lang="ts">
  import { BALANCE } from '../../core/config/balance.ts';
  import { landfillTerms, lineTerms, placeableTerms } from '../../core/sim/placement.ts';
  import type { FundingLevels } from '../../core/state.ts';
  import { kindOfTool, TOOL_FAMILIES, type ToolFamily, type ToolId } from '../../game/tools/index.ts';
  import { formatMoney } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { kindShort } from '../i18n/kinds.ts';
  import Icon from './Icon.svelte';
  import { TOOL_ICONS } from './tool-icons.ts';

  // The kinds of a tool family (P2-09, P3-13): police, fire, education, health, parks, power, water or
  // waste. The toolbar shows it above itself while one of the family's tools is active; a tile picks the
  // kind. Each tile has one row's height (the HUD's layout rules count on it, hud-layout.ts): the icon, the
  // kind's short name and its price with the upkeep at the city's current funding. The tip (and the
  // accessible name) adds what it does: strength or places and radius, output, pollution. Prices come from
  // the catalog, upkeep and capacity at today's funding from the core (`placeableTerms`), the same numbers
  // the placement preview and the month close use.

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
    name: string;
    price: string;
    upkeep: string;
    label: string;
  }

  function item(id: ToolId): Item {
    const kind = kindOfTool(id);
    if (id === 'power-line') {
      // The power line (P4-01): priced and kept per tile, at the power department's level.
      const terms = lineTerms(funding);
      return { id, name: t.names[id], price: t.linePrice(terms), upkeep: t.lineTileUpkeep(terms), label: t.linePaletteLabel(terms) };
    }
    if (id === 'pipe') {
      // Pipes (P4-02): priced and kept per tile, at the water department's level.
      const { cost, upkeep } = BALANCE.networks.pipe;
      const each = (upkeep * funding.water) / 100;
      return { id, name: t.names[id], price: t.pipePrice(cost), upkeep: t.pipeTileUpkeep(each), label: t.pipePaletteLabel(cost, each, funding.water) };
    }
    if (!kind) {
      // The landfill: priced and kept per tile.
      const terms = landfillTerms(funding);
      return { id, name: t.names[id], price: t.landfillPrice(terms), upkeep: t.paletteUpkeep(terms.upkeep), label: t.landfillPaletteLabel(terms) };
    }
    const terms = placeableTerms(kind, funding);
    return {
      id,
      name: kindShort(kind),
      price: formatMoney(terms.cost),
      upkeep: t.paletteUpkeep(terms.upkeep),
      label: t.paletteLabel(t.names[id], terms, t.placementEffect(terms), t.placementAir(kind)),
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
      <Icon name={TOOL_ICONS[it.id] ?? 'services'} size={20} />
      <span class="name">{it.name}</span>
      <span class="price num">{it.price} <span class="upkeep">{it.upkeep}</span></span>
    </button>
  {/each}
</div>

<style>
  .palette {
    display: flex;
    align-items: stretch;
    gap: 2px;
    padding: 3px 4px;
    background: var(--hud-panel-strong);
  }

  /* A tile of the toolbar's row height: icon, name, price over each other (48 px with the padding). */
  .option {
    flex-direction: column;
    justify-content: center;
    gap: 0;
    height: 42px;
    min-width: 62px;
    padding: 1px 6px;
    color: var(--hud-muted);
    line-height: 1.15;
    white-space: nowrap;
  }

  .option.active {
    background: rgb(90 169 255 / 0.22);
    box-shadow: inset 0 0 0 1.5px var(--hud-active);
    color: var(--hud-text);
  }

  .option :global(.icon) {
    margin-bottom: 1px;
  }

  .name {
    font-size: 11px;
    font-weight: 600;
  }

  .price {
    font-size: 10px;
    color: var(--hud-accent);
  }

  .upkeep {
    color: var(--hud-muted);
  }
</style>
