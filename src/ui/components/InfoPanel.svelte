<script lang="ts">
  import type { TileDetails } from '../../game/ui-bridge.ts';
  import { cssColor, LANDFILL_COLOR, POLLUTION_FULL, WATER_POLLUTION_FULL } from '../../render/overlay-modes.ts';
  import { formatCount, formatMoney } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import DesirabilityBreakdown from './DesirabilityBreakdown.svelte';
  import GrowthBlockers from './GrowthBlockers.svelte';
  import Icon from './Icon.svelte';
  import InfoFacility from './InfoFacility.svelte';
  import InfoFunding from './InfoFunding.svelte';
  import InfoLandfill from './InfoLandfill.svelte';
  import InfoSection from './InfoSection.svelte';
  import InfoStation from './InfoStation.svelte';
  import InfoZone from './InfoZone.svelte';

  let { tile }: { tile: TileDetails } = $props();

  const { bridge } = getHud();
  const t = en.info;
  const d = en.inspect;

  const b = $derived(tile.building);
  const zoneColor = $derived(tile.zone ? `var(--zone-${tile.zone.toLowerCase()})` : 'var(--hud-faint)');
  const kindColor = $derived(
    b && (b.kind === 'R' || b.kind === 'C' || b.kind === 'I') ? `var(--zone-${b.kind.toLowerCase()})` : 'var(--hud-accent)',
  );
  /**
   * Power and water as the land section reads them: a resource the building does not take counts as had, so a coal
   * plant without water is not a warning (P4-09 playtest); a lot and R/C/I take both.
   */
  const hasPower = $derived(tile.power || (b !== null && !b.takes.power));
  const hasWater = $derived(tile.water || (b !== null && !b.takes.water));
  /** What stands on the tile: the building, the landfill, the road, the lot, trees or open land. */
  const name = $derived(
    b ? t.buildings[b.kind]
    : tile.landfill ? d.landfill
    : tile.road ? t.roads[tile.road]
    : tile.zone ? t.lot(en.zones[tile.zone])
    : tile.tree ? t.trees
    : t.openLand,
  );
</script>

