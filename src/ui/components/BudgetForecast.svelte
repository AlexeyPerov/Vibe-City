<script lang="ts">
  import type { Forecast } from '../../core/contracts.ts';
  import { dateOf } from '../../core/sim/clock.ts';
  import { formatMoney, formatMoneyCompact, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import Sparkline from './Sparkline.svelte';

  let { forecast }: { forecast: Forecast } = $props();

  const t = en.budget;
  const month = (at: number): string => formatMonthYear(dateOf(at));

  const funds = $derived(forecast.months.map((m) => m.closingFunds));
  const negative = $derived(forecast.firstNegative === null ? null : forecast.months[forecast.firstNegative] ?? null);
</script>

<section aria-labelledby="budget-forecast">
  <h3 id="budget-forecast">{t.forecastTitle}</h3>
  <p class={['verdict', { bad: negative }]} data-testid="forecast-verdict">
    {negative ? t.forecastNegative(month(negative.monthStartTick)) : t.forecastOk}
  </p>
  <p class="disclaimer">{t.forecastDisclaimer}</p>
  <ul class="assumptions" data-testid="forecast-assumptions">
    {#each forecast.assumptions as a (a)}<li>{t.assumptions[a]}</li>{/each}
  </ul>
  <Sparkline label={t.forecastChart} values={funds} format={formatMoneyCompact} testid="spark-forecast" color="var(--hud-accent)" />
</section>

<section aria-labelledby="budget-forecast-table">
  <h3 id="budget-forecast-table" class="sr">{t.forecastTitle}</h3>
  <div class="scroll">
    <table data-testid="forecast-table">
      <thead>
        <tr>
          <th scope="col">{t.forecastMonth}</th>
          <th scope="col">{t.forecastTaxes}</th>
          <th scope="col">{t.forecastUpkeep}</th>
          <th scope="col">{t.forecastInterest}</th>
          <th scope="col">{t.forecastPrincipal}</th>
          <th scope="col">{t.forecastFunds}</th>
        </tr>
      </thead>
      <tbody>
        {#each forecast.months as m, k (m.monthStartTick)}
          <tr class={{ first: k === forecast.firstNegative, below: m.closingFunds < 0 }}>
            <th scope="row">{month(m.monthStartTick)}</th>
            <td class="num">{formatMoney(m.taxes + m.gambling)}</td>
            <td class="num">{formatMoney(-m.operatingExpenses)}</td>
            <td class="num muted">{formatMoney(m.interest)}</td>
            <td class="num">{formatMoney(-m.principal)}</td>
            <td class="num funds">
              {formatMoney(m.closingFunds)}
              {#if k === forecast.firstNegative}<small>{t.belowZero}</small>{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</section>

<style>
  .verdict {
    margin: 0 0 8px;
    padding: 8px 10px;
    border-radius: var(--hud-radius-sm);
    background: rgb(99 212 156 / 0.1);
    font-weight: 600;
  }

  .verdict.bad {
    background: rgb(255 125 112 / 0.14);
  }

  .disclaimer {
    margin: 0 0 4px;
    color: var(--hud-muted);
  }

  .assumptions {
    margin: 0 0 12px;
    padding-left: 18px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .scroll {
    overflow-x: auto;
    isolation: isolate; /* its sticky cells stay under the panel's sticky tabs */
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  th {
    padding: 3px 6px;
    text-align: right;
    white-space: nowrap;
  }

  thead th {
    color: var(--hud-muted);
    font-weight: 600;
  }

  thead th:first-child,
  tbody th {
    text-align: left;
  }

  tbody th {
    font-weight: 400;
    color: var(--hud-muted);
  }

  td {
    padding: 3px 6px;
    text-align: right;
    white-space: nowrap;
  }

  .funds {
    font-weight: 600;
  }

  .muted {
    color: var(--hud-muted);
  }

  .below .funds {
    color: var(--hud-bad);
  }

  .first {
    background: rgb(255 125 112 / 0.12);
  }

  td small {
    margin-left: 6px;
    font-size: 11px;
    font-weight: 400;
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
