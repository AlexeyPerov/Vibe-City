<script lang="ts">
  import { dateOf } from '../../core/sim/clock.ts';
  import { totalExpenses, totalIncome } from '../../core/sim/economy.ts';
  import type { MonthReport } from '../../core/state.ts';
  import { formatCount, formatMoney, formatMoneyCompact, formatMoneyDelta, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import Sparkline from './Sparkline.svelte';

  /** Closed months, oldest first (up to `finance.historyMonths`). */
  let { history }: { history: MonthReport[] } = $props();

  const t = en.budget;
  const month = (at: number): string => formatMonthYear(dateOf(at));

  const fundsHistory = $derived(history.map((m) => m.funds));
  const populationHistory = $derived(history.map((m) => m.population));
  const netHistory = $derived(history.map((m) => m.operatingNet));
  const newestFirst = $derived([...history].reverse());
</script>

<section aria-labelledby="budget-history">
  <h3 id="budget-history">{t.historyTitle(history.length)}</h3>
  {#if history.length > 0}
    <div class="charts">
      <Sparkline label={t.fundsChart} values={fundsHistory} format={formatMoneyCompact} testid="spark-funds" color="var(--hud-accent)" />
      <Sparkline label={t.populationChart} values={populationHistory} format={formatCount} testid="spark-population" color="var(--zone-r)" />
      <Sparkline label={t.operatingChart} values={netHistory} format={formatMoneyCompact} testid="spark-operating" color="var(--hud-good)" />
    </div>
  {:else}
    <p class="hint">{t.noHistory}</p>
  {/if}
</section>

{#if history.length > 0}
  <section aria-labelledby="budget-history-table">
    <h3 id="budget-history-table">{t.history}</h3>
    <div class="scroll">
      <table data-testid="history-table">
        <thead>
          <tr>
            <th scope="col">{t.historyMonth}</th>
            <th scope="col">{t.historyTaxes}</th>
            <th scope="col">{t.historyUpkeep}</th>
            <th scope="col">{t.historyNet}</th>
            <th scope="col">{t.historyCapital}</th>
            <th scope="col">{t.historyLoan}</th>
            <th scope="col">{t.historyFunds}</th>
          </tr>
        </thead>
        <tbody>
          {#each newestFirst as m (m.monthStartTick)}
            <tr>
              <th scope="row">{month(m.monthStartTick)}</th>
              <td class="num">{formatMoney(totalIncome(m))}</td>
              <td class="num">{formatMoney(-totalExpenses(m))}</td>
              <td class={['num', { good: m.operatingNet > 0, bad: m.operatingNet < 0 }]}>{formatMoneyDelta(m.operatingNet)}</td>
              {#if m.cashflow}
                <td class="num">{formatMoney(-m.cashflow.capitalOutflows)}</td>
                <td class="num">{formatMoney(m.cashflow.loanDraws)} / {formatMoney(-m.cashflow.principalPaid)}</td>
              {:else}
                <td class="legacy" colspan="2" data-tip={t.legacyRow}>—</td>
              {/if}
              <td class="num">{formatMoney(m.funds)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>
{/if}

<style>
  .charts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 16px;
  }

  .scroll {
    max-height: 260px;
    overflow: auto;
    border: 1px solid var(--hud-divider);
    border-radius: var(--hud-radius-sm);
    isolation: isolate; /* its sticky cells stay under the panel's sticky tabs */
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 5px 8px;
    background: var(--hud-panel-strong);
    color: var(--hud-muted);
    font-weight: 600;
    text-align: right;
    white-space: nowrap;
  }

  thead th:first-child,
  tbody th {
    text-align: left;
  }

  tbody th {
    padding: 2px 8px;
    font-weight: 400;
    color: var(--hud-muted);
    white-space: nowrap;
  }

  td {
    padding: 2px 8px;
    text-align: right;
    white-space: nowrap;
  }

  .legacy {
    color: var(--hud-faint);
    text-align: center;
  }

  /* In the side panel (P2-D54) the headers wrap and the cells pack closer to fit its width. */
  @container side-panel (max-width: 520px) {
    table {
      font-size: 12px;
    }

    th,
    td,
    thead th,
    tbody th {
      padding-inline: 4px;
    }

    thead th {
      white-space: normal;
      vertical-align: bottom;
    }

    /* Where the columns still do not fit, the table scrolls sideways under its month column. */
    thead th:first-child,
    tbody th {
      position: sticky;
      left: 0;
      z-index: 1;
      background: rgb(20 26 33);
    }

    thead th:first-child {
      z-index: 3;
    }
  }
</style>
