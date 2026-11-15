<script lang="ts">
  import { onMount } from 'svelte';
  import type { CityProblem, ProblemAction } from '../../core/contracts.ts';
  import { isServiceNote } from '../../core/sim/problems.ts';
  import type { OverlayMode } from '../../render/overlay-modes.ts';
  import { BUILD_TOOL, pickTool } from '../actions.ts';
  import type { BudgetTab } from '../i18n/management.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import { ESC_FIRST_SELECTOR } from '../side-panel.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  interface Props {
    onclose: () => void;
    /** Opens the budget window on a tab (a funding fix opens Funding). */
    onBudget: (tab: BudgetTab) => void;
  }

  let { onclose, onBudget }: Props = $props();

  const { bridge, snapshot, tools } = getHud();
  const t = en.issues;
  const snap = $derived(snapshot.current);
  const problems = $derived(snap.issues ?? []);
  const cityWide = $derived(problems.filter((p) => p.cityWide));
  const districts = $derived(problems.filter((p) => !p.cityWide && !isServiceNote(p)));
  /** Service gaps that cost nothing yet: last in the ranking, folded away (they are no reason to act now). */
  const notes = $derived(problems.filter((p) => !p.cityWide && isServiceNote(p)));
  const shortage = $derived(snap.shortage);

  // While the panel is open every snapshot ranks the problems again (P2-11).
  onMount(() => bridge.watch('issues'));

  const SEVERITY_ICON: Record<CityProblem['severity'], IconName> = { critical: 'critical', warning: 'warning', info: 'info' };

  /**
   * The map that shows what the fix is about: the road network for a road, power or water for a plant or
   * a pump (a landfill without a road opens the road map too), else a service's coverage or waste.
   */
  function mapOf(p: CityProblem, a: ProblemAction): OverlayMode | null {
    if (a.kind !== 'build') return null;
    if (a.target === 'road') return 'access';
    if (a.target === 'power_plant') return 'power';
    if (a.target === 'water_pump') return 'water';
    if (p.service) return p.service;
    if (p.code.startsWith('waste_') || p.code === 'landfill_filling') return 'waste';
    return null;
  }

  function act(p: CityProblem, a: ProblemAction) {
    if (a.kind === 'build') {
      pickTool({ bridge, tools }, BUILD_TOOL[a.target], mapOf(p, a), p.service !== null);
      onclose();
    } else if (a.kind === 'funding') onBudget('funding');
    else onBudget(a.tab);
  }

  function show(p: CityProblem) {
    if (p.exampleTile === null) return;
    const size = snap.mapSize;
    tools.select('inspect');
    bridge.inspectTile({ x: p.exampleTile % size, y: Math.floor(p.exampleTile / size) });
  }

  function closeOnEsc(event: KeyboardEvent) {
    // A window opened from here (the budget panel) or a dialog closes first.
    if (event.key !== 'Escape' || document.querySelector(ESC_FIRST_SELECTOR)) return;
    event.stopPropagation(); // the panel closes; the tool and the selection stay
    onclose();
  }

  /** Causes whose penalties the shortage factor scales (services and the transition note). */
  const SCALED: readonly CityProblem['code'][] = ['service_over_capacity', 'service_out_of_range', 'service_missing', 'facility_not_working'];

  /** The penalty factor matters for service problems and the transition note. */
  function scaledNote(p: CityProblem): string | null {
    if (!SCALED.includes(p.code)) return null;
    return t.shortage(shortage);
  }
</script>

<svelte:window onkeydowncapture={closeOnEsc} />

