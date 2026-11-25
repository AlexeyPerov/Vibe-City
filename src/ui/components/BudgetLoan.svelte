<script lang="ts">
  import { tick } from 'svelte';
  import { BALANCE } from '../../core/config/balance.ts';
  import { dateOf } from '../../core/sim/clock.ts';
  import type { LoanView, ScheduleView } from '../../game/ui-bridge.ts';
  import { LOAN_OFFER, loanOfferView } from '../../game/ui-management.ts';
  import { formatMoney, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import LoanChart from './LoanChart.svelte';

  let { loan }: { loan: LoanView } = $props();

  const { bridge } = getHud();
  const t = en.budget;
  const L = BALANCE.loans;
  const month = (at: number): string => formatMonthYear(dateOf(at));

  /** The amount in the field: whole steps of `loans.step` within the SC4 bounds (GAME_DESIGN proto-3 §4). */
  let amount = $state(LOAN_OFFER);
  /** Why the last press of the button was refused, if it was. */
  let refused: string | null = $state(null);

  const repaying = $derived(loan.loans.length > 0);
  /** The new loan as the field asks for it: the snapshot's offer when it is that amount. */
  const offer = $derived(amount === loan.offer.principal ? loan.offer : loanOfferView(amount, loan.monthStartTick));
  const first = $derived(offer.rows[0] ?? null);
  /** The schedule to show: every loan being repaid together, or the new loan's. */
  const plan: ScheduleView = $derived(repaying ? loan.schedule : offer);
  /** The amount fits what may be borrowed now (count and total debt). */
  const fits = $derived(loan.largest >= amount);
  const note = [t.loanHow, t.loanFirst, t.loanNegative].join(' ');
  /** Amounts to pick with one click (P3-13): the bounds and a few between, up to what may be borrowed now. */
  const PRESETS = [5_000, 10_000, 25_000, 50_000, 100_000, 200_000];
  const top = $derived(loan.largest >= L.min ? loan.largest : L.max);
  const presets = PRESETS.filter((p) => p >= L.min && p <= L.max);

  function pick(value: number) {
    amount = value;
    refused = null;
  }

  /** Rounds what was typed to a step and keeps it within 5 000..200 000 (and what may be borrowed now). */
  function onAmount(event: Event & { currentTarget: HTMLInputElement }) {
    const typed = event.currentTarget.valueAsNumber;
    const stepped = Number.isFinite(typed) ? Math.round(typed / L.step) * L.step : LOAN_OFFER;
    amount = Math.min(top, Math.max(L.min, stepped));
    event.currentTarget.value = String(amount);
    refused = null;
  }

  async function take() {
    const result = bridge.takeLoan(amount);
    const code = result.issues[0]?.code;
    refused = result.ok ? null : code ? en.tools.issues[code] : '';
    if (!result.ok) return;
    // The next loan starts from the usual offer again, within what may still be borrowed.
    amount = Math.max(L.min, Math.min(LOAN_OFFER, loan.largest - amount));
    await tick();
    document.getElementById('loan-amount')?.focus();
  }
</script>

<section aria-labelledby="budget-loan">
  <h3 id="budget-loan">{t.loanTitle}</h3>
  <p class="terms">{t.loanTerms}</p>
  {#if repaying}
    <dl class="facts">
      <dt>{t.owed}</dt>
      <dd class="num" data-testid="loan-debt">{t.owedOf(formatMoney(loan.debt))}</dd>
      <dt>{t.loansHeading}</dt>
      <dd class="num">{t.loanCount(loan.loans.length)}</dd>
      <dt>{t.nextPayment}</dt>
      <dd class="num" data-testid="loan-next">
        {t.payment(formatMoney(loan.next.interest), formatMoney(loan.next.principal), formatMoney(loan.next.interest + loan.next.principal))}
        <small>{month(loan.monthStartTick)}</small>
      </dd>
      <dt>{t.remainingCost}</dt>
      <dd class="num" data-testid="loan-remaining">{t.cost(formatMoney(plan.totalPrincipal), formatMoney(plan.totalInterest), formatMoney(plan.totalPaid))}</dd>
    </dl>
    <div class="scroll loans">
      <table data-testid="loan-active">
        <thead>
          <tr>
            <th scope="col">{t.loanColumns.taken}</th>
            <th scope="col">{t.loanColumns.principal}</th>
            <th scope="col">{t.loanColumns.owed}</th>
            <th scope="col">{t.loanColumns.left}</th>
            <th scope="col">{t.loanColumns.payment}</th>
          </tr>
        </thead>
        <tbody>
          {#each loan.loans as item, k (k)}
            <tr>
              <th scope="row">{month(item.takenTick)}</th>
              <td class="num">{formatMoney(item.principal)}</td>
              <td class="num">{formatMoney(item.outstanding)}</td>
              <td class="num">{item.monthsLeft}</td>
              <td class="num">{formatMoney(item.payment)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <div class="presets" role="group" aria-label={t.presetsLabel} data-testid="loan-presets">
    {#each presets as p (p)}
      <button
        type="button"
        class={['hud-button', 'outlined', 'preset', 'num', { active: amount === p }]}
        aria-pressed={amount === p}
        disabled={p > top}
        data-testid={`loan-preset-${p}`}
        onclick={() => pick(p)}
      >
        {t.presetLabel(p)}
      </button>
    {/each}
  </div>
  <div class="amount">
    <label for="loan-amount">{t.amount}</label>
    <input
      id="loan-amount"
      type="number"
      min={L.min}
      max={L.max}
      step={L.step}
      value={amount}
      data-tip={t.amountHint}
      data-testid="loan-amount"
      onchange={onAmount}
    />
  </div>
  <dl class="facts" data-testid="loan-offer">
    <dt>{t.monthlyPayment}</dt>
    <dd class="num" data-testid="loan-payment">{formatMoney(offer.payment)}</dd>
    <dt>{t.firstPayment}</dt>
    <dd class="num">
      {#if first}
        {t.payment(formatMoney(first.interest), formatMoney(first.principal), formatMoney(first.payment))}
        <small>{month(first.monthStartTick)}</small>
      {/if}
    </dd>
    <dt>{t.totalCost}</dt>
    <dd class="num" data-testid="loan-total">{t.cost(formatMoney(offer.totalPrincipal), formatMoney(offer.totalInterest), formatMoney(offer.totalPaid))}</dd>
    <dt data-tip={t.overpaymentHint}>{t.overpayment}</dt>
    <dd class="num" data-testid="loan-overpayment">{t.overpaymentValue(formatMoney(offer.totalInterest), offer.principal > 0 ? offer.totalInterest / offer.principal : 0)}</dd>
  </dl>
  <p class="hint">{note}</p>

  <div class="action">
    <button
      type="button"
      class="take"
      disabled={!loan.available || !fits}
      aria-describedby={loan.available && fits ? undefined : 'loan-reason'}
      data-tip={t.takeLoanHint}
      data-testid="take-loan"
      onclick={take}
    >
      {t.takeLoan(formatMoney(amount))}
    </button>
    {#if !loan.available && loan.reason}
      <p id="loan-reason" class="reason" tabindex="-1" data-testid="loan-reason">{en.tools.issues[loan.reason]}</p>
    {:else if !fits}
      <p id="loan-reason" class="reason" data-testid="loan-reason">{en.tools.issues.debt_limit}</p>
    {:else if refused !== null}
      <p class="reason" role="status">{refused}</p>
    {/if}
  </div>
</section>

<section aria-labelledby="budget-schedule">
  <h3 id="budget-schedule">{repaying ? t.scheduleAll : t.scheduleOffer}</h3>
  <LoanChart {plan} />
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

  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 12px 0 0;
  }

  .preset {
    height: 26px;
    padding: 0 8px;
    font-size: 12px;
  }

  .preset.active {
    background: rgb(90 169 255 / 0.22);
    box-shadow: inset 0 0 0 1.5px var(--hud-active);
    color: var(--hud-text);
  }

  .amount {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 12px 0 8px;
  }

  .amount label {
    color: var(--hud-muted);
  }

  .amount input {
    width: 120px;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--hud-divider);
    border-radius: var(--hud-radius-sm);
    background: rgb(0 0 0 / 0.25);
    color: var(--hud-text);
    font: inherit;
    font-variant-numeric: tabular-nums;
  }

  .scroll.loans {
    margin-top: 10px;
    max-height: 160px;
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
