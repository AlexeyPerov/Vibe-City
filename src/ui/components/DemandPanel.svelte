<script lang="ts">
  import { ZONE_KEYS, type ZoneKey } from '../../core/types.ts';
  import { pickTool, showMap } from '../actions.ts';
  import { demandFixAction } from '../demand-actions.ts';
  import { formatSigned, roundToSum } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import type { BudgetTab } from '../i18n/management.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';

  // Why a zone's demand is what it is (UX review, Medium 5): the terms of the core's formula for the
  // target the next month close would compute (`explainDemand`, in every snapshot), where the smoothing
  // takes demand from its value now, and what to do about the main driver. Next to the demand bars.
  // P5-03: the bar is the sum of the zone's developer types, listed below the terms (the full window — P5-08);
  // P5-04: each with its demand cap, used of cap.

  interface Props {
    zone: ZoneKey;
    /** The zone tabs: explain another zone. */
    onzone: (zone: ZoneKey) => void;
    onclose: () => void;
    /** Opens the budget on a tab (the tax fix). */
    onBudget: (tab: BudgetTab) => void;
  }

  let { zone, onzone, onclose, onBudget }: Props = $props();

  const { bridge, snapshot, tools } = getHud();
  const t = en.demand;

  const why = $derived(snapshot.current.demandWhy);
  const z = $derived(why.zones[zone]);
  /** Whole numbers that add up to the shown target. */
  const shown = $derived(roundToSum(z.terms.map((term) => term.value)));
  const fix = $derived(z.driver?.fix ?? null);

  function act() {
    if (fix === null) return;
    const action = demandFixAction(fix);
    if (action.kind === 'tool') {
      pickTool({ bridge, tools }, action.tool, action.map);
      onclose();
    } else if (action.kind === 'budget') onBudget(action.tab);
    else showMap({ bridge }, action.map);
  }

  /** Esc closes the panel before City issues or the log (`ESC_FIRST_SELECTOR`); not under a dialog or in a field. */
  function closeOnEsc(event: KeyboardEvent) {
    if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
    event.stopImmediatePropagation(); // the panel closes; the tool and the selection stay
    onclose();
  }
</script>

<svelte:window onkeydowncapture={closeOnEsc} />