<aside class="info hud-panel" aria-label={t.title} data-testid="info-panel">
  <header style:--kind={b ? kindColor : 'var(--hud-text)'}>
    <h2>
      <span class="name" data-testid="info-title">{name}</span>
      <span class="coords num" data-testid="info-coords">{t.coords(tile.x, tile.y)}</span>
    </h2>
    <button type="button" class="hud-button" aria-label={t.close} onclick={() => bridge.clearSelection()}>
      <Icon name="close" size={16} />
    </button>
  </header>

  <dl>
    <dt>{t.zone}</dt>
    <dd>
      <span class="swatch" style:background={tile.landfill ? cssColor(LANDFILL_COLOR) : zoneColor}></span>{tile.landfill ? d.landfill : tile.zone ? en.zones[tile.zone] : t.noZone}
    </dd>
    {#if tile.density}
      <dt>{d.density}</dt>
      <dd data-testid="info-density" data-density={tile.density.density}>{d.densityValue(tile.density)}</dd>
    {/if}
    {#if tile.road}
      <dt>{t.road}</dt>
      <dd>
        {t.roads[tile.road]}
        {#if tile.road === 'road' && !tile.roadConnected}<span class="bad">({t.roadDisconnected})</span>{/if}
      </dd>
    {:else}
      <dt>{t.access}</dt>
      <dd class={tile.access ? 'good' : 'bad'} data-testid="info-access">{tile.access ? t.yes : t.no}</dd>
    {/if}
    {#if tile.tree && !b}
      <dt>{t.tree}</dt>
      <dd>{t.yes}</dd>
    {/if}
  </dl>
  {#if tile.density?.above}<p class="note warn" data-testid="info-density-above">{d.densityAbove}</p>{/if}
  {#if tile.pile > 0}<p class="note warn" data-testid="info-pile">{d.pile(tile.pile)}</p>{/if}
  {#if tile.landfill}<InfoLandfill landfill={tile.landfill} />{/if}

  {#if b}
    <section class="building" data-testid="info-building">
      <div class="badges">
        {#if b.stage !== null}<span class="badge">{t.stage(b.stage)}</span>{/if}
        <span class={['badge', b.state]}>{t.states[b.state]}</span>
      </div>
      {#if b.abandonCause === 'fire'}<p class="note bad">{d.abandonedFire}</p>{/if}
      {#if b.abandonCause === 'explosion'}<p class="note bad" data-testid="info-ruin">{d.ruinExploded}</p>{/if}
      {#if b.abandonCause === 'sinkhole'}<p class="note bad" data-testid="info-ruin">{d.ruinSinkhole}</p>{/if}
      {#if b.state === 'active' && b.wear?.ended}<p class="note bad" data-testid="info-worn-out">{d.wornOut}</p>{/if}
      <dl>
        {#if b.capacityUnit}
          <dt>{b.capacityUnit === 'residents' ? t.residents : t.jobs}</dt>
          <dd class="num" data-testid="info-capacity">{formatCount(b.capacity)}</dd>
        {/if}
        {#if b.output}
          <dt>{t.output[b.output.resource]}</dt>
          <dd class="num" data-testid="info-output">
            {t.outputValue(b.output.resource, b.output.capacity, b.output.nominal)}
            <span class={b.output.working ? 'good' : 'bad'}>{b.output.working ? t.working : t.notWorking}</span>
            {#if b.output.polluted}<span class="sub bad" data-testid="info-polluted">{t.pumpPolluted}</span>{/if}
          </dd>
        {/if}
        {#if b.wear && b.state === 'active'}
          <dt>{t.condition}</dt>
          <dd class="num" data-testid="info-condition">
            <span class={b.wear.condition <= 10 ? 'bad' : b.wear.condition <= 25 ? 'warn' : ''}>{t.conditionValue(b.wear.condition, b.wear.yearsLeft, b.wear.ended)}</span>
            {#if b.wear.output < 1 || b.wear.upkeep > 1}<span class="sub">{t.wearEffect(b.wear.output, b.wear.upkeep)}</span>{/if}
          </dd>
        {/if}
        {#if b.class === 'utility' && !b.funding && b.state !== 'abandoned'}
          <dt>{t.upkeep}</dt>
          <dd class="num">{t.perMonth(formatMoney(b.upkeep))}</dd>
        {/if}
        {#if b.readyInDays !== null}
          <dt>{t.readyIn}</dt>
          <dd class="num">{t.days(b.readyInDays)}</dd>
        {:else}
          <dt>{t.age}</dt>
          <dd class="num">{t.months(b.ageMonths)}</dd>
        {/if}
        {#if b.troubleMonths > 0}
          <dt>{t.trouble}</dt>
          <dd class="num bad">{t.months(b.troubleMonths)}</dd>
        {/if}
      </dl>
      <!-- A ruin (P4-03) does not work, take funding or cost upkeep: only its note says what to do. -->
      {#if b.station}<InfoStation building={b} />{/if}
      {#if b.class === 'civic' && b.state !== 'abandoned'}<InfoFacility building={b} />{/if}
      {#if b.funding && b.state !== 'abandoned'}<InfoFunding building={{ ...b, funding: b.funding }} />{/if}
    </section>
  {/if}

  <!--
    What the player asks first — why the lot or the building does not grow — right after what stands
    there; the services, indicators and land fold below it on a short window (UX review Medium 7).
  -->
  {#if tile.growth}
    <GrowthBlockers growth={tile.growth} building={b} zone={tile.zone} />
  {/if}

  {#if b?.zoneInfo}<InfoZone info={b.zoneInfo} shortage={tile.shortage} />{/if}

  <InfoSection
    id="land"
    title={d.sections.land}
    summary={d.landSummary(hasPower, hasWater, tile.desirability)}
    tone={(b || tile.zone) && !(hasPower && hasWater) ? 'warn' : 'muted'}
  >
    <div class="flags">
      <span class={['flag', { on: tile.power }]} data-testid="info-power">
        <Icon name="power" size={14} />{t.power}
      </span>
      <span class={['flag', 'water', { on: tile.water }]} data-testid="info-water">
        <Icon name="water" size={14} />{t.water}
      </span>
      {#if b && (b.powerUse > 0 || b.waterUse > 0)}
        <span class="uses num" data-testid="info-uses">{t.uses}: {t.use(b.powerUse, b.waterUse)}</span>
      {/if}
    </div>
    <ul class="networks" data-testid="info-networks">
      <li class="num" data-testid="info-grid">{t.gridLine(tile.networks.grid)}</li>
      {#if tile.networks.powerCause}<li class="bad" data-testid="info-power-cause">{t.cause(tile.networks.powerCause)}</li>{/if}
      <li class="num" data-testid="info-water-network">{t.waterLine(tile.networks.water)}</li>
      {#if tile.networks.waterCause}<li class="bad" data-testid="info-water-cause">{t.cause(tile.networks.waterCause)}</li>{/if}
      {#if tile.networks.pipe}<li class={tile.networks.pipe === 'broken' ? 'bad' : ''} data-testid="info-pipe">{t.pipeUnder(tile.networks.pipe)}</li>{/if}
      {#if tile.networks.powerLine}<li data-testid="info-line">{t.lineHere}</li>{/if}
    </ul>
    <div class="meter" data-testid="info-desirability">
      <span>{t.desirability}</span>
      <span class="track"><span class="fill good-fill" style:width={`${tile.desirability}%`}></span></span>
      <span class="num value">{tile.desirability}</span>
    </div>
    {#if tile.breakdown}<DesirabilityBreakdown breakdown={tile.breakdown} shortage={tile.shortage} />{/if}
    <div class="meter" data-testid="info-pollution">
      <span>{t.pollution}</span>
      <span class="track"><span class="fill bad-fill" style:width={`${Math.min(100, (tile.pollution * 100) / POLLUTION_FULL)}%`}></span></span>
      <span class="num value">{tile.pollution}</span>
    </div>
    <div class="meter" data-testid="info-water-pollution">
      <span>{t.waterPollution}</span>
      <span class="track"><span class={['fill', tile.waterPollution < 0 ? 'good-fill' : 'bad-fill']} style:width={`${Math.min(100, (Math.abs(tile.waterPollution) * 100) / WATER_POLLUTION_FULL)}%`}></span></span>
      <span class="num value">{tile.waterPollution}</span>
    </div>
  </InfoSection>
</aside>

<style>
  .info {
    box-sizing: border-box;
    /* 290 px of content, as before, plus padding and border; a side panel's width while it stacks into its column. */
    width: var(--info-w, 316px);
    /* Set by the HUD: below the notices, shorter while the city summary is open (padding included). */
    max-height: var(--info-max, calc(100vh - 150px));
    overflow-y: auto;
    padding: 10px 12px 12px;
  }

  .note {
    margin: 4px 0 0;
    font-size: 12px;
  }

  .warn {
    color: var(--hud-warn);
  }

  .networks {
    margin: 4px 0 6px;
    padding: 0;
    list-style: none;
    font-size: 12px;
    color: var(--hud-muted);
  }

  .networks li + li {
    margin-top: 2px;
  }

  .sub {
    display: block;
    color: var(--hud-muted);
    font-size: 11px;
  }

  header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    margin: -2px -4px 6px 0;
  }

  h2 {
    display: flex;
    flex-direction: column;
    margin: 0;
    min-width: 0;
    font-size: 14px;
    font-weight: 650;
    line-height: 1.25;
  }

  .name {
    color: var(--kind);
  }

  .coords {
    color: var(--hud-faint);
    font-size: 11px;
    font-weight: 500;
  }

  .hud-button {
    min-width: 26px;
    height: 26px;
    padding: 0;
    color: var(--hud-muted);
  }

  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 3px 12px;
    margin: 0;
  }

  dt {
    color: var(--hud-muted);
  }

  dd {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin: 0;
    text-align: right;
    justify-content: flex-end;
  }

  .swatch {
    width: 9px;
    height: 9px;
    border-radius: 3px;
  }

  section {
    margin-top: 9px;
    padding-top: 8px;
    border-top: 1px solid var(--hud-divider);
  }

  .badges {
    display: flex;
    gap: 5px;
    margin: 0 0 7px;
  }

  .badge {
    padding: 1px 7px;
    border-radius: 10px;
    background: rgb(255 255 255 / 0.08);
    font-size: 11px;
  }

  .badge.active {
    color: var(--hud-good);
  }

  .badge.construction {
    color: var(--hud-warn);
  }

  .badge.abandoned {
    color: var(--hud-bad);
  }

  .good {
    color: var(--hud-good);
  }

  .bad {
    color: var(--hud-bad);
  }

  .flags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
  }

  .uses {
    color: var(--hud-muted);
    font-size: 12px;
  }

  .flag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px 2px 6px;
    border-radius: 10px;
    background: rgb(255 255 255 / 0.06);
    color: var(--hud-faint);
    font-size: 12px;
    text-decoration: line-through;
  }

  .flag.on {
    color: var(--hud-warn);
    background: rgb(255 198 92 / 0.12);
    text-decoration: none;
  }

  .flag.water.on {
    color: var(--hud-info);
    background: rgb(124 196 255 / 0.12);
  }

  .meter {
    display: grid;
    grid-template-columns: 92px 1fr 26px;
    align-items: center;
    gap: 8px;
    margin-top: 3px;
    color: var(--hud-muted);
  }

  .track {
    height: 6px;
    border-radius: 3px;
    background: rgb(255 255 255 / 0.08);
    overflow: hidden;
  }

  .fill {
    display: block;
    height: 100%;
    border-radius: 3px;
  }

  .good-fill {
    background: var(--hud-good);
  }

  .bad-fill {
    background: #b58b6b;
  }

  .value {
    color: var(--hud-text);
    text-align: right;
  }
</style>
