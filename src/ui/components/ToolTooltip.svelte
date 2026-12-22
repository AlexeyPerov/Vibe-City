<script lang="ts">
  import { BALANCE } from '../../core/config/balance.ts';
  import { canReplace } from '../../core/rules/cmd-place.ts';
  import type { PreviewInfo, ToolStateStore, ToolUiState } from '../../game/tools/index.ts';
  import { isBenignIssue, type ToolPreview } from '../../game/tools/preview-model.ts';
  import { formatMoney, formatMoneyDelta } from '../format.ts';
  import { en } from '../i18n/en.ts';

  let { tools }: { tools: ToolStateStore } = $props();

  type Tone = 'ok' | 'partial' | 'error' | 'muted';

  /** An effect line: `harm` in the smog colour of the preview's footprint, `gain` in green, `muted` grey. */
  interface Effect {
    text: string;
    tone: 'harm' | 'gain' | 'muted';
  }

  interface TooltipView {
    x: number;
    y: number;
    cost: string | null;
    tiles: string | null;
    /** Upkeep, capacity, reach and effects of what would be built (P2-09). */
    lines: string[];
    /** What it would do to the city around it (P2-D55): pollution, people served, lots lifted. */
    effects: Effect[];
    reason: string | null;
    /** Further reasons for red tiles (a road and part of a lot in one drag). */
    more: string[];
    /** What it would lack to work: shown in the warning colour, never a refusal. */
    warnings: string[];
    /** Buildings a placement with Shift takes down and who loses what (P2-D53), in the demolition colour. */
    demolish: string | null;
    /** This month's operating result as it would close now and the same with the upkeep this adds (`null`: no upkeep). */
    balance: { text: string; negative: boolean } | null;
    tone: Tone;
  }

  /** Gap between the cursor and the tooltip, px. */
  const GAP = 16;
  /** Flip to the other side of the cursor this close to the window edge, px. */
  const EDGE = 220;

  let innerWidth = $state(0);
  let innerHeight = $state(0);

  /** The figures the tool computed with the core (`ToolPreview.info`), as tooltip lines. */
  function infoLines(info: PreviewInfo | null): { lines: string[]; effects: Effect[]; warnings: string[] } {
    const t = en.tools;
    if (!info) return { lines: [], effects: [], warnings: [] };
    const harm = (text: string | null): Effect[] => (text ? [{ text, tone: 'harm' }] : []);
    if (info.type === 'placement') {
      const o = info.outlook;
      // Zoned lots it clears, unless something no option clears is in the way (P2-D53).
      const clears = canReplace(o.clearance) ? t.clears(o.clearance) : null;
      const lines = [clears, t.placementUpkeep(o), t.placementEffect(o), t.placementAir(o.kind), t.buildTime(o.buildDays)];
      const effect = info.effect ? t.effect(info.effect, o.gaps) : null;
      // What it does to the water (P4-04): a plant's pollution or the treatment plant's cleaning.
      const water = info.effect?.type === 'pollution' && info.effect.water ? t.waterEffect(info.effect.water) : null;
      const effects = [effect, water].filter((e): e is Effect => e !== null);
      return { lines: lines.filter((l): l is string => l !== null), effects, warnings: [] };
    }
    if (info.type === 'landfill') {
      const o = info.outlook;
      return {
        lines: [t.landfillUpkeep(o), t.landfillHolds(o)],
        effects: harm(info.harm ? t.landfillNuisance(info.harm) : null),
        warnings: o.offNetwork.length > 0 ? [t.landfillOffNetwork(o.offNetwork.length)] : [],
      };
    }
    if (info.type === 'line') {
      const o = info.outlook;
      const lines = [t.lineUpkeep(o), t.lineSkipped(o)].filter((l): l is string => l !== null);
      // A line without a working plant carries nothing yet: a warning, never a refusal.
      if (o.powered === 0) return { lines, effects: [], warnings: [t.lineConnects(o)] };
      const joins = t.lineJoins(o);
      return { lines: [...lines, t.lineConnects(o)], effects: [], warnings: joins ? [joins] : [] };
    }
    if (info.type === 'pipe') {
      const o = info.outlook;
      const lines = [t.pipeUpkeep(o), t.pipeSkipped(o)].filter((l): l is string => l !== null);
      // Pipes without a working pump carry nothing yet: a warning, never a refusal.
      if (o.working === 0) return { lines, effects: [], warnings: [t.pipeConnects(o)] };
      const dry = t.pipeDry(o);
      return { lines: [...lines, t.pipeConnects(o)], effects: [], warnings: dry ? [dry] : [] };
    }
    if (info.type === 'zone') {
      return {
        lines: [],
        effects: harm(info.harm ? t.industryPollutes(info.harm) : null),
        warnings: t.zoneOffNetwork(info.outlook),
      };
    }
    if (info.type === 'road') {
      const lines = [info.bridgeTiles > 0 ? t.bridge(info.bridgeTiles, info.bridgeCost) : null, info.officeCap > 0 ? t.simNation(info.officeCap) : null];
      return { lines: lines.filter((l): l is string => l !== null), effects: [], warnings: [] };
    }
    return { lines: t.densityLines(info.change), effects: [], warnings: [] };
  }

  /** Monthly upkeep the previewed action adds: a building or landfill at today's funding, roads per tile. */
  function addedUpkeep(p: ToolPreview): number {
    if (p.result.affected.length === 0) return 0;
    if (p.info?.type === 'placement' || p.info?.type === 'landfill' || p.info?.type === 'line' || p.info?.type === 'pipe') return p.info.outlook.upkeep;
    if (p.tool === 'road') return p.result.affected.length * BALANCE.money.road.upkeep;
    return 0;
  }

  /**
   * This month's operating result as it would close now — with what was built this month, as the budget's
   * "This month" column shows it — and the same with the upkeep this adds.
   */
  function balanceOf(p: ToolPreview): TooltipView['balance'] {
    const upkeep = addedUpkeep(p);
    const net = p.monthNet;
    if (net === null || upkeep <= 0) return null;
    const after = net - upkeep;
    return { text: en.tools.balance(formatMoneyDelta(net), formatMoneyDelta(after)), negative: after < 0 };
  }

  /** The tooltip's reason: R/C/I buildings in the way of a placement say how many and what replacing adds. */
  function reasonOf(p: ToolPreview): string | null {
    if (!p.issue) return null;
    if (p.issue === 'buildings_in_way' && p.info?.type === 'placement') return en.tools.replaceHint(p.info.outlook.clearance);
    return en.tools.issues[p.issue];
  }

  /** What a placement that applies (or lacks only the money) demolishes; `null` without buildings in the way. */
  function demolishOf(p: ToolPreview): string | null {
    if (p.info?.type !== 'placement' || p.result.affected.length === 0) return null;
    const c = p.info.outlook.clearance;
    return c.buildings.length > 0 ? en.tools.replaces(c) : null;
  }

  function describe(s: ToolUiState): TooltipView | null {
    if (s.notice) {
      const { issue, at } = s.notice;
      const tone = isBenignIssue(issue) ? 'muted' : 'error';
      return {
        x: at.x,
        y: at.y,
        cost: null,
        tiles: null,
        lines: [],
        effects: [],
        reason: en.tools.issues[issue],
        more: [],
        warnings: [],
        demolish: null,
        balance: null,
        tone,
      };
    }
    const p = s.preview;
    if (!p || !s.cursor) return null;
    // Hovering where a click would change nothing (and nothing is wrong) needs no tooltip.
    if (p.phase === 'hover' && p.severity === 'idle') return null;
    const { cost, affected } = p.result;
    const info = infoLines(p.info);
    const warnings = [...p.warnings.map((w) => en.tools.warnings[w]), ...info.warnings];
    const tone: Tone =
      p.severity === 'blocked'
        ? 'error'
        : p.severity === 'partial' || (p.severity === 'ok' && warnings.length > 0)
          ? 'partial'
          : p.severity === 'idle'
            ? 'muted'
            : 'ok';
    return {
      x: s.cursor.x,
      y: s.cursor.y,
      cost: cost > 0 ? formatMoney(cost) : null,
      tiles: affected.length > 0 ? en.tools.tiles(affected.length) : null,
      // The bulldozer on the Underground view takes pipes only (P4-02, P4-07).
      lines: p.cmd?.type === 'removePipes' ? [en.tools.removesPipes, ...info.lines] : info.lines,
      effects: info.effects,
      reason: reasonOf(p),
      more: p.reasons.slice(1, 3).map((code) => en.tools.issues[code]),
      warnings,
      demolish: demolishOf(p),
      balance: p.severity === 'blocked' ? null : balanceOf(p),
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
    {#each view.lines as line (line)}
      <div class="line" data-testid="tool-info">{line}</div>
    {/each}
    {#each view.effects as effect (effect.text)}
      <div class="line effect" data-testid="tool-effect" data-effect={effect.tone}>{effect.text}</div>
    {/each}
    {#if view.demolish}
      <div class="line demolish" data-testid="tool-demolish">{view.demolish}</div>
    {/if}
    {#if view.balance}
      <div class={['line', 'balance', { negative: view.balance.negative }]} data-testid="tool-balance">{view.balance.text}</div>
    {/if}
    {#if view.reason}
      <div class="reason" data-testid="tool-reason">{view.reason}</div>
    {/if}
    {#each view.more as reason (reason)}
      <div class="reason" data-testid="tool-reason-more">{reason}</div>
    {/each}
    {#each view.warnings as warning (warning)}
      <div class="warning" data-testid="tool-warning">{warning}</div>
    {/each}
  </div>
{/if}

<style>
  .tool-tooltip {
    position: absolute;
    z-index: 5;
    max-width: 280px;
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

  .reason,
  .line,
  .warning {
    white-space: normal;
  }

  .line {
    color: rgb(238 243 238 / 0.82);
  }

  .warning {
    color: #ffd27a;
  }

  /* Effects (P2-D55): harm in a warm tan (the footprint's charcoal would not read here), gains in green. */
  .effect[data-effect='harm'] {
    color: #f1c08f;
  }

  .effect[data-effect='gain'] {
    color: #a9e8a0;
  }

  .effect[data-effect='muted'] {
    color: rgb(238 243 238 / 0.62);
  }

  /* The demolition colour of the preview tiles (P2-D53). */
  .demolish {
    color: #f3a6ff;
  }

  .balance {
    font-variant-numeric: tabular-nums;
  }

  .balance.negative {
    color: #ff9d8f;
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
