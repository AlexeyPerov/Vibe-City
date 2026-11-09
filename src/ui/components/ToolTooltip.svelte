<script lang="ts">
  import type { ToolStateStore, ToolUiState } from '../../game/tools/index.ts';
  import { isBenignIssue } from '../../game/tools/preview-model.ts';
  import { formatMoney } from '../format.ts';
  import { en } from '../i18n/en.ts';

  let { tools }: { tools: ToolStateStore } = $props();

  type Tone = 'ok' | 'partial' | 'error' | 'muted';

  interface TooltipView {
    x: number;
    y: number;
    cost: string | null;
    tiles: string | null;
    reason: string | null;
    tone: Tone;
  }

  /** Gap between the cursor and the tooltip, px. */
  const GAP = 16;
  /** Flip to the other side of the cursor this close to the window edge, px. */
  const EDGE = 220;

  let innerWidth = $state(0);
  let innerHeight = $state(0);

  function describe(s: ToolUiState): TooltipView | null {
    if (s.notice) {
      const { issue, at } = s.notice;
      const tone = isBenignIssue(issue) ? 'muted' : 'error';
      return { x: at.x, y: at.y, cost: null, tiles: null, reason: en.tools.issues[issue], tone };
    }
    const p = s.preview;
    if (!p || !s.cursor) return null;
    // Hovering where a click would change nothing (and nothing is wrong) needs no tooltip.
    if (p.phase === 'hover' && p.severity === 'idle') return null;
    const { cost, affected } = p.result;
    const tone: Tone =
      p.severity === 'blocked'
        ? 'error'
        : p.severity === 'partial' || (p.severity === 'ok' && p.warning)
          ? 'partial'
          : p.severity === 'idle'
            ? 'muted'
            : 'ok';
    return {
      x: s.cursor.x,
      y: s.cursor.y,
      cost: cost > 0 ? formatMoney(cost) : null,
      tiles: affected.length > 0 ? en.tools.tiles(affected.length) : null,
      reason: p.issue ? en.tools.issues[p.issue] : p.warning ? en.tools.warnings[p.warning] : null,
      tone,
    };
  }

  const view = $derived(describe($tools));
  const flipX = $derived(view !== null && view.x > innerWidth - EDGE);
  const flipY = $derived(view !== null && view.y > innerHeight - EDGE / 2);
</script>

<svelte:window bind:innerWidth bind:innerHeight />

{#if view}
  <div
    class={['tool-tooltip', { 'flip-x': flipX, 'flip-y': flipY }]}
    data-testid="tool-tooltip"
    data-tone={view.tone}
    style:left="{view.x + (flipX ? -GAP : GAP)}px"
    style:top="{view.y + (flipY ? -GAP : GAP)}px"
  >
    {#if view.cost || view.tiles}
      <div class="figures">
        {#if view.cost}<span class="cost" data-testid="tool-cost">{view.cost}</span>{/if}
        {#if view.tiles}<span class="tiles">{view.tiles}</span>{/if}
      </div>
    {/if}
    {#if view.reason}
      <div class="reason" data-testid="tool-reason">{view.reason}</div>
    {/if}
  </div>
{/if}

<style>
  .tool-tooltip {
    position: absolute;
    z-index: 5;
    max-width: 240px;
    padding: 5px 9px;
    border-radius: 6px;
    border: 1px solid rgb(255 255 255 / 0.12);
    background: rgb(20 26 32 / 0.86);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
    color: #eef3ee;
    font:
      12px/1.4 system-ui,
      sans-serif;
    white-space: nowrap;
    pointer-events: none;
    user-select: none;
  }

  .flip-x {
    transform: translateX(-100%);
  }

  .flip-y {
    transform: translateY(-100%);
  }

  .flip-x.flip-y {
    transform: translate(-100%, -100%);
  }

  .figures {
    display: flex;
    gap: 8px;
    align-items: baseline;
  }

  .cost {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .tiles {
    color: rgb(238 243 238 / 0.7);
  }

  .reason {
    white-space: normal;
  }

  [data-tone='partial'] .reason {
    color: #ffb4a8;
  }

  [data-tone='error'] {
    border-color: rgb(255 92 80 / 0.7);
    background: rgb(70 18 16 / 0.9);
  }

  [data-tone='error'] .cost,
  [data-tone='error'] .reason {
    color: #ff8f84;
  }

  [data-tone='muted'] .reason {
    color: rgb(238 243 238 / 0.7);
  }
</style>
