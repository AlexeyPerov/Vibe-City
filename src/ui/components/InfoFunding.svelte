<script lang="ts">
  import { BALANCE } from '../../core/config/balance.ts';
  import { dateOf } from '../../core/sim/clock.ts';
  import type { BuildingDetails, BuildingFundingEffect, BuildingFundingView } from '../../game/ui-bridge.ts';
  import { formatMoney, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { kindTitle } from '../i18n/kinds.ts';
  import { getHud } from '../session-context.ts';
  import MarkedRange from './MarkedRange.svelte';

  /**
   * The building window's funding (P3-13, GAME_DESIGN proto-3 §3, §16): one building's own funding — staff
   * and, for schools and health, buses or ambulances — with what it costs and gives now and, while a slider
   * moves, after the change (`buildingFundingPreview`: the command's validation and the systems' functions),
   * and its department's strike. Releasing a slider sends `setBuildingFunding`.
   */
  let { building }: { building: BuildingDetails & { funding: BuildingFundingView } } = $props();

  const { bridge, snapshot } = getHud();
  const snap = $derived(snapshot.current);
  const t = en.buildingFunding;
  const { min, max, step } = BALANCE.buildingFunding;

  type Part = 'funding' | 'fleetFunding';
  /** A value the player is dragging or has just set while the command waits for the next tick. */
  interface Draft {
    id: number;
    value: number;
    tick: number;
    editing: boolean;
  }
  let drafts: Partial<Record<Part, Draft>> = $state({});

  const f = $derived(building.funding);
  const service = $derived(building.facility?.service ?? null);
  const name = $derived(kindTitle(f.kind));

  function shown(part: Part): number {
    const d = drafts[part];
    if (d && d.id === f.id && (d.editing || (d.tick === snap.tick && snap.pendingCommands > 0))) return d.value;
    return f[part];
  }

  const staff = $derived(shown('funding'));
  const fleet = $derived(shown('fleetFunding'));
  /** The figures after the change while a slider shows another value than the building has. */
  const preview: BuildingFundingEffect | null = $derived.by(() => {
    if (staff === f.funding && fleet === f.fleetFunding) return null;
    const result = bridge.buildingFundingPreview(f.id, f.fleet === null ? { funding: staff } : { funding: staff, fleetFunding: fleet });
    return 'id' in result ? result : null;
  });

  function onInput(part: Part, event: Event & { currentTarget: HTMLInputElement }) {
    drafts[part] = { id: f.id, value: event.currentTarget.valueAsNumber, tick: snap.tick, editing: true };
  }

  function onChange(part: Part, event: Event & { currentTarget: HTMLInputElement }) {
    const value = event.currentTarget.valueAsNumber;
    bridge.setBuildingFunding(f.id, { [part]: value });
    drafts[part] = { id: f.id, value, tick: bridge.snapshot.tick, editing: false };
  }

  const gives = (e: Pick<BuildingFundingEffect, 'capacity' | 'radius'>): string => t.givesValue(f.kind, service, e.capacity, e.radius);
</script>

<section class="funding" aria-label={t.title} data-testid="building-funding">
  <div class="row">
    <label for="building-staff" data-tip={t.staffHint(service)}>{t.staff(service)}</label>
    <MarkedRange
      id="building-staff"
      {min}
      {max}
      {step}
      value={staff}
      mark={BALANCE.funding.default}
      label={t.slider(name, t.staff(service))}
      valuetext={`${staff}%`}
      testid="building-funding-staff"
      oninput={(e) => onInput('funding', e)}
      onchange={(e) => onChange('funding', e)}
    />
    <output class="level num" for="building-staff" data-testid="building-funding-staff-level">{staff}%</output>
  </div>
  {#if f.fleet !== null}
    <div class="row">
      <label for="building-fleet" data-tip={t.fleetHint(service)}>{t.fleet(service)}</label>
      <MarkedRange
        id="building-fleet"
        {min}
        {max}
        {step}
        value={fleet}
        mark={BALANCE.funding.default}
        label={t.slider(name, t.fleet(service))}
        valuetext={`${fleet}%`}
        testid="building-funding-fleet"
        oninput={(e) => onInput('fleetFunding', e)}
        onchange={(e) => onChange('fleetFunding', e)}
      />
      <output class="level num" for="building-fleet" data-testid="building-funding-fleet-level">{fleet}%</output>
    </div>
  {/if}
  <dl>
    <dt>{t.upkeep}</dt>
    <dd class="num" data-testid="building-funding-upkeep">
      {en.budget.perMonth(formatMoney(f.upkeep))}
      {#if preview}<span class="arrow" data-tip={en.budget.previewHint}>→ {en.budget.perMonth(formatMoney(preview.upkeep))}</span>{/if}
      {#if !preview && f.upkeep !== f.upkeepFull}<span class="muted">({en.budget.ofFull(formatMoney(f.upkeepFull))})</span>{/if}
    </dd>
    <dt>{t.gives(f.kind, service)}</dt>
    <dd class="num" data-testid="building-funding-gives">
      {gives(f)}
      {#if preview}<span class="arrow">→ {gives(preview)}</span>{/if}
    </dd>
  </dl>
  {#if f.strikeState && service}
    <p class="bad" data-tip={en.budget.strikeHint(service)} data-testid="building-strike">
      {t.strike(en.services.names[service], formatMonthYear(dateOf(f.strikeState.untilTick)))}
    </p>
  {/if}
  <p class="small">
    {f.department && f.departmentLevel !== null ? t.department(en.budget.departments[f.department], f.departmentLevel) : t.plantNote}.
    {#if f.department && f.departmentOwn !== null && f.departmentOwn !== f.departmentLevel}<span data-testid="building-funding-risks">{t.departmentRisks(f.department, f.departmentOwn)}.</span>{/if}
    {f.department ? t.hint : t.plantHint}
  </p>
</section>

<style>
  .funding {
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--hud-divider);
  }

  .row {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr) 40px;
    align-items: center;
    column-gap: 8px;
    margin-bottom: 6px;
  }

  label {
    color: var(--hud-muted);
  }

  .level {
    font-weight: 700;
    text-align: right;
  }

  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 12px;
    margin: 2px 0 0;
  }

  dt {
    color: var(--hud-muted);
  }

  dd {
    margin: 0;
    text-align: right;
  }

  .arrow {
    margin-left: 4px;
    color: var(--hud-active);
    font-weight: 650;
  }

  .muted {
    color: var(--hud-muted);
  }

  p {
    margin: 4px 0 0;
  }

  .bad {
    color: var(--hud-bad);
    font-weight: 600;
  }

  .small {
    color: var(--hud-muted);
    font-size: 12px;
  }
</style>
