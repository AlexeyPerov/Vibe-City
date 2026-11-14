<script lang="ts">
  import { BALANCE } from '../../core/config/balance.ts';
  import { formatCount, formatGameDate, formatMoney, formatMoneyDelta, formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import type { SidePanelId } from '../side-panel.ts';
  import GraphicsMenu from './GraphicsMenu.svelte';
  import Icon from './Icon.svelte';
  import SpeedControl from './SpeedControl.svelte';

  interface Props {
    unread: number;
    /** The side panel that is open (its button shows pressed; a second press closes it). */
    panel: SidePanelId | null;
    onBudget: () => void;
    onServices: () => void;
    /** Absent when the page has no save storage. */
    onSaveLoad: (() => void) | null;
    onNewCity: () => void;
    onLog: () => void;
    /** The city summary (P2-11). */
    onIssues: () => void;
    /** The controls window. */
    onControls: () => void;
  }

  let { unread, panel, onBudget, onServices, onSaveLoad, onNewCity, onLog, onIssues, onControls }: Props = $props();

  const { bridge, snapshot } = getHud();
  const snap = $derived(snapshot.current);
  const h = en.hud;
  const adaptation = $derived(snap.adaptation);

  /** The rename field is open with this draft. */
  let draft: string | null = $state(null);

  function startRename() {
    draft = snap.name;
  }

  function commitRename() {
    if (draft === null) return;
    const name = draft.trim();
    draft = null;
    if (name.length > 0 && name !== snap.name) bridge.setCityName(name);
  }

  function renameKeys(event: KeyboardEvent) {
    if (event.key === 'Enter') commitRename();
    else if (event.key === 'Escape') {
      event.stopPropagation(); // cancels the rename only
      draft = null;
    }
  }

  function focusAndSelect(node: HTMLInputElement) {
    node.focus();
    node.select();
  }
</script>

<div class="top">
  <div class="card hud-panel left">
    {#if draft === null}
      <button type="button" class="hud-button name" aria-label={h.rename} data-tip={h.rename} data-testid="city-name" onclick={startRename}>
        <span class="name-text">{snap.name}</span>
        <Icon name="pencil" size={13} />
      </button>
    {:else}
      <input
        class="name-input"
        type="text"
        aria-label={h.renameInput}
        maxlength={BALANCE.city.nameMaxLength}
        bind:value={draft}
        onkeydown={renameKeys}
        onblur={commitRename}
        data-testid="city-name-input"
        {@attach focusAndSelect}
      />
    {/if}
    <span class="divider" aria-hidden="true"></span>
    <span class="stat date num" data-tip={h.date} data-testid="hud-date">
      <Icon name="calendar" size={15} />{formatGameDate(snap.date)}
    </span>
    <span class="divider" aria-hidden="true"></span>
    <SpeedControl />
    {#if adaptation}
      <span class="divider" aria-hidden="true"></span>
      <span
        class="stat adaptation num"
        role="note"
        aria-label={h.adaptation.label(adaptation.monthsLeft)}
        data-tip={h.adaptation.hint(adaptation.monthsLeft, adaptation.scale, formatMonthYear(adaptation.endDate))}
        data-testid="hud-adaptation"
      >
        <Icon name="clock" size={14} />{h.adaptation.chip(adaptation.monthsLeft)}
      </span>
    {/if}
  </div>

  <div class="card hud-panel right">
    <span class="stat money" data-tip={h.funds}>
      <strong class={['num', { negative: snap.funds < 0 }]} data-testid="hud-funds">{formatMoney(snap.funds)}</strong>
      {#if snap.monthNet !== null}
        <small
          class={['num', 'delta', { up: snap.monthNet > 0, down: snap.monthNet < 0 }]}
          data-tip={h.monthNet(formatMoneyDelta(snap.monthNet), snap.fundsChange === null ? null : formatMoneyDelta(snap.fundsChange))}
          data-testid="hud-month-net"
        >{formatMoneyDelta(snap.monthNet)}/mo</small>
      {:else}
        <small class="delta" data-tip={h.monthNetPending}>—</small>
      {/if}
    </span>
    <span class="divider" aria-hidden="true"></span>
    <span class="stat" data-tip={`${h.population} · ${h.jobs}: ${formatCount(snap.jobs)}`}>
      <Icon name="people" size={16} />
      <strong class="num" data-testid="hud-population">{formatCount(snap.population)}</strong>
    </span>
    <span class="divider" aria-hidden="true"></span>
    <button
      type="button"
      class={['hud-button', { active: panel === 'budget' }]}
      aria-pressed={panel === 'budget'}
      data-tip={h.budgetHint}
      data-testid="open-budget"
      onclick={onBudget}
    >
      <Icon name="budget" size={17} /><span>{h.budget}</span>
    </button>
    <button
      type="button"
      class={['hud-button', { active: panel === 'services' }]}
      aria-pressed={panel === 'services'}
      data-tip={h.servicesHint}
      data-testid="open-services"
      onclick={onServices}
    >
      <Icon name="services" size={17} /><span>{h.services}</span>
    </button>
    <button type="button" class="hud-button" data-tip={h.saveLoadHint} disabled={!onSaveLoad} data-testid="open-save-load" onclick={() => onSaveLoad?.()}>
      <Icon name="save" size={17} /><span>{h.saveLoad}</span>
    </button>
    <button type="button" class="hud-button" data-tip={h.newCityHint} data-testid="open-new-city" onclick={onNewCity}>
      <Icon name="newCity" size={17} /><span>{h.newCity}</span>
    </button>
    <GraphicsMenu />
    <button
      type="button"
      class={['hud-button', 'bell', 'issues', snap.issueSummary.worst]}
      aria-label={en.issues.open(snap.issueSummary.count)}
      data-tip={en.issues.open(snap.issueSummary.count)}
      data-testid="open-issues"
      onclick={onIssues}
    >
      <Icon name="warning" size={17} />
      {#if snap.issueSummary.count > 0}<span class="badge num" data-testid="issues-count">{snap.issueSummary.count > 9 ? '9+' : snap.issueSummary.count}</span>{/if}
    </button>
    <button type="button" class="hud-button bell" aria-label={h.logHint(unread)} data-tip={h.logHint(unread)} data-testid="open-log" onclick={onLog}>
      <Icon name="bell" size={17} />
      {#if unread > 0}<span class="badge num" data-testid="unread">{unread > 9 ? '9+' : unread}</span>{/if}
    </button>
    <button type="button" class="hud-button bell help" aria-label={en.controls.open} data-tip={en.controls.open} data-testid="open-controls" onclick={onControls}>
      <span aria-hidden="true">?</span>
    </button>
  </div>
</div>

<style>
  .top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--hud-gap);
    flex-wrap: wrap;
  }

  .card {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 44px;
    padding: 0 6px;
    box-sizing: border-box;
  }

  .divider {
    width: 1px;
    height: 22px;
    margin: 0 4px;
    background: var(--hud-divider);
  }

  .name {
    max-width: 230px;
    font-weight: 650;
    font-size: 14px;
    color: var(--hud-text);
  }

  .name :global(.icon) {
    color: var(--hud-faint);
  }

  .name-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name-input {
    width: 200px;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--hud-active);
    border-radius: var(--hud-radius-sm);
    background: rgb(0 0 0 / 0.3);
    color: var(--hud-text);
    font: inherit;
    font-weight: 650;
    font-size: 14px;
    outline: none;
  }

  .stat {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 6px;
    white-space: nowrap;
  }

  .stat :global(.icon) {
    color: var(--hud-muted);
  }

  .date {
    min-width: 108px;
  }

  .money {
    align-items: baseline;
    min-width: 128px;
  }

  .money strong {
    font-size: 15px;
    color: var(--hud-accent);
  }

  .money strong.negative {
    color: var(--hud-bad);
  }

  .delta {
    color: var(--hud-muted);
    font-size: 11px;
  }

  .delta.up {
    color: var(--hud-good);
  }

  .delta.down {
    color: var(--hud-bad);
  }

  .adaptation {
    color: var(--hud-warn);
    font-size: 12px;
    font-weight: 600;
    cursor: help;
  }

  .adaptation :global(.icon) {
    color: var(--hud-warn);
  }

  /* The Budget or Services button while its side panel is open. */
  .hud-button.active {
    background: var(--hud-pressed);
  }

  .bell {
    position: relative;
  }

  .help {
    min-width: 30px;
    font-size: 15px;
    font-weight: 700;
    color: var(--hud-muted);
  }

  .badge {
    position: absolute;
    top: 1px;
    right: 0;
    min-width: 15px;
    height: 15px;
    padding: 0 3px;
    box-sizing: border-box;
    border-radius: 8px;
    background: var(--hud-bad);
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    line-height: 15px;
    text-align: center;
  }

  /* City issues (P2-11): the icon takes the colour of the worst problem; warnings get an amber badge. */
  .issues.warning {
    color: var(--hud-warn);
  }

  .issues.critical {
    color: var(--hud-bad);
  }

  .issues.warning .badge {
    background: #b9791d;
  }
</style>
