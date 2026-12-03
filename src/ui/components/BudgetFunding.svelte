<script lang="ts">
  import { BALANCE } from '../../core/config/balance.ts';
  import { totalExpenses } from '../../core/sim/economy.ts';
  import { fundingMax, type MonthReport } from '../../core/state.ts';
  import type { Department } from '../../core/types.ts';
  import type { DepartmentEffect, DepartmentView, OpenMonthView } from '../../game/ui-bridge.ts';
  import { dateOf } from '../../core/sim/clock.ts';
  import { formatCount, formatMoney, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  import MarkedRange from './MarkedRange.svelte';

  interface Props {
    /** At the current funding, in `DEPARTMENTS` order. */
    departments: DepartmentView[];
    open: OpenMonthView;
    last: MonthReport | null;
  }

  let { departments, open, last }: Props = $props();

  const { bridge, snapshot } = getHud();
  const snap = $derived(snapshot.current);
  const t = en.budget;
  const { min, step } = BALANCE.funding;
  // Lines without a funding slider: power and water have their departments since proto-4 (P4-00).
  const FIXED = ['roads', 'ordinances', 'loanInterest'] as const;
  const ICONS: Record<Department, IconName> = {
    police: 'police',
    fire: 'fire',
    education: 'school',
    health: 'hospital',
    parks: 'park',
    waste: 'waste',
    power: 'power',
    water: 'water',
  };

  /** A level the player is dragging or has just set while the command waits for the next tick. */
  interface Draft {
    value: number;
    tick: number;
    editing: boolean;
  }
  let drafts: Partial<Record<Department, Draft>> = $state({});

  function draftOf(d: DepartmentView): Draft | null {
    const draft = drafts[d.department];
    return draft && (draft.editing || (draft.tick === snap.tick && snap.pendingCommands > 0)) ? draft : null;
  }

  function shownLevel(d: DepartmentView): number {
    return draftOf(d)?.value ?? d.level;
  }

  /**
   * The level the network risks read: the one being set, else the department's own (`own`) — not the mean of its
   * plants, which the player (or the autoplayer) may fund one by one below it without any risk (P4-05).
   */
  function riskLevel(d: DepartmentView): number {
    return draftOf(d)?.value ?? d.own;
  }

  function onInput(d: Department, event: Event & { currentTarget: HTMLInputElement }) {
    drafts[d] = { value: event.currentTarget.valueAsNumber, tick: snap.tick, editing: true };
  }

  function onChange(d: Department, event: Event & { currentTarget: HTMLInputElement }) {
    const value = event.currentTarget.valueAsNumber;
    bridge.setFunding(d, value);
    drafts[d] = { value, tick: bridge.snapshot.tick, editing: false };
  }

  /** The figures at a level other than the current one: the core's own preview of the command. */
  function previewOf(d: DepartmentView, level: number): DepartmentEffect | null {
    return level === d.level ? null : bridge.fundingPreview(d.department, level);
  }

  function capacityText(value: number | null, d: Department): string {
    const unit = t.capacityUnits[d];
    return value === null ? '' : unit ? `${formatCount(value)} ${unit}` : formatCount(value);
  }
</script>

<section aria-labelledby="budget-funding">
  <h3 id="budget-funding">{t.fundingTitle}</h3>
  {#each departments as d (d.department)}
    {@const level = shownLevel(d)}
    {@const preview = previewOf(d, level)}
    <!-- Services strike by the mean of their buildings (P3-D14), the utilities by their own level (AP-36). -->
    {@const at = d.department === 'power' || d.department === 'water' || d.department === 'waste' ? riskLevel(d) : level}
    {@const name = t.departments[d.department]}
    <div class="dept" data-testid={`funding-row-${d.department}`}>
      <label for={`funding-${d.department}`}><Icon name={ICONS[d.department]} size={20} />{name}</label>
      <span class="slider">
        <MarkedRange
          id={`funding-${d.department}`}
          {min}
          max={fundingMax(d.department)}
          {step}
          value={level}
          mark={BALANCE.funding.default}
          label={t.fundingSlider(name)}
          valuetext={`${level}%`}
          testid={`funding-${d.department}`}
          oninput={(e) => onInput(d.department, e)}
          onchange={(e) => onChange(d.department, e)}
        />
      </span>
      <output class="level num" for={`funding-${d.department}`} data-testid={`funding-level-${d.department}`}>{level}%</output>
      <span class="upkeep num" data-testid={`funding-upkeep-${d.department}`}>
        {t.perMonth(formatMoney(d.upkeep))}
        {#if preview}<span class="arrow" data-tip={t.previewHint}>→ {t.perMonth(formatMoney(preview.upkeep))}</span>{/if}
      </span>
      <div class="detail">
        <p data-tip={t.capacityHints[d.department]} data-testid={`funding-capacity-${d.department}`}>
          {#if d.buildings === 0 && !d.capacityAtFull}
            <span class="muted">{t.noBuildings}</span>
          {:else}
            {#if d.capacity === null}
              {t.effect} <span class="num">{d.level}%</span>
              {#if preview}<span class="arrow num">→ {preview.level}%</span>{/if}
            {:else}
              {t.capacity} <span class="num">{capacityText(d.capacity, d.department)}</span>
              {#if preview}<span class="arrow num">→ {capacityText(preview.capacity, d.department)}</span>{/if}
              {#if d.capacityAtFull !== d.capacity}<span class="muted">({t.ofFull(formatCount(d.capacityAtFull ?? 0))})</span>{/if}
            {/if}
            <span class="muted">· {d.buildings > 0 ? t.working(preview ? preview.working : d.working, d.buildings) : t.landfillOnly}</span>
          {/if}
        </p>
        {#if d.strike}
          <p class="bad" data-tip={t.strikeHint(d.department)} data-testid={`funding-strike-${d.department}`}>
            {t.strikeUntil(formatMonthYear(dateOf(d.strike.untilTick)))}
          </p>
        {/if}
        {#if d.department === 'power' || d.department === 'water'}
          <!-- The networks at this level (P4-05, P4-07): sparks and bursts below 50 %, repairs above 90 %. -->
          <p class={at < BALANCE.incidents.spark.below ? 'bad' : 'muted'} data-testid={`funding-risk-${d.department}`}>{t.networkRisk(d.department, at)}</p>
        {/if}
        {#if !d.strike && d.buildings > 0 && at < 100 && t.strikeChance(d.department, at) !== null}
          <p class="muted" data-testid={`funding-strike-chance-${d.department}`}>{t.strikeChance(d.department, at)}</p>
        {/if}
        {#if d.department === 'parks' && d.buildings > 0 && level < BALANCE.parks.neglectedBelow}
          <p class="warn" data-testid="funding-run-down">{t.runDown}</p>
        {/if}
      </div>
    </div>
  {/each}
  <p class="hint">{t.fundingHint}</p>
</section>

<section aria-labelledby="budget-fixed">
  <h3 id="budget-fixed">{t.otherLines}</h3>
  <table>
    <tbody>
      {#each FIXED as line (line)}
        <tr><th scope="row">{t.expenseLines[line]}</th><td class="num">{t.perMonth(formatMoney(open.expenses[line]))}</td></tr>
      {/each}
      <tr class="total">
        <th scope="row">{t.totalExpenses}</th>
        <td class="num" data-testid="funding-total">
          {formatMoney(open.expensesTotal)}
          {#if last}<small>{t.lastMonthTotal(formatMoney(totalExpenses(last)))}</small>{/if}
        </td>
      </tr>
    </tbody>
  </table>
</section>

<style>
  .dept {
    display: grid;
    grid-template-columns: 116px minmax(90px, 1fr) 42px minmax(150px, auto);
    grid-template-areas:
      'name slider level upkeep'
      '. detail detail detail';
    align-items: center;
    column-gap: 10px;
    padding: 6px 0;
    border-bottom: 1px solid var(--hud-divider);
  }

  label {
    grid-area: name;
    display: flex;
    align-items: center;
    gap: 7px;
    font-weight: 600;
  }

  .slider {
    grid-area: slider;
    min-width: 0;
  }

  .level {
    grid-area: level;
    font-weight: 700;
    text-align: right;
  }

  .upkeep {
    grid-area: upkeep;
    text-align: right;
    white-space: nowrap;
  }

  .detail {
    grid-area: detail;
    margin: 2px 0 0;
    color: var(--hud-text);
    font-size: 12px;
  }

  .arrow {
    margin-left: 4px;
    color: var(--hud-active);
    font-weight: 650;
  }

  .muted {
    color: var(--hud-muted);
  }

  .detail p {
    margin: 0;
  }

  .detail .bad {
    color: var(--hud-bad);
  }

  .detail .warn {
    color: var(--hud-warn);
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  th {
    padding: 2px 0;
    text-align: left;
    font-weight: 400;
    color: var(--hud-muted);
  }

  td {
    text-align: right;
    white-space: nowrap;
  }

  td small {
    display: block;
    color: var(--hud-faint);
    font-size: 11px;
  }

  .total th,
  .total td {
    padding-top: 5px;
    border-top: 1px solid var(--hud-divider);
    font-weight: 650;
    color: var(--hud-text);
  }

  /* The side panel (P2-D54): the upkeep under the slider, the detail under it. */
  @container side-panel (max-width: 520px) {
    .dept {
      grid-template-columns: 96px minmax(60px, 1fr) 42px;
      grid-template-areas:
        'name slider level'
        'upkeep upkeep upkeep'
        'detail detail detail';
    }

    .upkeep {
      text-align: left;
    }
  }
</style>