{#snippet item(p: CityProblem)}
  <li class={['problem', p.severity]} data-testid="issue" data-code={p.code} data-service={p.service} data-reason={p.reason}>
    <span class="severity" data-tip={t.severities[p.severity]}><Icon name={SEVERITY_ICON[p.severity]} size={17} /></span>
    <div class="text">
      <strong>{t.problemTitle(p)}</strong>
      {#if !p.cityWide}<span class="affected num" data-testid="issue-affected">{t.affected(p)}</span>{/if}
      <span class="body">{t.problemBody(p)}</span>
      {#if scaledNote(p)}<span class="scaled">{scaledNote(p)}</span>{/if}
      {#if p.exampleTile !== null || p.actions.length > 0}
        <div class="actions">
          {#if p.exampleTile !== null}
            <button type="button" class="hud-button outlined" data-tip={t.showHint} data-testid="issue-show" onclick={() => show(p)}>
              <Icon name="target" size={14} />{t.show}
            </button>
          {/if}
          {#each p.actions as a, k (k)}
            <button type="button" class="hud-button outlined" data-testid="issue-action" data-action={a.kind} onclick={() => act(p, a)}>{t.actionLabel(a)}</button>
          {/each}
        </div>
      {/if}
    </div>
  </li>
{/snippet}

<section class="issues hud-panel" aria-label={t.title} data-testid="city-issues">
  <header>
    <h2>{t.title}</h2>
    <button type="button" class="hud-button close" aria-label={t.close} onclick={onclose}>
      <Icon name="close" size={16} />
    </button>
  </header>
  <div class="scroll">
    <p class="intro">{t.intro}</p>
    {#if snap.issues !== null && problems.length === 0}
      <p class="empty" data-testid="issues-empty">{t.none}</p>
    {/if}
    {#if cityWide.length > 0}
      <h3>{t.cityWide}</h3>
      <ol>
        {#each cityWide as p (p.code)}{@render item(p)}{/each}
      </ol>
    {/if}
    {#if districts.length > 0}
      <h3>{t.districts}</h3>
      <ol>
        {#each districts as p (`${p.code}:${p.service}:${p.reason}`)}{@render item(p)}{/each}
      </ol>
    {/if}
    {#if notes.length > 0}
      <details class="later" data-testid="issues-later">
        <summary>{t.later(notes.length)}</summary>
        <p class="intro">{t.laterHint(shortage)}</p>
        <ol>
          {#each notes as p (`${p.code}:${p.service}`)}{@render item(p)}{/each}
        </ol>
      </details>
    {/if}
  </div>
</section>

<style>
  .issues {
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    /* The HUD sets the width of a side panel's column while it stacks into it (UX review Medium 7). */
    width: var(--column-w, 360px);
    /* The HUD shortens it while the info panel is open under it, or a side panel shares its column. */
    max-height: var(--issues-max, min(560px, calc(100vh - 230px)));
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 4px 6px 14px;
    border-bottom: 1px solid var(--hud-divider);
  }

  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
  }

  .close {
    min-width: 26px;
    height: 26px;
    padding: 0;
    color: var(--hud-muted);
  }

  .scroll {
    overflow-y: auto;
    padding: 6px 12px 10px 14px;
  }

  .intro,
  .empty {
    margin: 0 0 6px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  h3 {
    margin: 8px 0 4px;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }

  .later {
    margin-top: 10px;
  }

  summary {
    margin-bottom: 6px;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--hud-muted);
    cursor: pointer;
  }

  summary:hover {
    color: var(--hud-text);
  }

  ol {
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .problem {
    display: flex;
    gap: 9px;
    padding: 7px 8px;
    border-left: 3px solid var(--tone);
    border-radius: var(--hud-radius-sm);
    background: rgb(255 255 255 / 0.03);
  }

  .critical {
    --tone: var(--hud-bad);
  }

  .warning {
    --tone: var(--hud-warn);
  }

  .info {
    --tone: var(--hud-info);
  }

  .severity {
    margin-top: 1px;
    color: var(--tone);
  }

  .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .affected {
    color: var(--hud-text);
    font-size: 12px;
  }

  .body,
  .scaled {
    color: var(--hud-muted);
    font-size: 12px;
    line-height: 1.3;
  }

  .scaled {
    font-style: italic;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 4px;
  }

  .actions .hud-button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    font-size: 12px;
  }
</style>
