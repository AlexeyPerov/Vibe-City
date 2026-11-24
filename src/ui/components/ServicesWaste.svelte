<script lang="ts">
  import type { ToolId } from '../../game/tools/index.ts';
  import type { FacilityCount, ParksView, WasteView } from '../../game/ui-management.ts';
  import type { OverlayMode } from '../../render/overlay-modes.ts';
  import { formatCount, formatShare } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import CardActions from './CardActions.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    waste: WasteView;
    parks: ParksView;
    /** "1 working, 1 no power". */
    statusText: (statuses: FacilityCount['statuses']) => string;
    /** The cards' actions (the services window closes and does them). */
    onbuild: (tool: ToolId) => void;
    onmap: (map: OverlayMode) => void;
    onfunding: () => void;
  }

  let { waste, parks, statusText, onbuild, onmap, onfunding }: Props = $props();

  const t = en.services;
  const caps = $derived(waste.capacities);
  const fill = $derived(waste.landfillFill);
  const last = $derived(waste.lastMonth);
  const lift = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 1 });
</script>

<div class="grid">
  <section class="card" aria-labelledby="services-waste" data-testid="services-waste">
    <header>
      <h3 id="services-waste"><Icon name="waste" size={22} />{t.wasteTitle}</h3>
      <span class="funding num">{t.funding(waste.funding)}</span>
    </header>
    <dl>
      <dt>{t.generation}</dt>
      <dd class="num" data-testid="waste-generation">
        {t.units(formatCount(Math.round(waste.generation)))}
        {#if waste.recycledNow >= 0.5}<small>{t.recycledNow(formatCount(Math.round(waste.recycledNow)))}</small>{/if}
      </dd>
      <dt>{t.recycling}</dt>
      <dd data-testid="waste-recycling">
        <span class="num">{t.recyclingShare(caps.recycling.share)}</span>
        <small>{t.recyclingServes(formatCount(caps.recycling.served), formatCount(caps.recycling.population))} · {t.plants(waste.recycling.buildings, ...t.recyclingCenters)}{#if waste.recycling.buildings > 0}: {statusText(waste.recycling.statuses)}{/if}</small>
      </dd>
      <dt>{t.handling}</dt>
      <dd>
        <ul class="parts">
          <li>
            {t.incineration} <span class="num">{formatCount(caps.incineration)}</span>
            <small>{t.plants(waste.wasteToEnergy.buildings, ...t.wasteToEnergy)}{#if waste.wasteToEnergy.buildings > 0}: {statusText(waste.wasteToEnergy.statuses)} · {t.powerNow(formatCount(waste.power))}{/if}</small>
          </li>
          <li>{t.intake} <span class="num" data-testid="waste-intake">{formatCount(caps.intake)}</span></li>
        </ul>
      </dd>
      <dt>{t.landfill}</dt>
      <dd data-testid="waste-landfill">
        {#if caps.landfillTiles > 0}
          <span class="bar" aria-hidden="true"><span style:width={`${Math.min(1, fill) * 100}%`}></span></span>
          <span class="num">{formatShare(fill)}</span>
          <small class="num">{t.landfillTiles(caps.landfillTiles)} · {t.landfillFill(formatCount(caps.landfillStored), formatCount(caps.landfillCapacity))} · {t.landfillFree(formatCount(caps.landfillFree))}</small>
        {:else}
          <span class="muted">{t.noLandfill}</span>
        {/if}
      </dd>
      <dt>{t.street}</dt>
      <dd class="num" data-testid="waste-street">
        {t.streetUnits(formatCount(waste.street))}
        {#if waste.unreachable > 0}<small class="warn">{t.unreachable(formatCount(waste.unreachable))}</small>{/if}
      </dd>
      <dt>{t.lastMonth}</dt>
      <dd data-testid="waste-last-month">
        {#if last}
          <small class="num flow">
            {formatCount(last.generated)} {t.flowGenerated} · {formatCount(last.recycled)} {t.flowRecycled} · {formatCount(last.burned)} {t.flowBurned} ·
            {formatCount(last.landfilled)} {t.flowLandfilled} · {formatCount(last.decomposed)} {t.flowDecomposed} · {formatCount(last.street)} {t.flowLeft}
          </small>
        {:else}
          <small class="muted">{t.lastMonthNone}</small>
        {/if}
      </dd>
    </dl>
    <CardActions id="services-waste" buildHint={en.tools.names.landfill} onbuild={() => onbuild('landfill')} onmap={() => onmap('waste')} {onfunding} />
  </section>

  <section class="card" aria-labelledby="services-parks" data-testid="services-parks">
    <header>
      <h3 id="services-parks"><Icon name="park" size={22} />{t.parksTitle}</h3>
      <span class="funding num">{t.funding(parks.funding)}</span>
    </header>
    {#if parks.buildings > 0}
      <p class="status">{t.parksCount(parks.parks, parks.plazas)}: {statusText(parks.statuses)}</p>
    {:else}
      <p class="status muted">{t.noParks}</p>
    {/if}
    <dl>
      <dt>{t.lift}</dt>
      <dd data-testid="parks-lift">
        {#if parks.tiles > 0}
          <span>{t.liftValue(formatCount(parks.tiles), lift(parks.mean), lift(parks.max))}</span>
        {:else}
          <span class="muted">{t.noLift}</span>
        {/if}
      </dd>
    </dl>
    <p class="note">{t.liftCap(parks.cap, parks.neglected)}</p>
    <CardActions id="services-parks" buildHint={en.tools.names['place-park']} onbuild={() => onbuild('place-park')} onmap={() => onmap('parks')} {onfunding} />
  </section>
</div>

<style>
  /* Like the service cards: one column in the side panel, two where there is room. */
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
    gap: 12px;
    margin-top: 12px;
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
    margin-bottom: 8px;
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
    margin: 0 0 8px;
    font-size: 12px;
  }

  .muted {
    color: var(--hud-muted);
  }

  dl {
    display: grid;
    grid-template-columns: 96px 1fr;
    gap: 6px 10px;
    margin: 0;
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

  small {
    color: var(--hud-muted);
    font-size: 11px;
  }

  small.warn {
    color: var(--hud-warn);
  }

  .parts {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .parts small {
    display: block;
  }

  .flow {
    line-height: 1.5;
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
    background: var(--hud-warn);
  }

  .note {
    margin: 8px 0 0;
    color: var(--hud-muted);
    font-size: 12px;
  }
</style>
