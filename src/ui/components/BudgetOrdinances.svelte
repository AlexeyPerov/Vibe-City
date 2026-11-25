<script lang="ts">
  import type { OrdinanceId } from '../../core/types.ts';
  import type { OrdinancePreview, OrdinancesView } from '../../game/ui-bridge.ts';
  import { formatMoney, formatMoneyDelta } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { ORDINANCE_GROUPS } from '../i18n/ordinances.ts';
  import { getHud } from '../session-context.ts';

  /**
   * The ordinances tab (P3-13, GAME_DESIGN proto-3 §6): every ordinance by group with whether it can be
   * enacted now and why not, its one-off prices, its monthly price now and the change of this month's
   * Ordinances line, what it does, and the button that enacts or repeals it (`enactOrdinance`,
   * `repealOrdinance`). Every figure is the core's preview (`ordinancePreview`), what the command charges.
   */
  let { ordinances }: { ordinances: OrdinancesView } = $props();

  const { bridge, snapshot } = getHud();
  const t = en.budget;
  const o = en.ordinances;
  const funds = $derived(snapshot.current.funds);

  const byId = $derived(new Map(ordinances.items.map((item) => [item.id, item])));
  /** Why the last press on an ordinance was refused. */
  let refused: Partial<Record<OrdinanceId, string>> = $state({});

  /** The price of the press: repeal when in force, enact otherwise. */
  function costOf(item: OrdinancePreview): number {
    return item.enacted ? item.repealCost : item.enactCost;
  }

  /** Why the button is off now; `null` when it can be pressed. */
  function blockOf(item: OrdinancePreview): string | null {
    if (!item.enacted && item.block !== null) return o.blocked(item);
    if (costOf(item) > 0 && costOf(item) > funds) return en.tools.issues.insufficient_funds;
    return null;
  }

  function toggle(item: OrdinancePreview) {
    const result = item.enacted ? bridge.repealOrdinance(item.id) : bridge.enactOrdinance(item.id);
    const code = result.issues[0]?.code;
    if (result.ok) delete refused[item.id];
    else refused[item.id] = code ? en.tools.issues[code] : '';
  }
</script>

<section aria-labelledby="budget-ordinances">
  <h3 id="budget-ordinances">{t.ordinancesTitle}</h3>
  <p class="summary" data-testid="ordinances-summary">
    {t.ordinancesSummary(ordinances.inForce, formatMoney(ordinances.monthly))}{#if ordinances.income > 0}, {t.ordinanceIncome(formatMoney(ordinances.income))}{/if}
  </p>
  <p class="hint">{t.ordinancesIntro}</p>
</section>

{#each ORDINANCE_GROUPS as group (group.id)}
  <section aria-labelledby={`ordinances-${group.id}`}>
    <h3 id={`ordinances-${group.id}`}>{group.title}</h3>
    {#each group.ids as id (id)}
      {@const item = byId.get(id)}
      {#if item}
        {@const block = blockOf(item)}
        {@const name = o.names[id]}
        <div
          class={['ordinance', { enacted: item.enacted }]}
          data-testid={`ordinance-${id}`}
          data-state={item.enacted ? 'in_force' : item.available ? 'available' : 'blocked'}
        >
          <div class="head">
            <strong>{name}</strong>
            <span class={['state', item.enacted ? 'good' : item.available ? 'muted' : 'warn']} data-testid={`ordinance-state-${id}`}>
              {item.enacted ? t.inForce : item.available ? t.available : o.blocked(item)}
            </span>
          </div>
          <p class="effect">{o.effects[id]}</p>
          <p class="price num" data-testid={`ordinance-price-${id}`}>
            {t.onceCost(formatMoney(item.enactCost), formatMoney(item.repealCost))} ·
            {#if item.income > 0}{t.incomeOf(formatMoney(item.income))}{:else}{t.monthlyCost(formatMoney(item.monthlyCost))}{/if}
            <!-- The rounded line moves by the price, or a dollar off it: shown only when it differs. -->
            {#if item.lineChange !== 0 && Math.abs(item.lineChange) !== item.monthlyCost && (item.enacted || item.available)}
              <span class="change" data-tip={t.lineChangeHint}>({t.lineChange(formatMoneyDelta(item.lineChange))})</span>
            {/if}
          </p>
          <div class="action">
            <button
              type="button"
              class={['hud-button', 'outlined', 'toggle', { repeal: item.enacted }]}
              disabled={block !== null}
              aria-label={item.enacted ? t.repealFor(name, formatMoney(item.repealCost)) : t.enactFor(name, formatMoney(item.enactCost))}
              data-testid={`ordinance-toggle-${id}`}
              onclick={() => toggle(item)}
            >
              {item.enacted ? t.repeal : t.enact}
              <span class="num">{formatMoney(costOf(item))}</span>
            </button>
            {#if refused[id]}
              <span class="reason" role="status">{refused[id]}</span>
            {:else if block !== null && item.block !== 'requires' && item.block !== 'first_month'}
              <span class="reason">{block}</span>
            {/if}
          </div>
        </div>
      {/if}
    {/each}
  </section>
{/each}

<style>
  .summary {
    margin: 0;
    font-weight: 600;
  }

  .ordinance {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'head action'
      'effect action'
      'price action';
    column-gap: 10px;
    padding: 6px 0;
    border-bottom: 1px solid var(--hud-divider);
  }

  .ordinance:last-child {
    border-bottom: 0;
  }

  .head {
    grid-area: head;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
  }

  .state {
    font-size: 11px;
  }

  .state.good {
    color: var(--hud-good);
  }

  .state.muted {
    color: var(--hud-muted);
  }

  .state.warn {
    color: var(--hud-warn);
  }

  .effect {
    grid-area: effect;
    margin: 1px 0 0;
    font-size: 12px;
  }

  .price {
    grid-area: price;
    margin: 1px 0 0;
    color: var(--hud-muted);
    font-size: 11px;
  }

  .change {
    color: var(--hud-faint);
  }

  .action {
    grid-area: action;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;
    gap: 3px;
  }

  .toggle {
    flex-direction: column;
    gap: 0;
    min-width: 68px;
    height: auto;
    padding: 3px 8px;
    font-size: 12px;
    font-weight: 650;
    line-height: 1.2;
  }

  .toggle .num {
    font-size: 11px;
    font-weight: 500;
    color: var(--hud-accent);
  }

  .toggle.repeal .num {
    color: var(--hud-muted);
  }

  .enacted .toggle {
    box-shadow: inset 0 0 0 1px var(--hud-divider);
  }

  .reason {
    max-width: 90px;
    color: var(--hud-bad);
    font-size: 11px;
    text-align: right;
  }
</style>
