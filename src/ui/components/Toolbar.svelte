<script lang="ts">
  import { TOOL_DEFS, type ToolDef, type ToolId } from '../../game/tools/index.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import DensityPicker from './DensityPicker.svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  const { snapshot, tools } = getHud();

  /** Toolbar groups: Inspect | Road, Bulldoze | Zones R/C/I, Dezone | Power, Water. */
  const GROUP: Record<ToolId, number> = {
    inspect: 0,
    road: 1,
    bulldoze: 1,
    'zone-r': 2,
    'zone-c': 2,
    'zone-i': 2,
    dezone: 2,
    'place-power': 3,
    'place-water': 3,
  };

  const ICON: Partial<Record<ToolId, IconName>> = {
    inspect: 'inspect',
    road: 'road',
    bulldoze: 'bulldoze',
    dezone: 'dezone',
    'place-power': 'power',
    'place-water': 'water',
  };

  const ZONE_LETTER: Partial<Record<ToolId, 'R' | 'C' | 'I'>> = { 'zone-r': 'R', 'zone-c': 'C', 'zone-i': 'I' };

  const groups: ToolDef[][] = [];
  for (const def of TOOL_DEFS) (groups[GROUP[def.tool.id]] ??= []).push(def);

  const active = $derived(snapshot.current.tool);
  /** The density picker belongs to the zone tools (P2-09); the choice is the tool controller's. */
  const zoning = $derived(active !== null && ZONE_LETTER[active] !== undefined);
  const zoneDensity = $derived($tools.zoneDensity);
</script>

<div class={['bar', { zoning }]}>
  {#if zoning}
    <div class="picker">
      <DensityPicker value={zoneDensity} onselect={(density) => tools.setZoneDensity(density)} />
    </div>
  {/if}
  <div class="toolbar hud-panel" role="toolbar" aria-label={en.tools.toolbar} data-testid="toolbar">
    {#each groups as group, g (g)}
      {#if g > 0}<span class="separator" aria-hidden="true"></span>{/if}
      {#each group as def (def.tool.id)}
        {@const id = def.tool.id}
        {@const icon = ICON[id]}
        {@const letter = ZONE_LETTER[id]}
        <div class="slot">
          <button
            type="button"
            class={['hud-button', 'tool', { active: active === id }]}
            aria-label={`${en.tools.names[id]} (${def.hotkey})`}
            aria-describedby={`tool-tip-${id}`}
            aria-pressed={active === id}
            data-testid={`tool-${id}`}
            onclick={() => tools.select(id)}
          >
            {#if icon}
              <Icon name={icon} size={20} />
            {:else if letter}
              <span class="zone" style:--zone={`var(--zone-${letter.toLowerCase()})`}>{letter}</span>
            {/if}
          </button>
          <div class="tip" id={`tool-tip-${id}`} role="tooltip">
            <div class="tip-head">
              <strong>{en.tools.names[id]}</strong>
              <kbd>{def.hotkey}</kbd>
            </div>
            <div class="tip-cost">{en.tools.costs[id]}</div>
            <div class="tip-hint">{en.tools.hints[id]}</div>
          </div>
        </div>
      {/each}
    {/each}
  </div>
</div>

<style>
  .bar {
    position: relative;
    /* Tool tips rise above the density picker while it is shown. */
    --tip-lift: 12px;
  }

  .bar.zoning {
    --tip-lift: 66px;
  }

  .picker {
    position: absolute;
    left: 50%;
    bottom: calc(100% + 8px);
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
    margin: 0 5px;
    background: var(--hud-divider);
  }

  .slot {
    position: relative;
  }

  .tool {
    width: 40px;
    height: 40px;
    padding: 0;
    color: var(--hud-muted);
  }

  .tool.active {
    background: rgb(90 169 255 / 0.22);
    box-shadow: inset 0 0 0 1.5px var(--hud-active);
    color: var(--hud-text);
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
    max-width: 240px;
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
