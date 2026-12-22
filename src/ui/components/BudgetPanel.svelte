<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { BALANCE } from '../../core/config/balance.ts';
  import { dateOf } from '../../core/sim/clock.ts';
  import { taxDemandFactor, tenthsOf } from '../../core/sim/taxes.ts';
  import { ZONE_KEYS, type ZoneKey } from '../../core/types.ts';
  import { formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { BUDGET_TABS, type BudgetTab } from '../i18n/management.ts';
  import { getHud } from '../session-context.ts';
  import BudgetForecast from './BudgetForecast.svelte';
  import BudgetFunding from './BudgetFunding.svelte';
  import BudgetHistory from './BudgetHistory.svelte';
  import BudgetLoan from './BudgetLoan.svelte';
  import BudgetOrdinances from './BudgetOrdinances.svelte';
  import BudgetStatement from './BudgetStatement.svelte';
  import MarkedRange from './MarkedRange.svelte';
  import SidePanel from './SidePanel.svelte';

  /**
   * `tab`: the tab shown, bound to the HUD — the city summary's and the notifications' fixes switch it
   * (Funding, Forecast) while the panel is open too (P2-11, P2-D54).
   */
  let { onclose, tab = $bindable('overview') }: { onclose: () => void; tab?: BudgetTab } = $props();

  const { bridge, snapshot } = getHud();
  const snap = $derived(snapshot.current);
  const budget = $derived(snap.budget);
  const t = en.budget;
  const { min, max, step } = BALANCE.taxes;

  // While the panel is open every snapshot carries its data (P2-10); opening it charges nothing.
  onMount(() => bridge.watch('budget'));

  /** Opens a tab from a link inside another one: the focus goes to the tab, not to the page. */
  async function showTab(id: BudgetTab) {
    tab = id;
    await tick();
    document.getElementById(`budget-tab-${id}`)?.focus();
  }

  /** Arrow keys, Home and End move between the tabs (WAI-ARIA tabs pattern). */
  function tabKeys(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const at = BUDGET_TABS.indexOf(tab);
    const last = BUDGET_TABS.length - 1;
    const next =
      event.key === 'ArrowRight' ? (at + 1) % BUDGET_TABS.length
      : event.key === 'ArrowLeft' ? (at + last) % BUDGET_TABS.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : -1;
    if (next < 0) return;
    event.preventDefault();
    tab = BUDGET_TABS[next] ?? tab;
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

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
</script>

<SidePanel title={t.title} {onclose} testid="budget-panel">
  <div class="tabs" role="tablist" aria-label={t.tablist} tabindex="-1" onkeydown={tabKeys}>
    {#each BUDGET_TABS as id (id)}
      <button
        type="button"
        role="tab"
        id={`budget-tab-${id}`}
        class="tab"
        aria-selected={tab === id}
        aria-controls="budget-tabpanel"
        tabindex={tab === id ? 0 : -1}
        data-testid={`budget-tab-${id}`}
        onclick={(e) => {
          tab = id;
          e.currentTarget.focus(); // a click does not move the focus in the HUD; keep it in the panel
        }}
      >
        {t.tabs[id]}
      </button>
    {/each}
  </div>

  <div class="panel" role="tabpanel" id="budget-tabpanel" aria-labelledby={`budget-tab-${tab}`}>
    {#if tab === 'overview'}
      <section aria-labelledby="budget-taxes">
        <h3 id="budget-taxes">{t.taxes}</h3>
        {#each ZONE_KEYS as zone (zone)}
          {@const rate = shownRate(zone)}
          {@const effect = taxDemandFactor(tenthsOf(rate))}
          {@const why = snap.demandWhy.zones[zone]}
          <div class="tax" style:--zone={`var(--zone-${zone.toLowerCase()})`}>
            <label for={`tax-${zone}`}><span class="dot"></span>{en.zones[zone]}</label>
            <span class="slider">
              <MarkedRange
                id={`tax-${zone}`}
                {min}
                {max}
                {step}
                value={rate}
                mark={BALANCE.taxes.neutral}
                label={t.taxSlider(en.zones[zone])}
                valuetext={`${rate}%`}
                testid={`tax-${zone}`}
                accent={`var(--zone-${zone.toLowerCase()})`}
                oninput={(e) => onInput(zone, e)}
                onchange={(e) => onChange(zone, e)}
              />
            </span>
            <output class="rate num" for={`tax-${zone}`} data-testid={`tax-rate-${zone}`}>{rate}%</output>
            <span class="notes">
              <span class="effective num" data-tip={t.demandRateHint} data-testid={`tax-demand-${zone}`}>
                {t.demandRate(why.demandRate, why.memoryUntil === null ? null : formatMonthYear(dateOf(why.memoryUntil)))}
              </span>
              <span class={['effect', 'num', { good: effect > 0, bad: effect < 0 }]} data-tip={t.taxEffectHint}>
                {t.taxEffect(effect)}
              </span>
            </span>
          </div>
        {/each}
        <p class="hint">{t.taxHint}</p>
        <p class="hint" data-testid="tax-memory-hint">{t.taxMemoryHint}</p>
      </section>
      {#if budget}
        <BudgetStatement open={budget.openMonth} last={snap.lastMonth} lastChange={snap.fundsChange} forecast={budget.forecast} onForecast={() => showTab('forecast')} />
      {/if}
    {:else if budget}
      {#if tab === 'funding'}
        <BudgetFunding departments={budget.departments} open={budget.openMonth} last={snap.lastMonth} />
      {:else if tab === 'ordinances'}
        <BudgetOrdinances ordinances={budget.ordinances} />
      {:else if tab === 'loan'}
        <BudgetLoan loan={budget.loan} />
      {:else if tab === 'forecast'}
        <BudgetForecast forecast={budget.forecast} />
      {:else}
        <BudgetHistory history={snap.history} />
      {/if}
    {/if}
  </div>
</SidePanel>

<style>
  /* The panel has a fixed height and its body scrolls: the tabs stay on top of the scrolled content. */
  .tabs {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    gap: 2px;
    margin: -4px 0 14px;
    padding: 3px;
    border-radius: var(--hud-radius-sm);
    /* Opaque (the panel colour without its alpha), and covering the body's top padding above it. */
    background: linear-gradient(rgb(0 0 0 / 0.22), rgb(0 0 0 / 0.22)), rgb(20 26 33);
    box-shadow: 0 -14px 0 4px rgb(20 26 33);
    outline: none;
  }

  /*
   * Six tabs share the panel's width by their labels; the narrowest panel (~290 px for them, 1024 px windows)
   * puts them in two rows of three.
   */
  @container side-panel (max-width: 360px) {
    .tabs {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  .tab {
    flex: 1 1 auto;
    min-width: 0;
    height: 30px;
    padding: 0 6px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--hud-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .tab:hover {
    background: var(--hud-hover);
    color: var(--hud-text);
  }

  .tab[aria-selected='true'] {
    background: var(--hud-pressed);
    color: var(--hud-text);
  }


  .panel :global(section + section) {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--hud-divider);
  }

  .panel :global(h3) {
    margin: 0 0 10px;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }

  .panel :global(.hint) {
    margin: 8px 0 0;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .panel :global(.good) {
    color: var(--hud-good);
  }

  .panel :global(.bad) {
    color: var(--hud-bad);
  }

  /* A rate on one row; what it does (the effective rate, the demand effect) under the slider. */
  .tax {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr) 38px;
    grid-template-areas:
      'label slider rate'
      '. notes notes';
    align-items: center;
    column-gap: 8px;
    margin-bottom: 6px;
  }

  .tax label {
    grid-area: label;
  }

  .tax .slider {
    grid-area: slider;
    min-width: 0;
  }

  .tax .rate {
    grid-area: rate;
  }

  .notes {
    grid-area: notes;
    display: flex;
    flex-wrap: wrap;
    gap: 0 10px;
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

  .effect.good {
    color: var(--hud-good);
  }

  .effect.bad {
    color: var(--hud-bad);
  }
</style>
