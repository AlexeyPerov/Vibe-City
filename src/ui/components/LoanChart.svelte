<script lang="ts">
  import type { ScheduleView } from '../../game/ui-bridge.ts';
  import { formatMoney, formatMoneyCompact } from '../format.ts';
  import { en } from '../i18n/en.ts';

  /**
   * Payments of a loan schedule by year (P3-13): a bar a year, interest at the bottom and principal on top,
   * so the overpayment shows as the amber part shrinking year by year. The owed amount at the end of each
   * year is in the bar's tip.
   */
  let { plan }: { plan: ScheduleView } = $props();

  const t = en.budget;
  const W = 240;
  const H = 64;
  const GAP = 2;

  interface Year {
    n: number;
    interest: number;
    principal: number;
    owed: number;
  }

  const years: Year[] = $derived.by(() => {
    const out: Year[] = [];
    plan.rows.forEach((row, i) => {
      const n = Math.floor(i / 12);
      const y = (out[n] ??= { n: n + 1, interest: 0, principal: 0, owed: 0 });
      y.interest += row.interest;
      y.principal += row.principal;
      y.owed = row.outstanding;
    });
    return out;
  });
  const top = $derived(Math.max(1, ...years.map((y) => y.interest + y.principal)));
  const bar = $derived(years.length > 0 ? (W - GAP * (years.length - 1)) / years.length : 0);
  const scale = (v: number): number => (v / top) * (H - 2);
</script>

{#if years.length > 0}
  <figure class="chart" data-testid="loan-chart">
    <figcaption>
      <span>{t.chartTitle}</span>
      <span class="legend">
        <span class="key interest"></span>{t.chartInterest}
        <span class="key principal"></span>{t.chartPrincipal}
      </span>
    </figcaption>
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={t.chartLabel(years.length, formatMoney(plan.totalInterest), formatMoney(plan.totalPrincipal))}
    >
      {#each years as y (y.n)}
        {@const x = (y.n - 1) * (bar + GAP)}
        {@const hi = scale(y.interest)}
        {@const hp = scale(y.principal)}
        <g>
          <title>{`${t.chartYear(y.n)}: ${t.chartInterest} ${formatMoney(y.interest)}, ${t.chartPrincipal} ${formatMoney(y.principal)}. ${t.chartOwed}: ${formatMoney(y.owed)}`}</title>
          <rect class="interest" {x} y={H - hi} width={bar} height={hi} />
          <rect class="principal" {x} y={H - hi - hp} width={bar} height={hp} />
        </g>
      {/each}
    </svg>
    <div class="range num"><span>{t.chartYear(1)}</span><span>{formatMoneyCompact(top)}</span><span>{t.chartYear(years.length)}</span></div>
  </figure>
{/if}

<style>
  .chart {
    margin: 10px 0;
  }

  figcaption {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 2px 10px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .legend {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .key {
    width: 8px;
    height: 8px;
    margin-left: 6px;
    border-radius: 2px;
  }

  .key.interest,
  rect.interest {
    background: var(--hud-accent);
    fill: var(--hud-accent);
  }

  .key.principal,
  rect.principal {
    background: var(--hud-active);
    fill: var(--hud-active);
  }

  svg {
    display: block;
    width: 100%;
    height: 64px;
    margin-top: 4px;
  }

  .range {
    display: flex;
    justify-content: space-between;
    color: var(--hud-faint);
    font-size: 11px;
  }
</style>