<section class="why hud-panel" id="demand-panel" aria-label={t.panel} data-demand-panel data-testid="demand-panel" data-zone={zone}>
  <header>
    <div class="tabs" role="group" aria-label={t.panel}>
      {#each ZONE_KEYS as key (key)}
        <button
          type="button"
          class={['hud-button', 'tab', { active: key === zone }]}
          aria-pressed={key === zone}
          aria-label={t.zoneTab(key)}
          style:--zone={`var(--zone-${key.toLowerCase()})`}
          data-testid={`demand-tab-${key}`}
          onclick={() => onzone(key)}>{key}</button
        >
      {/each}
    </div>
    <button type="button" class="hud-button close" aria-label={t.close} data-tip={t.close} data-testid="demand-close" onclick={onclose}>
      <Icon name="close" size={16} />
    </button>
  </header>
  <div class="body">
    <div class="title">
      <h2 style:color={`var(--zone-${zone.toLowerCase()})`}>{t.heading(zone)}</h2>
      <span class="now num" data-tip={t.nowHint} data-testid="demand-now">{formatSigned(z.now)}</span>
    </div>
    <p class="course" data-tip={t.courseHint} data-testid="demand-course">{t.course(z.target, z.next)}</p>
    <ul class="terms">
      {#each z.terms as term, k (term.key)}
        {@const value = shown[k] ?? 0}
        <li class={[value > 0 ? 'plus' : value < 0 ? 'minus' : 'zero']} data-testid="demand-term" data-term={term.key} data-shown={value}>
          <div class="row">
            <span class="label">{t.termLabel(term.key, why, zone)}</span>
            <span class="num value" data-testid="demand-term-value">{formatSigned(value)}</span>
          </div>
          <span class="detail">{t.termDetail(term.key, why, zone)}</span>
        </li>
      {/each}
      <li class="total">
        <div class="row"><span>{t.target}</span><span class="num" data-testid="demand-target">{formatSigned(z.target)}</span></div>
      </li>
    </ul>
    <details class="kinds" data-testid="demand-kinds">
      <summary data-tip={`${t.typesHint}. ${t.capHint}`}>{t.types}</summary>
      <ul class="types" data-testid="demand-types">
        {#each z.types as kind (kind.type)}
          <li
            data-testid="demand-type"
            data-type={kind.type}
            data-now={Math.round(kind.now)}
            data-cap={kind.cap === null ? '' : Math.round(kind.cap.cap)}
            data-capped={kind.capped}
            data-tip={t.typeDetail(kind)}
          >
            <span class="label">{t.typeShort[kind.type]} · {t.typeNames[kind.type]}</span>
            <span class={['num', 'cap', { full: kind.capped }]} data-testid="demand-type-cap">{t.typeCap(kind)}</span>
            <span class={['num', 'value', kind.now > 0 ? 'up' : kind.now < 0 ? 'down' : '']}>{formatSigned(Math.round(kind.now))}</span>
          </li>
        {/each}
      </ul>
    </details>
    <div class="hint" data-testid="demand-hint" data-term={z.driver?.term ?? ''} data-fix={fix ?? ''}>
      <p>{t.hint(why, zone)}</p>
      {#if fix !== null}
        <button type="button" class="hud-button outlined" data-testid="demand-fix" onclick={act}>{t.fixLabels[fix]}</button>
      {/if}
    </div>
  </div>
</section>

<style>
  .why {
    display: flex;
    flex-direction: column;
    /*
     * Left of the screen centre (the map's), even beside a map's legend (250 px wide): 232 px on a 1024 px
     * window, 300 px from 1160 px (UX review Medium 7; it was 250 px, which crossed the centre there).
     */
    width: clamp(232px, calc(50vw - 280px), 300px);
    /* The HUD keeps it under the top bar. */
    max-height: var(--demand-max, 440px);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 4px 6px 8px;
    border-bottom: 1px solid var(--hud-divider);
  }

  .tabs {
    display: flex;
    gap: 2px;
  }

  .tab {
    min-width: 30px;
    height: 26px;
    padding: 0 8px;
    font-size: 12px;
    font-weight: 700;
    color: var(--zone);
  }

  .tab.active {
    background: var(--hud-pressed);
    box-shadow: inset 0 -2px 0 var(--zone);
  }

  .close {
    min-width: 26px;
    height: 26px;
    padding: 0;
    color: var(--hud-muted);
  }

  .body {
    overflow-y: auto;
    padding: 8px 12px 10px;
  }

  .title {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }

  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
  }

  .now {
    font-size: 18px;
    font-weight: 650;
  }

  .course {
    margin: 2px 0 6px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .terms {
    display: grid;
    gap: 5px;
    margin: 0;
    padding: 6px 0 0;
    border-top: 1px solid var(--hud-divider);
    list-style: none;
  }

  .row {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }

  .label {
    font-size: 12px;
  }

  .value {
    font-size: 12px;
    font-weight: 600;
  }

  .plus .value {
    color: var(--hud-good);
  }

  .minus .value {
    color: var(--hud-bad);
  }

  .zero .value {
    color: var(--hud-muted);
  }

  .detail {
    display: block;
    color: var(--hud-muted);
    font-size: 11px;
    line-height: 1.3;
  }

  .total {
    padding-top: 4px;
    border-top: 1px solid var(--hud-divider);
    font-size: 12px;
    font-weight: 650;
  }

  .kinds {
    margin-top: 6px;
  }

  .kinds summary {
    cursor: pointer;
    color: var(--hud-muted);
    font-size: 11px;
    font-weight: 650;
    text-transform: uppercase;
  }

  .types {
    display: grid;
    gap: 1px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .types li {
    display: grid;
    grid-template-columns: 1fr auto auto;
    column-gap: 8px;
    font-size: 12px;
  }

  .types .cap {
    color: var(--hud-muted);
    font-size: 11px;
  }

  .types .cap.full {
    color: var(--hud-bad);
  }

  .types .up {
    color: var(--hud-good);
  }

  .types .down {
    color: var(--hud-bad);
  }

  .hint {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    margin-top: 8px;
    padding: 7px 8px;
    border-left: 3px solid var(--hud-accent);
    border-radius: var(--hud-radius-sm);
    background: rgb(255 255 255 / 0.04);
  }

  .hint p {
    margin: 0;
    font-size: 12px;
  }

  .hint .hud-button {
    height: 26px;
    font-size: 12px;
  }
</style>
