<script lang="ts">
  import { FIRST_STEP_IDS, nextStep } from '../../game/first-steps.ts';
  import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND } from '../../core/config/civic.ts';
  import { placeToolOf, TOOL_DEFS, type ToolId } from '../../game/tools/index.ts';
  import { CONTEXT_MAP, pickTool } from '../actions.ts';
  import { FIRST_STEP_ACTIONS, FIRST_STEPS_DONE_MS, type FirstStepAction } from '../first-steps.ts';
  import type { FirstStepsState } from '../first-steps.svelte.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  // The "First steps" checklist of a new city (P2-D49). The steps tick themselves off from the snapshot;
  // the next one says why, every open one offers its tool (with its map) or the clock. When the last one
  // is done it says "all set" with two tips (even if the clock is paused again meanwhile), then goes.
  // "Skip tutorial" in the header — a labelled button, always there — hides it for good at any moment, no
  // confirmation. `compact` (a tile is inspected): only the next step, so the info panel keeps its room.

  let { steps, compact = false }: { steps: FirstStepsState; compact?: boolean } = $props();

  const { bridge, snapshot, tools } = getHud();
  const t = en.firstSteps;

  const progress = $derived(snapshot.current.firstSteps);
  const doneCount = $derived(FIRST_STEP_IDS.filter((id) => progress[id]).length);
  const next = $derived(nextStep(progress));
  const phase = $derived(steps.panel.phase);
  /** "All set": the last step got done while on screen (it stays so if the clock is paused meanwhile), or all are. */
  const allSet = $derived(phase === 'done' || next === null);
  /** The rows: all six, or only the next one while a tile is inspected. */
  const listed = $derived(compact && next !== null ? [next] : FIRST_STEP_IDS);

  let hovered = $state(false);

  // "All set" leaves after a while of real time, but not from under the pointer.
  $effect(() => {
    if (phase !== 'done' || hovered) return;
    const timer = setTimeout(() => steps.expire(), FIRST_STEPS_DONE_MS);
    return () => clearTimeout(timer);
  });

  const TOOL_ICON: Partial<Record<ToolId, IconName>> = {
    road: 'road',
    [placeToolOf(DEFAULT_POWER_KIND)]: 'power',
    'power-line': 'powerLine',
    [placeToolOf(DEFAULT_WATER_KIND)]: 'water',
    pipe: 'pipe',
  };
  const ZONE_COLOR: Partial<Record<ToolId, string>> = { 'zone-r': 'var(--zone-r)', 'zone-c': 'var(--zone-c)', 'zone-i': 'var(--zone-i)' };

  function keyOf(a: FirstStepAction): string {
    return a.kind === 'play' ? 'play' : a.tool;
  }

  /** The tool's name and key, as on the toolbar. */
  function hintOf(a: FirstStepAction): string {
    if (a.kind === 'play') return t.playHint;
    const hotkey = TOOL_DEFS.find((d) => d.tool.id === a.tool)?.hotkey;
    return hotkey ? `${en.tools.names[a.tool]} (${hotkey})` : en.tools.names[a.tool];
  }

  function act(a: FirstStepAction) {
    if (a.kind === 'play') bridge.setSpeed(1);
    else {
      pickTool({ bridge, tools }, a.tool, CONTEXT_MAP[a.tool] ?? null);
      // A line or pipes: the camera goes to the gap they would close (P4-07).
      if (a.tool === 'power-line') bridge.aimNetworkGap('power');
      else if (a.tool === 'pipe') bridge.aimNetworkGap('water');
    }
  }
</script>

<section
  class="steps hud-panel"
  aria-label={t.title}
  data-testid="first-steps"
  data-phase={phase}
  data-compact={compact}
  onpointerenter={() => (hovered = true)}
  onpointerleave={() => (hovered = false)}
