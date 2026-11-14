<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import type { UiBridge } from '../game/ui-bridge.ts';
  import BudgetPanel from './components/BudgetPanel.svelte';
  import DemandBars from './components/DemandBars.svelte';
  import InfoPanel from './components/InfoPanel.svelte';
  import NewCityDialog from './components/NewCityDialog.svelte';
  import Notifications from './components/Notifications.svelte';
  import OverlayLegend from './components/OverlayLegend.svelte';
  import OverlayToggle from './components/OverlayToggle.svelte';
  import SaveLoadDialog from './components/SaveLoadDialog.svelte';
  import ServicesPanel from './components/ServicesPanel.svelte';
  import Toolbar from './components/Toolbar.svelte';
  import ToolTooltip from './components/ToolTooltip.svelte';
  import TopBar from './components/TopBar.svelte';
  import { setHud, type HudContext } from './session-context.ts';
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

  let budgetOpen = $state(false);
  let servicesOpen = $state(false);
  // A save the page could not start from (`?load=`, a broken autosave): the dialog explains why.
  let saveLoadOpen = $state(bridge.saves?.startupError != null);
  let newCityOpen = $state(false);
  let logOpen = $state(false);
  /** Notifications up to this id have been seen in the log. */
  let lastRead = $state(0);

  const notifications = $derived(snapshot.current.notifications);
  const unread = $derived(logOpen ? 0 : notifications.filter((n) => n.id > lastRead).length);
  /** The info panel belongs to the inspect tool (build tools drop the selection). */
  const selected = $derived(snapshot.current.tool === 'inspect' ? snapshot.current.selected : null);
  const overlay = $derived(snapshot.current.overlay);

  function setLog(open: boolean) {
    logOpen = open;
    lastRead = Math.max(lastRead, notifications.at(-1)?.id ?? 0);
  }

  /** HUD buttons do not keep the keyboard focus after a click: hotkeys (Space, R, 1…) stay the game's. */
  function keepGameKeys(event: MouseEvent) {
    if (event.target instanceof Element && event.target.closest('button')) event.preventDefault();
  }
</script>

<svelte:document onmousedown={keepGameKeys} />

<div class="hud">
  <div class="region top">
    <TopBar
      {unread}
      onBudget={() => (budgetOpen = true)}
      onServices={() => (servicesOpen = true)}
      onSaveLoad={bridge.saves ? () => (saveLoadOpen = true) : null}
      onNewCity={() => (newCityOpen = true)}
      onLog={() => setLog(!logOpen)}
    />
  </div>
  <div class="region notices">
    <Notifications {logOpen} onCloseLog={() => setLog(false)} />
  </div>
  <div class="region bottom-left">
    {#if overlay !== 'none'}<OverlayLegend mode={overlay} />{/if}
    <OverlayToggle />
    <DemandBars />
  </div>
  <div class="region bottom-center"><Toolbar /></div>
  {#if selected}
    <div class="region bottom-right"><InfoPanel tile={selected} /></div>
  {/if}
</div>

<ToolTooltip {tools} />

{#if budgetOpen}<BudgetPanel onclose={() => (budgetOpen = false)} />{/if}
{#if servicesOpen}<ServicesPanel onclose={() => (servicesOpen = false)} />{/if}
{#if newCityOpen}<NewCityDialog onclose={() => (newCityOpen = false)} />{/if}
{#if saveLoadOpen && bridge.saves}<SaveLoadDialog saves={bridge.saves} onclose={() => (saveLoadOpen = false)} />{/if}

<style>
  .hud {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .region {
    position: absolute;
  }

  .top {
    top: var(--hud-edge);
    left: var(--hud-edge);
    right: var(--hud-edge);
  }

  .notices {
    top: calc(var(--hud-edge) + 52px);
    right: var(--hud-edge);
  }

  .bottom-left {
    left: var(--hud-edge);
    bottom: var(--hud-edge);
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--hud-gap);
  }

  .bottom-center {
    left: 50%;
    bottom: var(--hud-edge);
    transform: translateX(-50%);
  }

  .bottom-right {
    right: var(--hud-edge);
    bottom: 30px;
  }

  /*
   * Narrow windows (1024–1200 px): the centred toolbar (~575 px with the P2-09 tools) would reach under
   * the info panel, so the panel stands above the toolbar's row instead.
   */
  @media (max-width: 1200px) {
    .bottom-right {
      bottom: calc(var(--hud-edge) + 62px);
    }
  }
</style>
