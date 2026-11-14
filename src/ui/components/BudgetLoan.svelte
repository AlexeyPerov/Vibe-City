<script lang="ts">
  import { tick } from 'svelte';
  import { dateOf } from '../../core/sim/clock.ts';
  import type { LoanPlanView, LoanView } from '../../game/ui-bridge.ts';
  import { formatMoney, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';

  let { loan }: { loan: LoanView } = $props();

  const { bridge } = getHud();
  const t = en.budget;
  const month = (at: number): string => formatMonthYear(dateOf(at));

  /** Why the last press of the button was refused, if it was. */
  let refused: string | null = $state(null);

  const active = $derived(loan.active);
  /** The schedule to show: what is left of the loan being repaid, or the offer. */
  const plan: LoanPlanView = $derived(active ? active.remaining : loan.offer);
  const first = $derived(plan.rows[0] ?? null);
  const note = $derived([t.loanHow, active ? null : t.loanFirst, t.loanNegative].filter(Boolean).join(' '));

  async function take() {
    const result = bridge.takeLoan();
    const code = result.issues[0]?.code;
    refused = result.ok ? null : code ? en.tools.issues[code] : '';
    // The button is disabled now: keep the keyboard focus in the window, on what it says instead.
    await tick();
    if (result.ok) document.getElementById('loan-reason')?.focus();
  }
</script>

<section aria-labelledby="budget-loan">
  <h3 id="budget-loan">{t.loanTitle}</h3>
  {#if active}
    <dl class="facts" data-testid="loan-active">
      <dt>{t.outstanding}</dt>
      <dd class="num">{t.outstandingOf(formatMoney(active.outstanding), formatMoney(active.principal))}</dd>
      <dt>{t.term}</dt>
      <dd class="num">{t.termLeft(active.monthsLeft, active.termMonths)}</dd>
      <dt>{t.rate}</dt>
      <dd>{t.rateValue}</dd>
      <dt>{t.nextPayment}</dt>
      <dd class="num" data-testid="loan-next">
        {#if first}
          {t.payment(formatMoney(first.interest), formatMoney(first.principal), formatMoney(first.payment))}
          <small>{month(first.monthStartTick)}</small>
        {/if}
      </dd>
      <dt>{t.remainingCost}</dt>
      <dd class="num">{t.cost(formatMoney(plan.totalPrincipal), formatMoney(plan.totalInterest), formatMoney(plan.totalPaid))}</dd>
    </dl>
  {:else}
    <p class="terms">{t.loanTerms}</p>
    <dl class="facts" data-testid="loan-offer">
      <dt>{t.firstPayment}</dt>
      <dd class="num">
        {#if first}
          {t.payment(formatMoney(first.interest), formatMoney(first.principal), formatMoney(first.payment))}
          <small>{month(first.monthStartTick)}</small>
        {/if}
      </dd>
      <dt>{t.totalCost}</dt>
      <dd class="num" data-testid="loan-total">{t.cost(formatMoney(plan.totalPrincipal), formatMoney(plan.totalInterest), formatMoney(plan.totalPaid))}</dd>
    </dl>
  {/if}
  <p class="hint">{note}</p>

  <div class="action">
    <button
      type="button"
      class="take"
      disabled={!loan.available}
      aria-describedby={loan.available ? undefined : 'loan-reason'}
      data-tip={t.takeLoanHint}
      data-testid="take-loan"
      onclick={take}
    >
      {t.takeLoan(formatMoney(loan.offer.principal))}
    </button>
    {#if !loan.available && loan.reason}
      <p id="loan-reason" class="reason" tabindex="-1" data-testid="loan-reason">
        {en.tools.issues[loan.reason]}{#if active}. {t.oneLoan(active.monthsLeft)}{/if}
      </p>
    {:else if refused !== null}
      <p class="reason" role="status">{refused}</p>
    {/if}
  </div>
</section>

<section aria-labelledby="budget-schedule">
  <h3 id="budget-schedule">{t.schedule}</h3>
  <div class="scroll">
    <table data-testid="loan-schedule">
      <thead>
        <tr>
          <th scope="col">{t.scheduleMonth}</th>
          <th scope="col">{t.scheduleInterest}</th>
          <th scope="col">{t.schedulePrincipal}</th>
          <th scope="col">{t.schedulePayment}</th>
          <th scope="col">{t.scheduleOwed}</th>
        </tr>
      </thead>
      <tbody>
        {#each plan.rows as row (row.month)}
          <tr>
            <th scope="row">{month(row.monthStartTick)}</th>
            <td class="num">{formatMoney(row.interest)}</td>
            <td class="num">{formatMoney(row.principal)}</td>
            <td class="num">{formatMoney(row.payment)}</td>
            <td class="num">{formatMoney(row.outstanding)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</section>

<style>
  .terms {
    margin: 0 0 10px;
  }

  .facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 4px 16px;
    margin: 0;
  }

  dt {
    color: var(--hud-muted);
  }

  dd {
    margin: 0;
  }

  dd small {
    margin-left: 6px;
    color: var(--hud-faint);
    font-size: 11px;
  }

  .action {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
    margin-top: 12px;
  }

  .take {
    height: 34px;
    padding: 0 16px;
    border: 0;
    border-radius: var(--hud-radius-sm);
    background: var(--hud-active);
    color: #0b1622;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }

  .take:hover:not(:disabled) {
    filter: brightness(1.1);
  }

  .take:disabled {
    background: rgb(255 255 255 / 0.12);
    color: var(--hud-faint);
    cursor: default;
  }

  .reason {
    margin: 0;
    color: var(--hud-warn);
    font-size: 12px;
  }

  .reason:focus {
    outline: none;
  }

  .scroll {
    max-height: 210px;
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

  /* In the side panel (P2-D54) the headers wrap and the cells pack closer to fit its width. */
  @container side-panel (max-width: 520px) {
    table {
      font-size: 12px;
    }

    th,
    td,
    thead th,
    tbody th {
      padding-inline: 6px;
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
