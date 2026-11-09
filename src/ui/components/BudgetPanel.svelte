<script lang="ts">
  import { BALANCE } from '../../core/config/balance.ts';
  import { taxMod, totalExpenses, totalIncome } from '../../core/sim/economy.ts';
  import { ZONE_KEYS, type ZoneKey } from '../../core/types.ts';
  import { formatCount, formatMoney, formatMoneyCompact, formatMoneyDelta, formatPercent1, formatSigned } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Modal from './Modal.svelte';
  import Sparkline from './Sparkline.svelte';

  let { onclose }: { onclose: () => void } = $props();

  const { bridge, snapshot } = getHud();
  const snap = $derived(snapshot.current);
  const { min, max } = BALANCE.economy.tax;
  const EXPENSES = ['roads', 'power', 'water'] as const;

  /** A rate the player is dragging or has just set while the command waits for the next tick. */
  interface Draft {
    value: number;
    tick: number;
    editing: boolean;
  }
  let drafts: Partial<Record<ZoneKey, Draft>> = $state({});

  function shownRate(zone: ZoneKey): number {
    const d = drafts[zone];
    if (d && (d.editing || (d.tick === snap.tick && snap.pendingCommands > 0))) return d.value;
    return snap.taxRates[zone];
  }

  function onInput(zone: ZoneKey, event: Event & { currentTarget: HTMLInputElement }) {
    drafts[zone] = { value: event.currentTarget.valueAsNumber, tick: snap.tick, editing: true };
  }

  function onChange(zone: ZoneKey, event: Event & { currentTarget: HTMLInputElement }) {
    const value = event.currentTarget.valueAsNumber;
    bridge.setTaxRate(zone, value);
    // Running, the command applies at the start of the current tick: show the draft until then.
    // `bridge.snapshot` is the fresh one published by the command (`snap` may be up to 100 ms old).
    drafts[zone] = { value, tick: bridge.snapshot.tick, editing: false };
  }

  const report = $derived(snap.lastMonth);
  const income = $derived(report ? totalIncome(report) : 0);
  const expenses = $derived(report ? totalExpenses(report) : 0);
  const fundsHistory = $derived(snap.history.map((m) => m.funds));
  const populationHistory = $derived(snap.history.map((m) => m.population));
</script>

<Modal title={en.budget.title} {onclose} testid="budget-panel" width={500}>
  <section aria-labelledby="budget-taxes">
    <h3 id="budget-taxes">{en.budget.taxes}</h3>
    {#each ZONE_KEYS as zone (zone)}
      {@const rate = shownRate(zone)}
      {@const effect = taxMod(rate)}
      <div class="tax" style:--zone={`var(--zone-${zone.toLowerCase()})`}>
        <label for={`tax-${zone}`}><span class="dot"></span>{en.zones[zone]}</label>
        <input
          id={`tax-${zone}`}
          type="range"
          {min}
          {max}
          step="1"
          value={rate}
          aria-label={en.budget.taxSlider(en.zones[zone])}
          aria-valuetext={`${rate}%`}
          data-testid={`tax-${zone}`}
          oninput={(e) => onInput(zone, e)}
          onchange={(e) => onChange(zone, e)}
        />
        <output class="rate num" for={`tax-${zone}`} data-testid={`tax-rate-${zone}`}>{rate}%</output>
        <span class="effective num" title={en.budget.effectiveHint} data-testid={`tax-effective-${zone}`}>
          {formatPercent1(snap.effectiveTaxRates[zone])}
          {en.budget.effective}
        </span>
        <span class={['effect', 'num', { good: effect > 0, bad: effect < 0 }]}>
          {en.budget.taxEffect(effect, formatSigned(effect))}
        </span>
      </div>
    {/each}
    <p class="hint">{en.budget.taxHint}</p>
  </section>

  <section aria-labelledby="budget-month" data-testid="budget-report">
    <h3 id="budget-month">{en.budget.lastMonth}</h3>
    {#if report}
      <div class="columns">
        <table>
          <caption>{en.budget.income}</caption>
          <tbody>
            {#each ZONE_KEYS as zone (zone)}
              <tr><th scope="row">{en.zones[zone]}</th><td class="num">{formatMoney(report.income[zone])}</td></tr>
            {/each}
            <tr class="total"><th scope="row">{en.budget.total}</th><td class="num good">{formatMoney(income)}</td></tr>
          </tbody>
        </table>
        <table>
          <caption>{en.budget.expenses}</caption>
          <tbody>
            {#each EXPENSES as line (line)}
              <tr><th scope="row">{en.budget.expenseLines[line]}</th><td class="num">{formatMoney(report.expenses[line])}</td></tr>
            {/each}
            <tr class="total"><th scope="row">{en.budget.total}</th><td class="num bad">{formatMoney(expenses)}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="net">
        <span>{en.budget.net}</span>
        <strong class={['num', { good: income - expenses > 0, bad: income - expenses < 0 }]} data-testid="budget-net">
          {formatMoneyDelta(income - expenses)}
        </strong>
        <span class="funds">{en.budget.funds} <strong class="num">{formatMoney(snap.funds)}</strong></span>
      </div>
    {:else}
      <p class="hint">{en.budget.noMonthYet}</p>
    {/if}
  </section>

  <section aria-labelledby="budget-history">
    <h3 id="budget-history">{en.budget.history}</h3>
    {#if snap.history.length > 0}
      <div class="charts">
        <Sparkline label={en.budget.fundsChart} values={fundsHistory} format={formatMoneyCompact} testid="spark-funds" color="var(--hud-accent)" />
        <Sparkline label={en.budget.populationChart} values={populationHistory} format={formatCount} testid="spark-population" color="var(--zone-r)" />
      </div>
    {:else}
      <p class="hint">{en.budget.noHistory}</p>
    {/if}
  </section>
</Modal>

<style>
  section + section {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--hud-divider);
  }

  h3 {
    margin: 0 0 10px;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }

  .tax {
    display: grid;
    grid-template-columns: 96px 1fr 38px 82px 78px;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }

  label {
    display: flex;
    align-items: center;
    gap: 7px;
    font-weight: 600;
  }

  .dot {
    width: 9px;
    height: 9px;
    border-radius: 3px;
    background: var(--zone);
  }

  input[type='range'] {
    width: 100%;
    margin: 0;
    accent-color: var(--zone);
    cursor: pointer;
  }

  .rate {
    font-weight: 700;
    text-align: right;
  }

  .effective,
  .effect {
    color: var(--hud-muted);
    font-size: 12px;
    white-space: nowrap;
  }

  .good {
    color: var(--hud-good);
  }

  .bad {
    color: var(--hud-bad);
  }

  .hint {
    margin: 8px 0 0;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .columns {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 20px;
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  caption {
    margin-bottom: 4px;
    text-align: left;
    font-weight: 600;
  }

  th {
    padding: 2px 0;
    text-align: left;
    font-weight: 400;
    color: var(--hud-muted);
  }

  td {
    text-align: right;
  }

  .total th,
  .total td {
    padding-top: 4px;
    border-top: 1px solid var(--hud-divider);
    font-weight: 600;
    color: var(--hud-text);
  }

  .total td.good {
    color: var(--hud-good);
  }

  .total td.bad {
    color: var(--hud-bad);
  }

  .net {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-top: 12px;
    font-size: 14px;
  }

  .net .funds {
    margin-left: auto;
    color: var(--hud-muted);
    font-size: 13px;
  }

  .net .funds strong {
    color: var(--hud-text);
  }

  .charts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 20px;
  }
</style>
