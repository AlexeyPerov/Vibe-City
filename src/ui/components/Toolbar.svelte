<script lang="ts">
  import {
    TOOL_DEFS,
    TOOL_FAMILIES,
    familyOf,
    usesZoneDensity,
    type ToolDef,
    type ToolFamily,
    type ToolFamilyDef,
    type ToolId,
  } from '../../game/tools/index.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import DensityPicker from './DensityPicker.svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  import ToolPalette from './ToolPalette.svelte';
  import { DENSITY_ICONS, TOOL_ICONS } from './tool-icons.ts';
  import UndoButton from './UndoButton.svelte';

  const { snapshot, tools } = getHud();
  const t = en.tools;

  /**
   * Toolbar groups: Inspect | Road, Bulldoze | Zones R/C/I, density brush, Dezone | Power, Water |
   * Police, Fire, Education, Health | Parks, Waste. A family (P2-09, P3-13) is one button: it picks the
   * family's last tool, and a palette of its kinds shows above the toolbar while one of them is active.
   */
  const GROUPS: readonly (readonly (ToolId | ToolFamily)[])[] = [
    ['inspect'],
    ['road', 'bulldoze'],
    ['zone-r', 'zone-c', 'zone-i', 'density', 'dezone'],
    ['power', 'water'],
    ['police', 'fire', 'education', 'health'],
    ['parks', 'waste'],
  ];

  type Item = { type: 'tool'; def: ToolDef } | { type: 'family'; def: ToolFamilyDef };

  function itemOf(key: ToolId | ToolFamily): Item {
    const family = TOOL_FAMILIES.find((f) => f.id === key);
    if (family) return { type: 'family', def: family };
    const def = TOOL_DEFS.find((d) => d.tool.id === key);
    if (!def) throw new Error(`Toolbar: unknown tool ${key}`);
    return { type: 'tool', def };
  }

  const groups: Item[][] = GROUPS.map((group) => group.map(itemOf));

  const ZONE_LETTER: Partial<Record<ToolId, 'R' | 'C' | 'I'>> = { 'zone-r': 'R', 'zone-c': 'C', 'zone-i': 'I' };

  const active = $derived($tools.tool);
  const families = $derived($tools.families);
  const zoneDensity = $derived($tools.zoneDensity);
  /** The density picker belongs to the zone tools and the density brush; the choice is the tool controller's. */
  const zoning = $derived(usesZoneDensity(active));
  /** The palette of the active tool's family, if any. */
  const family = $derived(familyOf(active));
  const raised = $derived(zoning || family !== null);

  function toolIcon(id: ToolId): IconName | undefined {
    return id === 'density' ? DENSITY_ICONS[zoneDensity] : TOOL_ICONS[id];
  }
</script>