>
  <header>
    <h2>{t.title}</h2>
    <span class="count num" data-testid="first-steps-count">{t.progress(doneCount, FIRST_STEP_IDS.length)}</span>
    <button type="button" class="hud-button outlined skip" data-tip={allSet ? t.closeHint : t.skipHint} data-testid="first-steps-skip" onclick={() => steps.skip()}>
      {allSet ? t.close : t.skip}
    </button>
  </header>
  {#if allSet}
    <div class="all-set" data-testid="first-steps-done">
      <p class="headline"><span class="mark done"><Icon name="check" size={13} /></span>{t.allSet}</p>
      {#each t.tips as tip (tip)}<p class="tip">{tip}</p>{/each}
    </div>
  {:else}
    <ol>
      {#each listed as id (id)}
        {@const done = progress[id]}
        <li class={['step', { done, next: id === next }]} data-testid={`first-step-${id}`} data-done={done}>
          <span class={['mark', { done }]} role="img" aria-label={done ? t.doneHint : t.todoHint}>
            {#if done}<Icon name="check" size={13} />{/if}
          </span>
          <span class="label" data-tip={done || (id === next && !compact) ? null : t.why[id]}>{t.steps[id]}</span>
          {#if !done}
            <span class="actions">
              {#each FIRST_STEP_ACTIONS[id] as a (keyOf(a))}
                {@const icon = a.kind === 'tool' ? TOOL_ICON[a.tool] : 'play'}
                {@const zone = a.kind === 'tool' ? ZONE_COLOR[a.tool] : undefined}
                <button
                  type="button"
                  class="hud-button outlined"
                  aria-label={hintOf(a)}
                  data-tip={hintOf(a)}
                  data-testid={`first-step-action-${keyOf(a)}`}
                  onclick={() => act(a)}
                >
                  {#if icon}<Icon name={icon} size={13} />{/if}
                  <span class={{ zone: zone !== undefined }} style:--zone={zone}>{t.actions[keyOf(a)]}</span>
                </button>
              {/each}
            </span>
          {/if}
          {#if id === next && !compact}<p class="why" data-testid="first-steps-why">{t.why[id]}</p>{/if}
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .steps {
    box-sizing: border-box;
    width: 320px;
    padding: 0 10px 8px 12px;
  }

  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0 4px;
  }

  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
  }

  .count {
    flex: 1;
    color: var(--hud-muted);
    font-size: 12px;
  }

  /* Skip: a labelled button, always in the header while the panel is shown (not a bare ×). */
  .skip {
    flex: none;
    height: 24px;
    margin-right: -2px;
    padding: 0 9px;
    font-size: 12px;
  }

  ol {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .step {
    display: grid;
    grid-template-columns: 18px 1fr auto;
    align-items: center;
    column-gap: 8px;
    min-height: 26px;
    padding: 0 4px;
    margin: 0 -4px;
    border-radius: var(--hud-radius-sm);
  }

  .step.next {
    padding-top: 4px;
    padding-bottom: 6px;
    background: rgb(255 255 255 / 0.05);
  }

  .mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 18px;
    height: 18px;
    border: 1.5px solid var(--hud-faint);
    border-radius: 50%;
  }

  .mark.done {
    border-color: var(--hud-good);
    background: var(--hud-good);
    color: #10231a;
  }

  .step.next .mark {
    border-color: var(--hud-accent);
  }

  .label {
    min-width: 0;
  }

  .step.done .label {
    color: var(--hud-muted);
  }

  .step.next .label {
    font-weight: 600;
  }

  .actions {
    display: flex;
    gap: 4px;
  }

  .actions .hud-button {
    gap: 4px;
    height: 22px;
    min-width: 26px;
    padding: 0 7px;
    font-size: 12px;
  }

  .zone {
    color: var(--zone);
    font-weight: 700;
  }

  .why {
    grid-column: 2 / 4;
    margin: 2px 0 0;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .all-set {
    padding: 2px 0 2px;
  }

  .headline {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 6px;
    font-weight: 600;
  }

  .tip {
    margin: 4px 0 0 26px;
    color: var(--hud-muted);
    font-size: 12px;
  }
</style>
