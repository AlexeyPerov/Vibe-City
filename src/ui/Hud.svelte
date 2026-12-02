<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import type { ZoneKey } from '../core/types.ts';
  import { isFieldKey } from '../game/input.ts';
  import { familyOf, usesZoneDensity } from '../game/tools/index.ts';
  import type { UiBridge } from '../game/ui-bridge.ts';
  import BudgetPanel from './components/BudgetPanel.svelte';
  import CityIssuesPanel from './components/CityIssuesPanel.svelte';
  import ControlsDialog from './components/ControlsDialog.svelte';
  import DemandBars from './components/DemandBars.svelte';
  import DemandPanel from './components/DemandPanel.svelte';
  import FirstSteps from './components/FirstSteps.svelte';
  import HudTooltip from './components/HudTooltip.svelte';
  import InfoPanel from './components/InfoPanel.svelte';
  import IssueFixBar from './components/IssueFixBar.svelte';
  import NewCityDialog from './components/NewCityDialog.svelte';
  import Notifications from './components/Notifications.svelte';
  import OverlayLegend from './components/OverlayLegend.svelte';
  import OverlayToggle from './components/OverlayToggle.svelte';
  import QuickSave from './components/QuickSave.svelte';
  import SaveLoadDialog from './components/SaveLoadDialog.svelte';
  import ServicesPanel from './components/ServicesPanel.svelte';
  import Toolbar from './components/Toolbar.svelte';
  import ToolTooltip from './components/ToolTooltip.svelte';
  import TopBar from './components/TopBar.svelte';
  import { showMap } from './actions.ts';
  import { ContextMapFollower } from './context-map.ts';
  import { createFirstSteps } from './first-steps.svelte.ts';
  import { DOCK_STACK_QUERY, dockShares } from './hud-layout.ts';
  import { forCity, issuesStep, ISSUES_CLOSED, type IssuesEvent, type IssuesView } from './issue-fix.ts';
  import { measureHeight } from './measure.ts';
  import { setHud, type HudContext } from './session-context.ts';
  import { togglePanel, type SidePanelId } from './side-panel.ts';
  import type { BudgetTab } from './i18n/management.ts';
  import { createSnapshotState } from './snapshot.svelte.ts';

  interface Props {
    bridge: UiBridge;
    tools: HudContext['tools'];
  }

  let props: Props = $props();

  // The bridge and the tool controller live as long as the page: read them once.
  const { bridge, tools } = untrack(() => props);
  const snapshot = createSnapshotState(bridge);
  setHud({ bridge, snapshot, tools });
  onDestroy(() => snapshot.dispose());
  // The first steps checklist of a new city (P2-D49); this browser remembers when it is done or closed.
  const firstSteps = createFirstSteps(bridge);
  onDestroy(() => firstSteps.dispose());

  /** The Budget or Services panel docked at the right edge (P2-D54); one at a time. */
  let panel: SidePanelId | null = $state(null);
  /** The budget's tab: the top bar opens Overview, the fixes Funding or Forecast; then the player picks. */
  let budgetTab: BudgetTab = $state('overview');
  /**
   * City issues: the list open, and the cause of the build fix picked in it — followed by the fix bar while
   * the list is folded for the tool, marked in the list when it comes back (UX review Low 1).
   */
  let issues: IssuesView = $state.raw(ISSUES_CLOSED);
  /**
   * The zone the demand panel explains (UX review Medium 5), `null` while it is closed. It and the side
   * panel take turns: on a narrow window the right column beside the side panel reaches the middle where
   * the demand panel stands.
   */
  let demandZone: ZoneKey | null = $state(null);
  // A save the page could not start from (`?load=`, a broken autosave): the dialog explains why.
  let saveLoadOpen = $state(bridge.saves?.startupError != null);
  let newCityOpen = $state(false);
  let controlsOpen = $state(false);
  let logOpen = $state(false);
  /** Notifications up to this id have been seen in the log. */
  let lastRead = $state(0);
  /** Height of the first steps panel (it heads the right column; the info panel keeps below it). */
  let stepsHeight = $state(0);
  /** Heights of City issues or the log and of the info panel while they share a side panel's column. */
  let columnHeight = $state(0);
  let infoHeight = $state(0);
  /**
   * A window too narrow for the right column beside an open side panel (UX review Medium 7): City issues
   * or the log take the top of the panel's column, the info panel its bottom, the panel the rest.
   */
  const narrowDock = new MediaQuery(DOCK_STACK_QUERY);

  // Picking a tool opens the map of what it builds; leaving it closes that map (the player's own stays).
  // Back in Inspect after a fix, City issues comes back where the player left it (UX review Low 1).
  const contextMaps = new ContextMapFollower();
  onDestroy(
    tools.subscribe((s) => {
      contextMaps.onTool(s.tool, bridge.overlay, (map) => showMap({ bridge }, map));
      stepIssues({ type: 'tool', tool: s.tool });
    }),
  );

  const notifications = $derived(snapshot.current.notifications);
  /** City issues of the city in play (a new city or a load ends a fix). */
  const issuesNow = $derived(forCity(issues, snapshot.current.cityKey));
  const issuesOpen = $derived(issuesNow.open);
  /** The cause of the last build fix: in the bar while the list is folded, marked in the list when it is back. */
  const fix = $derived(issuesNow.fix);
  const unread = $derived(logOpen ? 0 : notifications.filter((n) => n.id > lastRead).length);
  /** The info panel belongs to the inspect tool (build tools drop the selection). */
  const selected = $derived(snapshot.current.tool === 'inspect' ? snapshot.current.selected : null);
  const overlay = $derived(snapshot.current.overlay);
  // The Underground view (P4-02): the bulldozer takes pipes out while it is on screen.
  $effect(() => tools.setUnderground(overlay === 'underground'));
  /** A tool palette or the density picker stands above the toolbar: the side panel ends above it too. */
  const raised = $derived(usesZoneDensity($tools.tool) || familyOf($tools.tool) !== null);
  /**
   * City issues (or its fix bar) and the log take the column's top while open, and a side panel pushes the
   * column toward the middle of the map: the checklist steps aside until they close.
   */
  const stepsShown = $derived(firstSteps.shown && !issuesOpen && fix === null && !logOpen && panel === null);
  const stacked = $derived(panel !== null && narrowDock.current);
  /** What shares the side panel's column while it is stacked; toasts keep left of the panel. */
  const columnIn = $derived(stacked && (issuesOpen || logOpen));
  const infoIn = $derived(stacked && selected !== null);
  const shares = $derived(dockShares(columnIn, infoIn));

  function setLog(open: boolean) {
    logOpen = open;
    if (open) issues = ISSUES_CLOSED;
    lastRead = Math.max(lastRead, notifications.at(-1)?.id ?? 0);
  }

  /** The city summary takes the place of the toasts and the log under the top bar; the fix bar heads the toasts. */
  function stepIssues(event: IssuesEvent) {
    const was = forCity(issues, snapshot.current.cityKey);
    const next = issuesStep(was, event);
    if (next === issues) return;
    issues = next;
    if (next.open && !was.open) setLog(false);
  }

  /** The Controls window's "Show first steps": the checklist comes back at the top of the column. */
  function showFirstSteps() {
    controlsOpen = false;
    stepIssues({ type: 'close' });
    panel = null;
    if (logOpen) setLog(false);
    firstSteps.reopen();
  }

  /** A fix (City issues, a notification, a Services card) opens the budget on its tab, open or not. */
  function openBudget(tab: BudgetTab = 'overview') {
    budgetTab = tab;
    panel = 'budget';
    demandZone = null;
  }

  /** The top bar's Budget and Services buttons open their panel in place of the other one, or close it. */
  function togglePanelOf(which: SidePanelId) {
    if (which === 'budget' && panel !== 'budget') budgetTab = 'overview';
    panel = togglePanel(panel, which);
    if (panel !== null) demandZone = null;
  }

  /** A demand bar opens the panel on its zone, switches to it, or closes the panel when it shows that zone. */
  function toggleDemand(zone: ZoneKey) {
    demandZone = demandZone === zone ? null : zone;
    if (demandZone !== null) panel = null;
  }

  function closePanel() {
    panel = null;
  }

  /** HUD buttons do not keep the keyboard focus after a click: hotkeys (Space, R, 1…) stay the game's. */
  function keepGameKeys(event: MouseEvent) {
    if (event.target instanceof Element && event.target.closest('button')) event.preventDefault();
  }

  /** `?` or F1 opens the controls (not while typing — a focused slider does not count — nor over another window). */
  function helpKey(event: KeyboardEvent) {
    if (event.key !== '?' && event.key !== 'F1' && event.code !== 'F1') return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (isFieldKey(event.target, event)) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault(); // F1 is the browser's help otherwise
    controlsOpen = true;
  }
