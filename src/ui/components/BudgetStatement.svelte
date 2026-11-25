<script lang="ts">
  import { EXPENSE_LINES } from '../../core/config/civic.ts';
  import type { Forecast } from '../../core/contracts.ts';
  import { dateOf } from '../../core/sim/clock.ts';
  import { totalExpenses, totalIncome } from '../../core/sim/economy.ts';
  import type { MonthReport } from '../../core/state.ts';
  import type { OpenMonthView } from '../../game/ui-bridge.ts';
  import { formatMoney, formatMoneyDelta, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';

  interface Props {
    open: OpenMonthView;
    /** The last closed month, `null` before the first one. */
    last: MonthReport | null;
    /** Its full change of funds; `null` before the first month closes. */
    lastChange: number | null;
    forecast: Forecast;
    onForecast: () => void;
  }

  let { open, last, lastChange, forecast, onForecast }: Props = $props();

  const t = en.budget;
  const month = (at: number): string => formatMonthYear(dateOf(at));

  const lastTaxes = $derived(last ? totalIncome(last) : null);
  const lastExpenses = $derived(last ? totalExpenses(last) : null);
  const flow = $derived(last?.cashflow ?? null);
  const negative = $derived(forecast.firstNegative === null ? null : forecast.months[forecast.firstNegative] ?? null);
</script>

{#snippet money(value: number | null | undefined, kind: 'in' | 'out' | 'net' | 'funds', expected: boolean)}
  <td class={['num', { expected, good: kind === 'net' && (value ?? 0) > 0, bad: kind === 'net' && (value ?? 0) < 0 }]} data-tip={expected ? t.expected : undefined}>
    {#if value === null || value === undefined}—
    {:else if kind === 'out'}{formatMoney(-value)}
    {:else if kind === 'net'}{formatMoneyDelta(value)}
    {:else}{formatMoney(value)}{/if}
  </td>
{/snippet}

<section aria-labelledby="budget-statement">
  <h3 id="budget-statement">{t.statement}</h3>
  <div class="scroll">
    <table class="statement" data-testid="budget-report">
      <thead>
        <tr>
          <td></td>
          <th scope="col" data-tip={t.thisMonthHint}>{t.thisMonth}<small>{month(open.monthStartTick)}</small></th>
          <th scope="col">{t.lastMonthColumn}<small>{last ? month(last.monthStartTick) : '—'}</small></th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">{t.openingFunds}</th>
          {@render money(open.openingFunds, 'funds', false)}
          {@render money(flow?.openingFunds, 'funds', false)}
        </tr>
        <tr data-testid="statement-taxes">
          <th scope="row">{t.taxesLine}<small>{t.zoneTaxes(formatMoney(open.taxes.R), formatMoney(open.taxes.C), formatMoney(open.taxes.I))}</small></th>
          {@render money(open.taxesTotal, 'in', true)}
          {@render money(lastTaxes, 'in', false)}
        </tr>
        {#if open.gambling > 0 || (last?.gambling ?? 0) > 0}
          <tr data-testid="statement-gambling">
            <th scope="row" data-tip={t.gamblingHint}>{t.gamblingLine}</th>
            {@render money(open.gambling, 'in', true)}
            {@render money(last?.gambling, 'in', false)}
          </tr>
        {/if}
        <tr data-testid="statement-expenses">
          <th scope="row">{t.operatingExpenses}</th>
          {@render money(open.expensesTotal, 'out', true)}
          {@render money(lastExpenses, 'out', false)}
        </tr>
        <!-- The proto-3 expense lines (GAME_DESIGN §3) that make up the upkeep and interest. -->
        {#each EXPENSE_LINES as line (line)}
          <tr class="line" data-testid={`statement-line-${line}`}>
            <th scope="row" data-tip={t.expenseLineHints[line]}>{t.expenseLines[line]}</th>
            {@render money(open.expenses[line], 'out', true)}
            {@render money(last?.expenses[line], 'out', false)}
          </tr>
        {/each}
        <tr class="total" data-testid="statement-operating">
          <th scope="row" data-tip={t.operatingNetHint}>{t.operatingNet}</th>
          {@render money(open.operatingNet, 'net', true)}
          {@render money(last?.operatingNet, 'net', false)}
        </tr>
        <tr data-testid="statement-draw">
          <th scope="row" data-tip={t.loanDrawHint}>{t.loanDraw}</th>
          {@render money(open.loanDraws, 'in', false)}
          {@render money(flow?.loanDraws, 'in', false)}
        </tr>
        <tr data-testid="statement-capital">
          <th scope="row" data-tip={t.capitalHint}>{t.capital}</th>
          {@render money(open.capitalOutflows, 'out', false)}
          {@render money(flow?.capitalOutflows, 'out', false)}
        </tr>
        <tr data-testid="statement-principal">
          <th scope="row" data-tip={t.principalHint}>{t.principal}</th>
          {@render money(open.principal, 'out', true)}
          {@render money(flow?.principalPaid, 'out', false)}
        </tr>
        <tr class="total" data-testid="statement-change">
          <th scope="row">{t.fundsChange}</th>
          {@render money(open.fundsChange, 'net', true)}
          {@render money(lastChange, 'net', false)}
        </tr>
        <tr>
          <th scope="row">{t.closingFunds}</th>
          {@render money(open.closingFunds, 'funds', true)}
          {@render money(last?.funds, 'funds', false)}
        </tr>
      </tbody>
    </table>
  </div>
  <p class="hint">{t.expectedNote}</p>
  {#if !last}
    <p class="hint">{t.noMonthYet}</p>
  {/if}
  <p class={['forecast', { bad: negative }]} data-testid="budget-forecast-line">
    {negative ? t.forecastNegative(month(negative.monthStartTick)) : t.forecastOk}
    <button type="button" class="link" onclick={onForecast}>{t.openForecast}</button>
  </p>
</section>

<style>
  .scroll {
    overflow-x: auto;
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  thead th {
    padding: 0 0 6px 12px;
    text-align: right;
    font-weight: 600;
    white-space: nowrap;
  }

  thead small,
  tbody th small {
    display: block;
    color: var(--hud-faint);
    font-size: 11px;
    font-weight: 400;
  }

  tbody th {
    padding: 3px 0;
    text-align: left;
    font-weight: 400;
    color: var(--hud-muted);
  }

  td {
    padding: 3px 0 3px 12px;
    text-align: right;
    white-space: nowrap;
    vertical-align: top;
  }

  td.expected {
    font-style: italic;
  }

  /* The expense lines under their total: indented, smaller. */
  tr.line th,
  tr.line td {
    padding-top: 0;
    padding-bottom: 0;
    font-size: 11px;
    color: var(--hud-faint);
  }

  tr.line th {
    padding-left: 12px;
  }

  .total th,
  .total td {
    padding-top: 5px;
    border-top: 1px solid var(--hud-divider);
    font-weight: 650;
    color: var(--hud-text);
  }

  .total td.good {
    color: var(--hud-good);
  }

  .total td.bad {
    color: var(--hud-bad);
  }

  .forecast {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 10px;
    margin: 10px 0 0;
    padding: 8px 10px;
    border-radius: var(--hud-radius-sm);
    background: rgb(255 255 255 / 0.05);
  }

  .forecast.bad {
    background: rgb(255 125 112 / 0.12);
  }

  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--hud-active);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
</style>
