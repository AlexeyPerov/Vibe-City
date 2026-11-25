<script lang="ts">
  import type { BuildingDetails } from '../../game/ui-bridge.ts';
  import { en } from '../i18n/en.ts';

  /** Status, funding, capacity and load of a civic building; what a park adds around it (P2-11). */
  let { building }: { building: BuildingDetails } = $props();

  const t = en.inspect;
  const units = en.budget.capacityUnits;
  const f = $derived(building.facility);
  const park = $derived(building.park);
  const status = $derived(building.status ?? 'working');
  const department = $derived(f?.department ?? (park ? 'parks' : null));
  const fix = $derived(t.fix(status));
  const striking = $derived(status === 'working' && (building.funding?.strikeState ?? null) !== null);
  const unit = $derived(f?.service ? units[f.service] : building.kind === 'recycling_center' ? t.recyclingUnits : t.wasteUnits);
  /** Need in its reach that other buildings of the service serve: served here + there + unserved = in reach. */
  const others = $derived(
    f && f.served !== null && f.demandInReach !== null ? Math.max(0, f.demandInReach - f.served - (f.unservedInReach ?? 0)) : 0,
  );
</script>

<section aria-label={t.status} data-testid="info-facility" data-status={status}>
  <!-- A working building of a striking department works at 20 %: said at the top (P3-14), the date by its funding. -->
  <p class={['status', status === 'working' ? (striking ? 'warn' : 'good') : status === 'construction' ? 'warn' : 'bad']} data-testid="info-status">
    {striking ? t.statusStrike : t.statusText(status, department)}
  </p>
  {#if fix}<p class="fix" data-testid="info-fix">{fix}</p>{/if}
  <dl>
    {#if department && !building.funding}
      <dt>{t.funding}</dt>
      <dd class="num" data-testid="info-funding">{f?.funding ?? park?.funding}%</dd>
    {/if}
    {#if f && f.nominal > 0}
      <dt>{t.capacity}</dt>
      <dd class="num" data-testid="info-facility-capacity">{t.capacityValue(f.effective, f.nominal, unit)}</dd>
    {/if}
    {#if f?.power}
      <dt>{t.power}</dt>
      <dd class="num" data-testid="info-facility-power">{t.powerValue(f.power)}</dd>
    {/if}
    {#if f && f.served !== null && f.demandInReach !== null}
      <dt>{t.serves}</dt>
      <dd class="num" data-testid="info-serves">{t.servesValue(f.served, f.demandInReach, unit)}</dd>
    {/if}
    {#if f && f.grade !== null && f.places !== null && f.users !== null}
      <dt>{t.grade}</dt>
      <dd class="num" data-testid="info-grade">{t.gradeValue(f.grade, f.places, f.users, unit)}</dd>
    {/if}
    <!-- A building with funding of its own shows its upkeep by its funding sliders (InfoFunding, P3-13). -->
    {#if !building.funding}
      <dt>{en.info.upkeep}</dt>
      <dd class="num" data-testid="info-upkeep">{t.upkeep(building.upkeep, building.upkeepFull)}</dd>
    {/if}
  </dl>
  {#if f && f.radius > 0}
    <p class="small">
      {f.service === 'police' || f.service === 'fire' ? t.fieldRadius(f.radius, f.service) : f.service ? t.placesRadius(f.radius, f.service) : t.reach(f.radius)}
    </p>
  {/if}
  {#if f && f.shortages.length > 0}<p class="small warn" data-testid="info-shortages">{t.worksWithout(f.shortages, f.service)}</p>{/if}
  {#if f && building.kind === 'recycling_center'}<p class="small">{t.recyclingNote}</p>{/if}
  {#if f?.service && others > 0}
    <p class="small" data-testid="info-others">{t.others(others, unit, f.service)}</p>
  {/if}
  {#if f && (f.unservedInReach ?? 0) > 0}
    <p class="small warn" data-testid="info-short">{t.short(f.unservedInReach ?? 0, unit)}</p>
  {/if}
  {#if f?.overloaded}
    <p class="small warn" data-testid="info-overloaded">{f.service ? t.overloaded(f.funding) : t.wasteOverloaded}</p>
  {/if}
  {#if park}
    <div class="park" data-testid="info-park">
      {#if park.neglected}<p class="warn" data-testid="info-run-down">{en.budget.runDown}</p>{/if}
      {#if status === 'working'}
        <p>{t.parkWorking(park)}</p>
        <p class="small">{t.parkRule(park)}</p>
        {#if park.lots > 0}<p class="small">{t.parkTerm(park)}</p>{/if}
      {:else}
        <p class="bad">{t.parkIdle(status)}</p>
        <p class="small">{t.parkRule(park)}</p>
        <p class="small">{t.parkLots(park.lots)}</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  section {
    margin-top: 8px;
  }

  p {
    margin: 0;
  }

  .status {
    font-weight: 600;
  }

  .fix {
    margin-top: 1px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .good {
    color: var(--hud-good);
  }

  .warn {
    color: var(--hud-warn);
  }

  .bad {
    color: var(--hud-bad);
  }

  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 12px;
    margin: 6px 0 0;
  }

  dt {
    color: var(--hud-muted);
  }

  dd {
    margin: 0;
    text-align: right;
  }

  .small {
    margin-top: 3px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .small.warn {
    color: var(--hud-warn);
  }

  .park {
    margin-top: 6px;
  }
</style>