</script>

<svelte:document onmousedown={keepGameKeys} />
<svelte:window onkeydown={helpKey} />

<div
  class={['hud', { split: issuesOpen && selected !== null && !stacked, docked: panel !== null, stacked, raised, 'column-in': columnIn, 'info-in': infoIn }]}
  style:--steps-h={stepsShown ? `${stepsHeight}px` : '0px'}
  style:--column-h={columnIn ? `${columnHeight}px` : '0px'}
  style:--info-h={infoIn ? `${infoHeight}px` : '0px'}
  style:--column-share={shares.column}
  style:--info-share={shares.info}
>
  <!-- First in the HUD: menus and tips of the other panels draw over it. -->
  {#if panel}
    <div class="region side">
      {#if panel === 'budget'}
        <BudgetPanel bind:tab={budgetTab} onclose={closePanel} />
      {:else}
        <ServicesPanel onclose={closePanel} onBudget={openBudget} />
      {/if}
    </div>
  {/if}
  <div class="region top">
    <TopBar
      {unread}
      {panel}
      onBudget={() => togglePanelOf('budget')}
      onServices={() => togglePanelOf('services')}
      onSaveLoad={bridge.saves ? () => (saveLoadOpen = true) : null}
      onNewCity={() => (newCityOpen = true)}
      onLog={() => setLog(!logOpen)}
      onIssues={() => stepIssues({ type: 'toggle' })}
      onControls={() => (controlsOpen = true)}
    />
  </div>
  <div class="region notices" {@attach columnIn && measureHeight((h) => (columnHeight = h))}>
    {#if stepsShown}
      <div class="steps" bind:offsetHeight={stepsHeight}><FirstSteps steps={firstSteps} compact={selected !== null} /></div>
    {/if}
    {#if issuesOpen}
      <CityIssuesPanel
        {fix}
        onclose={() => stepIssues({ type: 'close' })}
        onfix={(picked) => stepIssues({ type: 'fix', fix: picked })}
        onBudget={openBudget}
      />
    {:else}
      {#if fix}<IssueFixBar {fix} onback={() => stepIssues({ type: 'back' })} ondismiss={() => stepIssues({ type: 'close' })} />{/if}
      <Notifications {logOpen} onCloseLog={() => setLog(false)} onBudget={openBudget} />
    {/if}
  </div>
  <div class="region bottom-left">
    {#if overlay !== 'none'}<OverlayLegend mode={overlay} view={snapshot.current.overlayView} />{/if}
    <OverlayToggle />
    <DemandBars open={demandZone} ontoggle={toggleDemand} />
    {#if demandZone}
      <div class="demand-why">
        <DemandPanel zone={demandZone} onzone={(zone) => (demandZone = zone)} onclose={() => (demandZone = null)} onBudget={openBudget} />
      </div>
    {/if}
  </div>
  <div class="region bottom-center"><Toolbar /></div>
  {#if bridge.saves}
    <!-- Quick save's key and its note, centred under the top bar (P2-D62). -->
    <div class="region quick-save"><QuickSave saves={bridge.saves} onSaveLoad={() => (saveLoadOpen = true)} /></div>
  {/if}
  {#if selected}
    <div class="region bottom-right" {@attach infoIn && measureHeight((h) => (infoHeight = h))}><InfoPanel tile={selected} /></div>
  {/if}
</div>

<ToolTooltip {tools} />
<HudTooltip />

{#if newCityOpen}<NewCityDialog onclose={() => (newCityOpen = false)} />{/if}
{#if controlsOpen}<ControlsDialog onclose={() => (controlsOpen = false)} onFirstSteps={showFirstSteps} />{/if}
{#if saveLoadOpen && bridge.saves}<SaveLoadDialog saves={bridge.saves} onclose={() => (saveLoadOpen = false)} />{/if}

<style>
  /*
   * The right column: the first steps of a new city (P2-D49) and the notices (toasts, the log or the city
   * summary) under the top bar, the info panel above the bottom edge. Their heights are shared through
   * variables, so the info panel never reaches under the top bar or the checklist and, with the city
   * summary open (`split`; the checklist steps aside then), the two stack without overlap.
   */
  .hud {
    /* Under the top bar: one row at every supported width (its buttons drop their words below 1260 px). */
    --notices-top: calc(var(--hud-edge) + 52px);
    --info-bottom: 30px;
    /* The Budget or Services panel at the right edge (P2-D54); the right column moves left of it. */
    --side-w: clamp(344px, 30vw, 420px);
    --side-space: 0px;
    /* Above the toolbar's row; above the palette or density picker over it while one is shown. */
    --side-bottom: calc(var(--hud-edge) + 62px);
    /* `--steps-h`: the first steps panel at the top of the column, 0 while it is not shown (P2-D49). */
    --info-max: calc(100vh - var(--notices-top) - var(--steps-h, 0px) - var(--info-bottom) - 8px);
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  /*
   * A side panel is open: it takes the right edge from under the top bar down to the toolbar's row, and
   * the right column (the checklist, toasts, City issues, the info panel) stands left of it, the info
   * panel above the toolbar's row (the toolbar reaches under it otherwise).
   */
  .hud.docked {
    --side-space: calc(var(--side-w) + var(--hud-gap));
    --info-bottom: calc(var(--hud-edge) + 62px);
  }

  /*
   * A window too narrow for the column beside the panel (below 1600 px it would reach the screen centre,
   * UX review Medium 7): the column stacks into the panel's own column instead, at its width. City issues
   * or the log take its top, the info panel its bottom (each up to a share of the column's height), the
   * panel the height between them. Toasts keep left of the panel, at the top, as before (P2-D54): over
   * the panel they would cover its tabs, and a toast stays while the pointer is over it.
   */
  .hud.stacked {
    --side-space: 0px;
    --column-w: var(--side-w);
    --info-w: var(--side-w);
    --dock-h: calc(100vh - var(--notices-top) - var(--side-bottom));
    --issues-max: calc(var(--dock-h) * var(--column-share));
    --log-max: calc(var(--dock-h) * var(--column-share));
    --info-max: calc(var(--dock-h) * var(--info-share));
  }

  .hud.raised {
    --side-bottom: calc(var(--hud-edge) + 118px);
  }

  .hud.split {
    --info-max: 45vh;
    --issues-max: calc(100vh - var(--notices-top) - var(--info-bottom) - 45vh - 12px);
  }

  .region {
    position: absolute;
  }

  .top {
    top: var(--hud-edge);
    left: var(--hud-edge);
    right: var(--hud-edge);
  }

  .side {
    top: var(--notices-top);
    right: var(--hud-edge);
    bottom: var(--side-bottom);
    width: var(--side-w);
  }

  .stacked.column-in .side {
    top: calc(var(--notices-top) + var(--column-h) + var(--hud-gap));
  }

  .stacked:not(.column-in) .notices {
    right: calc(var(--hud-edge) + var(--side-w) + var(--hud-gap));
  }

  .stacked.info-in .side {
    bottom: calc(var(--info-bottom) + var(--info-h) + var(--hud-gap));
  }

  .notices {
    top: var(--notices-top);
    right: calc(var(--hud-edge) + var(--side-space));
  }

  /* The checklist heads the column; toasts follow under it. */
  .steps {
    padding-bottom: var(--hud-gap);
  }

  /*
   * The maps panel, the demand bars and, while a map is shown, its legend on top. The column never
   * reaches under the top bar: a legend taller than the room left scrolls (UX review Medium 7).
   */
  .bottom-left {
    left: var(--hud-edge);
    bottom: var(--hud-edge);
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--hud-gap);
    max-height: calc(100vh - var(--notices-top) - var(--hud-edge));
  }

  .bottom-left > :global(*) {
    flex: none;
  }

  .bottom-left > :global([data-testid='overlay-legend']) {
    flex: 0 1 auto;
    min-height: 0;
  }

  /*
   * The demand panel (UX review Medium 5): right of the maps column and the bars, its bottom on the side
   * panel's line — above the toolbar's row, and above a palette or the density picker while one is shown.
   */
  .demand-why {
    --demand-max: calc(100vh - var(--notices-top) - var(--side-bottom) - var(--hud-gap));
    position: absolute;
    left: calc(100% + var(--hud-gap));
    bottom: calc(var(--side-bottom) - var(--hud-edge));
  }

  .bottom-center {
    left: 50%;
    bottom: var(--hud-edge);
    transform: translateX(-50%);
  }

  .bottom-right {
    right: calc(var(--hud-edge) + var(--side-space));
    bottom: var(--info-bottom);
  }

  /* Under the top bar, in the middle of the map left of a side panel (nothing else stands there). */
  .quick-save {
    top: var(--notices-top);
    left: 50%;
    transform: translateX(-50%);
  }

  .docked .quick-save {
    left: calc((100% - var(--side-w) - var(--hud-gap)) / 2);
  }

  /*
   * Narrower windows (up to `INFO_BESIDE_TOOLBAR_MIN_WIDTH`, hud-layout.ts): the centred toolbar (~700 px with
   * the eight P3-13 families) would reach under the info panel, so the panel stands above the toolbar's row.
   */
  @media (max-width: 1399.98px) {
    .hud {
      --info-bottom: calc(var(--hud-edge) + 62px);
    }
  }
</style>
