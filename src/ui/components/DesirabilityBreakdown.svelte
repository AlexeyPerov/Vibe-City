<script lang="ts">
  import type { ShortageView } from '../../core/sim/diagnostics.ts';
  import type { DesirabilityBreakdown } from '../../game/ui-bridge.ts';
  import { BREAKDOWN_TERMS, SCALED_TERMS } from '../i18n/diagnostics.ts';
  import { en } from '../i18n/en.ts';

  /**
   * Every term of a lot's desirability now (`desirabilityTermsAt`, the function the layer and growth use),
   * folded under the meter; service penalties name the factor that scales them (P2-11).
   */
  let { breakdown, shortage }: { breakdown: DesirabilityBreakdown; shortage: ShortageView } = $props();

  const t = en.inspect;
  let open = $state(false);

  const terms = $derived(BREAKDOWN_TERMS.map((key) => ({ key, value: breakdown.terms[key] })).filter((x) => Math.abs(x.value) >= 0.05));
  const total = $derived(breakdown.terms.total);
  const scaled = $derived(shortage.factor < 1 && SCALED_TERMS.some((k) => breakdown.terms[k] < 0));

  function signed(value: number): string {
    const v = Math.round(value * 10) / 10;
    return v > 0 ? `+${v}` : `${v}`;
  }
</script>

<div class="breakdown">
  <button type="button" class="toggle" aria-expanded={open} data-testid="breakdown-toggle" onclick={() => (open = !open)}>
    {t.breakdownToggle(open)}
  </button>
  {#if open}
    <ul data-testid="desirability-breakdown">
      {#each terms as term (term.key)}
        <li data-testid="breakdown-term" data-term={term.key} class={[term.value < 0 ? 'minus' : 'plus']}>
          <span>{t.termNames[term.key]}{#if scaled && SCALED_TERMS.includes(term.key) && term.value < 0}<sup>*</sup>{/if}</span>
          <span class="num">{signed(term.value)}</span>
        </li>
      {/each}
      <li class="total"><span>{t.total}</span><span class="num" data-testid="breakdown-total">{total}</span></li>
    </ul>
    <p class="note">{t.layer(breakdown.layer, total)}</p>
    {#if scaled}<p class="note" data-testid="breakdown-shortage"><sup>*</sup> {t.shortage(shortage)}</p>{/if}
  {/if}
</div>

<style>
  .breakdown {
    margin-top: 3px;
  }

  .toggle {
    padding: 0;
    border: 0;
    background: none;
    color: var(--hud-accent);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }

  .toggle:hover {
    text-decoration: underline;
  }

  ul {
    display: grid;
    gap: 1px;
    margin: 4px 0 0;
    padding: 0;
    list-style: none;
    font-size: 12px;
  }

  li {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }

  .plus .num {
    color: var(--hud-good);
  }

  .minus .num {
    color: var(--hud-bad);
  }

  .total {
    margin-top: 2px;
    padding-top: 2px;
    border-top: 1px solid var(--hud-divider);
    font-weight: 600;
  }

  .note {
    margin: 3px 0 0;
    color: var(--hud-muted);
    font-size: 11px;
    line-height: 1.3;
  }
</style>