<div class={['bar', { raised }]}>
  <UndoButton />
  {#if zoning}
    <div class="picker">
      <DensityPicker value={zoneDensity} onselect={(density) => tools.setZoneDensity(density)} />
    </div>
  {:else if family}
    <div class="picker">
      <ToolPalette {family} {active} funding={snapshot.current.funding} onselect={(id) => tools.select(id)} />
    </div>
  {/if}
  <div class="toolbar hud-panel" role="toolbar" aria-label={t.toolbar} data-testid="toolbar">
    {#each groups as group, g (g)}
      {#if g > 0}<span class="separator" aria-hidden="true"></span>{/if}
      {#each group as item (item.type === 'tool' ? item.def.tool.id : item.def.id)}
        {#if item.type === 'tool'}
          {@const id = item.def.tool.id}
          {@const icon = toolIcon(id)}
          {@const letter = ZONE_LETTER[id]}
          <div class="slot">
            <button
              type="button"
              class={['hud-button', 'tool', { active: active === id }]}
              aria-label={`${t.names[id]} (${item.def.hotkey})`}
              aria-describedby={`tool-tip-${id}`}
              aria-pressed={active === id}
              data-testid={`tool-${id}`}
              onclick={() => tools.select(id)}
            >
              {#if icon}
                <Icon name={icon} size={id === 'density' ? 24 : 20} />
              {:else if letter}
                <span class="zone" style:--zone={`var(--zone-${letter.toLowerCase()})`}>{letter}</span>
              {/if}
            </button>
            <div class="tip" id={`tool-tip-${id}`} role="tooltip">
              <div class="tip-head">
                <strong>{t.names[id]}</strong>
                <kbd>{item.def.hotkey}</kbd>
              </div>
              <div class="tip-cost">{t.costs[id]}</div>
              <div class="tip-hint">{t.hints[id]}</div>
            </div>
          </div>
        {:else}
          {@const f = item.def}
          {@const current = families[f.id]}
          {@const on = family === f.id}
          <div class="slot">
            <button
              type="button"
              class={['hud-button', 'tool', 'family', { active: on }]}
              aria-label={`${t.families[f.id]} (${f.hotkey})`}
              aria-describedby={`tool-tip-${f.id}`}
              aria-pressed={on}
              data-testid={`tool-family-${f.id}`}
              onclick={() => tools.selectFamily(f.id)}
            >
              <Icon name={TOOL_ICONS[current] ?? 'services'} size={26} />
              <span class="more" aria-hidden="true"></span>
            </button>
            <div class="tip" id={`tool-tip-${f.id}`} role="tooltip">
              <div class="tip-head">
                <strong>{t.families[f.id]}</strong>
                <kbd>{f.hotkey}</kbd>
              </div>
              <div class="tip-cost">{t.familyCosts[f.id]}</div>
              <div class="tip-hint">{t.familyHints[f.id]}. {t.familyCycle(f.hotkey)}</div>
            </div>
          </div>
        {/if}
      {/each}
    {/each}
  </div>
</div>

<style>
  .bar {
    position: relative;
    /* Tool tips rise above the density picker or the palette while one is shown. */
    --tip-lift: 12px;
  }

  .bar.raised {
    --tip-lift: 66px;
  }

  .picker {
    position: absolute;
    left: 50%;
    bottom: calc(100% + 8px);
    /* Its own width, not the half of the toolbar that `left: 50%` leaves for shrink-to-fit. */
    width: max-content;
    transform: translateX(-50%);
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 5px;
  }

  .separator {
    width: 1px;
    height: 24px;
    margin: 0 4px;
    background: var(--hud-divider);
  }

  .slot {
    position: relative;
  }

  .tool {
    width: 38px;
    height: 40px;
    padding: 0;
    color: var(--hud-muted);
  }

  /*
   * Up to `TOP_BAR_ICONS_WIDTH` (1 260 px, hud-layout.ts): narrower buttons, so the toolbar with the eight
   * families of P3-13 (~620 px instead of ~700) leaves room for the Undo button beside it, right of the demand
   * bars, on a 1 024 px window.
   */
  @media (max-width: 1260px) {
    .tool {
      width: 34px;
    }

    .separator {
      margin: 0 3px;
    }
  }

  .tool.active {
    background: rgb(90 169 255 / 0.22);
    box-shadow: inset 0 0 0 1.5px var(--hud-active);
    color: var(--hud-text);
  }

  .family {
    position: relative;
  }

  /* A family button opens a palette: a small corner mark says there is more than one kind. */
  .more {
    position: absolute;
    right: 3px;
    bottom: 3px;
    width: 0;
    height: 0;
    border-left: 5px solid transparent;
    border-bottom: 5px solid currentColor;
    opacity: 0.7;
  }

  .zone {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--zone) 30%, transparent);
    box-shadow: inset 0 0 0 1.5px var(--zone);
    color: var(--zone);
    font-weight: 800;
    font-size: 12px;
  }

  .tool.active .zone {
    background: var(--zone);
    color: #10161c;
  }

  .tip {
    position: absolute;
    left: 50%;
    bottom: calc(100% + var(--tip-lift));
    z-index: 2;
    width: max-content;
    max-width: 260px;
    transform: translateX(-50%);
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

  .tip-cost {
    margin-top: 3px;
    color: var(--hud-accent);
  }

  .tip-hint {
    margin-top: 2px;
    color: var(--hud-muted);
  }
</style>
