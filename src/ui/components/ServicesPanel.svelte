<script lang="ts">
  import { onMount } from 'svelte';
  import type { FacilityStatus } from '../../core/contracts.ts';
  import type { ServiceKind } from '../../core/types.ts';
  import { FACILITY_STATUSES, type FacilityCount, type ServiceView, type UnservedReason } from '../../game/ui-management.ts';
  import type { ToolId } from '../../game/tools/index.ts';
  import type { OverlayMode } from '../../render/overlay-modes.ts';
  import { CONTEXT_MAP, pickTool, SERVICE_TOOL, showMap } from '../actions.ts';
  import { formatCount, formatShare } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import type { BudgetTab } from '../i18n/management.ts';
  import { getHud } from '../session-context.ts';
  import CardActions from './CardActions.svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  import ServicesWaste from './ServicesWaste.svelte';
  import SidePanel from './SidePanel.svelte';

  /** `onBudget`: opens the budget on a tab in place of this panel (a card's Funding button). */
  let { onclose, onBudget }: { onclose: () => void; onBudget: (tab: BudgetTab) => void } = $props();

  const { bridge, snapshot, tools } = getHud();
  const view = $derived(snapshot.current.services);
  const t = en.services;

  // While the panel is open every snapshot carries its data (P2-10).
  onMount(() => bridge.watch('services'));

  const ICONS: Record<ServiceKind, IconName> = { police: 'police', fire: 'fire', education: 'school', health: 'hospital' };
  const REASONS: readonly UnservedReason[] = ['out_of_range', 'over_capacity', 'not_working', 'no_road'];

  /** "1 working, 1 no power" — only the statuses that occur. */
  function statusText(statuses: FacilityCount['statuses']): string {
    const parts = FACILITY_STATUSES.filter((s: FacilityStatus) => statuses[s] > 0).map((s) => `${formatCount(statuses[s])} ${t.statuses[s]}`);
    return t.statusList(parts);
  }

  function unit(s: ServiceView): string {
    return t.unitNames[s.service];
  }

  /**
   * Build picks the tool with its map and closes the panel: placing wants the whole map. Show map keeps
   * the panel open beside the map, so the card's numbers and the map are read together (P2-D54).
   */
  function build(tool: ToolId) {
    pickTool({ bridge, tools }, tool, CONTEXT_MAP[tool] ?? null);
    onclose();
  }

  function map(mode: OverlayMode) {
    showMap({ bridge }, mode);
  }

  /** The budget takes this panel's place, on its Funding tab. */
  function funding() {
    onBudget('funding');
  }
</script>

{#snippet bar(share: number, kind: 'coverage' | 'load')}
  <span class={['bar', kind]} aria-hidden="true"><span style:width={`${Math.min(1, share) * 100}%`}></span></span>
{/snippet}

<SidePanel title={t.title} {onclose} testid="services-panel">
  <p class="intro">{t.intro}</p>
  {#if view}
    <div class="grid">
      {#each view.services as s (s.service)}
        <section class="card" aria-labelledby={`service-${s.service}`} data-testid={`service-${s.service}`}>
          <header>
            <h3 id={`service-${s.service}`}><Icon name={ICONS[s.service]} size={22} />{t.names[s.service]}</h3>
            <span class="funding num">{t.funding(s.funding)}</span>
          </header>
          {#if s.facilities > 0}
            <p class="status">{t.buildings(s.service, s.facilities)}: {statusText(s.statuses)}</p>
          {:else}
            <p class="status muted">{t.noBuildings(s.service)}</p>
          {/if}
          <dl>
            <dt>{t.coverage}</dt>
            <dd data-testid={`service-${s.service}-served`}>
              {#if s.demand > 0}
                {@render bar(s.coverage, 'coverage')}
                <span class="num">{formatShare(s.coverage)}</span>
                <small class="num">{t.servedOf(formatCount(s.served), formatCount(s.demand), t.servedUnits[s.service])}</small>
              {:else}
                <span class="muted">{t.noDemand}</span>
              {/if}
            </dd>
            <dt>{t.capacity}</dt>
            <dd class="num" data-testid={`service-${s.service}-capacity`}>{t.capacityOf(formatCount(s.capacity), formatCount(s.nominal))} <small>{unit(s)}</small></dd>
            <dt>{t.load}</dt>
            <dd data-testid={`service-${s.service}-load`}>
              {#if s.load !== null}
                {@render bar(s.load, 'load')}<span class="num">{formatShare(s.load)}</span>
              {:else}—{/if}
            </dd>
            {#if s.grade !== null}
              <dt>{t.grade}</dt>
              <dd class="num" data-testid={`service-${s.service}-grade`} data-tip={t.gradeHint(s.service)}>{t.gradeOf(s.grade)}</dd>
            {/if}
          </dl>
          {#if s.demand > s.served}
            <p class="unserved-title">{t.unservedTitle}</p>
            <ul class="unserved" data-testid={`service-${s.service}-unserved`}>
              {#each REASONS as r (r)}
                {#if s.unserved[r] > 0}
                  <li data-tip={t.unservedHintOf(s.service, r)} data-reason={r}><span class="num">{formatCount(s.unserved[r])}</span> {t.unservedOf(s.service, r)}</li>
                {/if}
              {/each}
            </ul>
          {:else if s.demand > 0}
            <p class="ok">{t.allServed}</p>
          {/if}
          <CardActions
            id={`service-${s.service}`}
            buildHint={en.tools.names[SERVICE_TOOL[s.service]]}
            onbuild={() => build(SERVICE_TOOL[s.service])}
            onmap={() => map(s.service)}
            onfunding={funding}
          />
        </section>
      {/each}
    </div>
    <ServicesWaste waste={view.waste} parks={view.parks} {statusText} onbuild={build} onmap={map} onfunding={funding} />
  {/if}
</SidePanel>

<style>
  .intro {
    margin: 0 0 12px;
    color: var(--hud-muted);
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
    gap: 12px;
  }

  .card {
    padding: 10px 12px;
    border: 1px solid var(--hud-divider);
    border-radius: var(--hud-radius-sm);
    background: rgb(255 255 255 / 0.03);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  h3 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 14px;
    font-weight: 650;
  }

  .funding {
    color: var(--hud-muted);
    font-size: 12px;
  }

  .status {
    margin: 6px 0 8px;
    font-size: 12px;
  }

  .muted {
    color: var(--hud-muted);
  }

  dl {
    display: grid;
    grid-template-columns: 72px 1fr;
    gap: 4px 10px;
    margin: 0;
    align-items: center;
  }

  dt {
    color: var(--hud-muted);
    font-size: 12px;
  }

  dd {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    margin: 0;
  }

  dd small {
    color: var(--hud-muted);
    font-size: 11px;
  }

  .bar {
    position: relative;
    width: 70px;
    height: 6px;
    border-radius: 3px;
    background: rgb(255 255 255 / 0.1);
    overflow: hidden;
  }

  .bar span {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: 3px;
    background: var(--hud-good);
  }

  .bar.load span {
    background: var(--hud-info);
  }

  .unserved-title {
    margin: 8px 0 2px;
    color: var(--hud-warn);
    font-size: 12px;
    font-weight: 600;
  }

  .unserved {
    margin: 0;
    padding-left: 16px;
    font-size: 12px;
  }

  .ok {
    margin: 8px 0 0;
    color: var(--hud-good);
    font-size: 12px;
  }
</style>
