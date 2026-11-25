<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { NotificationSeverity } from '../../core/events.ts';
  import { dateOf } from '../../core/sim/clock.ts';
  import type { UiNotification, UiSnapshot } from '../../game/ui-bridge.ts';
  import { pickTool } from '../actions.ts';
  import { formatMonthYear } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import type { BudgetTab } from '../i18n/management.ts';
  import { notificationFix, sameCause, type NotificationFix } from '../notification-actions.ts';
  import { getHud } from '../session-context.ts';
  import { ESC_FIRST_SELECTOR } from '../side-panel.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  interface Props {
    /** The log of the latest notifications is open. */
    logOpen: boolean;
    onCloseLog: () => void;
    /** Opens the budget window on a tab (a money notice's fix). */
    onBudget: (tab: BudgetTab) => void;
  }

  let { logOpen, onCloseLog, onBudget }: Props = $props();

  /** Toasts on screen at once; how long a non-critical one stays. */
  const MAX_TOASTS = 3;
  const TOAST_MS = 6000;
  /** A held toast stays at least this long after the pointer leaves the stack. */
  const TOAST_MIN_AFTER_HOLD_MS = 1500;

  const SEVERITY_ICON: Record<NotificationSeverity, IconName> = {
    hint: 'hint',
    info: 'info',
    warning: 'warning',
    critical: 'critical',
  };

  const { bridge, snapshot, tools } = getHud();
  const list = $derived(snapshot.current.notifications);
  const newestFirst = $derived([...list].reverse());

  /** Ids of the toasts on screen, oldest first. */
  let toastIds: number[] = $state([]);

  /** The dismissal timer of a non-critical toast; it waits while the pointer is over the toasts. */
  interface ToastTimer {
    handle: ReturnType<typeof setTimeout> | undefined;
    /** Milliseconds left on screen. */
    left: number;
    /** `performance.now()` when the timer was last armed. */
    since: number;
  }

  // Timers are not rendered: a plain record, not state.
  const timers: Record<number, ToastTimer> = {};
  /** The pointer is over the toasts: nothing expires while it is being read (or clicked). */
  let held = false;
  let seen = bridge.snapshot.notifications.at(-1)?.id ?? 0;

  function dismiss(id: number) {
    clearTimeout(timers[id]?.handle);
    delete timers[id];
    toastIds = toastIds.filter((t) => t !== id);
  }

  function arm(id: number) {
    const timer = timers[id];
    if (!timer || held) return;
    timer.since = performance.now();
    timer.handle = setTimeout(() => dismiss(id), timer.left);
  }

  function hold() {
    if (held) return;
    held = true;
    const now = performance.now();
    for (const timer of Object.values(timers)) {
      clearTimeout(timer.handle);
      timer.handle = undefined;
      timer.left = Math.max(TOAST_MIN_AFTER_HOLD_MS, timer.left - (now - timer.since));
    }
  }

  function release() {
    if (!held) return;
    held = false;
    for (const id of Object.keys(timers)) arm(Number(id));
  }

  /** Holds the timers while the pointer is over the stack; lets them go if the stack unmounts (log opened). */
  function holdOnHover(node: HTMLElement) {
    node.addEventListener('pointerenter', hold);
    node.addEventListener('pointerleave', release);
    return () => {
      node.removeEventListener('pointerenter', hold);
      node.removeEventListener('pointerleave', release);
      release();
    };
  }

  function onSnapshot(s: UiSnapshot) {
    const fresh = s.notifications.filter((n) => n.id > seen);
    if (fresh.length === 0) return;
    seen = fresh.at(-1)!.id;
    // A newer notice of a cause on screen (it doubled, the deficit went on) replaces its toast: one toast
    // a cause, with the latest numbers. Of several fresh ones of a cause, the newest shows.
    const byId = new Map(s.notifications.map((n) => [n.id, n]));
    for (const id of toastIds) {
      const old = byId.get(id);
      if (old && fresh.some((n) => sameCause(old, n))) dismiss(id);
    }
    const shown = fresh.filter((n, k) => !fresh.slice(k + 1).some((m) => sameCause(n, m)));
    const next = [...toastIds, ...shown.map((n) => n.id)];
    for (const id of next.slice(0, Math.max(0, next.length - MAX_TOASTS))) dismiss(id);
    toastIds = next.slice(-MAX_TOASTS);
    for (const n of shown) {
      if (n.severity !== 'critical' && toastIds.includes(n.id)) {
        timers[n.id] = { handle: undefined, left: TOAST_MS, since: 0 };
        arm(n.id);
      }
    }
  }

  // Toasts follow the stream of snapshots (new notifications appear once, then expire on their own).
  const unsubscribe = bridge.subscribe(onSnapshot);
  onDestroy(() => {
    unsubscribe();
    for (const timer of Object.values(timers)) clearTimeout(timer.handle);
  });

  /** A new city clears the log: its toasts go too. */
  const toasts = $derived(toastIds.map((id) => list.find((n) => n.id === id)).filter((n) => n !== undefined));

  function show(n: UiNotification) {
    if (n.tile) bridge.focusTile(n.tile);
  }

  /** The notice's fix: its build tool and map (at its place, if it has one), or the budget on a tab. */
  function fix(n: UiNotification, f: NotificationFix) {
    dismiss(n.id);
    if (f.kind === 'budget') {
      onBudget(f.tab);
      return;
    }
    pickTool({ bridge, tools }, f.tool, f.map, f.view);
    if (n.tile) bridge.focusTile(n.tile);
    if (logOpen) onCloseLog();
  }

  function closeLogOnEsc(event: KeyboardEvent) {
    // A window opened from here (the budget panel) or a dialog closes first.
    if (!logOpen || event.key !== 'Escape' || document.querySelector(ESC_FIRST_SELECTOR)) return;
    event.stopPropagation(); // the log closes; the tool and the selection stay
    onCloseLog();
  }
</script>

<svelte:window onkeydowncapture={closeLogOnEsc} />

{#snippet entry(n: UiNotification, f: NotificationFix | null)}
  {@const text = en.notifications.texts[n.key](n.params)}
  <span class={['severity', n.severity]} data-tip={en.notifications.severities[n.severity]}>
    <Icon name={SEVERITY_ICON[n.severity]} size={18} />
  </span>
  <span class="text">
    <strong>{text.title}</strong>
    <span class="body">{text.body}</span>
    {#if f}
      <button type="button" class="hud-button outlined fix" data-testid="notification-fix" onclick={() => fix(n, f)}>{f.label}</button>
    {/if}
  </span>
{/snippet}

{#if logOpen}
  <section class="log hud-panel" aria-label={en.notifications.log} data-testid="notification-log">
    <header>
      <h2>{en.notifications.log}</h2>
      <button type="button" class="hud-button close" aria-label={en.budget.close} onclick={onCloseLog}>
        <Icon name="close" size={16} />
      </button>
    </header>
    {#if newestFirst.length === 0}
      <p class="empty">{en.notifications.empty}</p>
    {:else}
      <ol>
        {#each newestFirst as n (n.id)}
          <li class="item" data-testid="notification-entry">
            {@render entry(n, notificationFix(n))}
            <span class="meta">
              <span class="date num">{formatMonthYear(dateOf(n.tick))}</span>
              {#if n.tile}
                <button type="button" class="hud-button locate" aria-label={en.notifications.showOnMap} data-tip={en.notifications.showOnMap} onclick={() => show(n)}>
                  <Icon name="target" size={15} />
                </button>
              {/if}
            </span>
          </li>
        {/each}
      </ol>
    {/if}
  </section>
{:else}
  <ol class="toasts" aria-live="polite" data-testid="toasts" {@attach holdOnHover}>
    {#each toasts as n (n.id)}
      {@const f = notificationFix(n)}
      <li class={['toast', 'hud-panel', n.severity]} data-testid="toast" data-key={n.key}>
        <div class="toast-row">
          {#if n.tile}
            <button type="button" class="toast-main" data-tip={en.notifications.showOnMap} onclick={() => show(n)}>
              {@render entry(n, null)}
            </button>
          {:else}
            <div class="toast-main">{@render entry(n, null)}</div>
          {/if}
          <button type="button" class="hud-button close" aria-label={en.notifications.dismiss} onclick={() => dismiss(n.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
        {#if f}
          <div class="toast-fix">
            <button type="button" class="hud-button outlined fix" data-testid="toast-fix" onclick={() => fix(n, f)}>{f.label}</button>
          </div>
        {/if}
      </li>
    {/each}
  </ol>
{/if}

<style>
  .toasts,
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .toasts {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .toast {
    display: flex;
    flex-direction: column;
    width: 320px;
    border-left: 3px solid var(--tone);
    animation: slide-in 0.22s ease-out;
  }

  .toast-row {
    display: flex;
    align-items: flex-start;
  }

  /* Under the text: the severity icon (18 px) and its gap (9 px) after the toast's padding (10 px). */
  .toast-fix {
    padding: 0 10px 9px 37px;
    margin-top: -3px;
  }

  .fix {
    align-self: flex-start;
    height: 24px;
    margin-top: 4px;
    padding: 0 9px;
    font-size: 12px;
  }

  .toast-fix .fix {
    margin-top: 0;
  }

  .toast-main {
    display: flex;
    flex: 1;
    gap: 9px;
    min-width: 0;
    padding: 9px 4px 9px 10px;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
  }

  button.toast-main {
    cursor: pointer;
    border-radius: var(--hud-radius) 0 0 var(--hud-radius);
  }

  button.toast-main:hover {
    background: var(--hud-hover);
  }

  .close {
    min-width: 26px;
    height: 26px;
    margin: 5px 5px 0 0;
    padding: 0;
    color: var(--hud-muted);
  }

  .hint {
    --tone: var(--hud-hint);
  }

  .info {
    --tone: var(--hud-info);
  }

  .warning {
    --tone: var(--hud-warn);
  }

  .critical {
    --tone: var(--hud-bad);
  }

  .critical.toast {
    background: rgb(70 22 20 / 0.86);
  }

  .severity {
    margin-top: 1px;
    color: var(--tone);
  }

  .text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }

  .body {
    color: var(--hud-muted);
    font-size: 12px;
  }

  .log {
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    /* A side panel's column while the column stacks into it (UX review Medium 7). */
    width: var(--column-w, 340px);
    max-height: var(--log-max, min(460px, calc(100vh - 220px)));
  }

  .log header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 4px 6px 14px;
    border-bottom: 1px solid var(--hud-divider);
  }

  .log h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
  }

  .log ol {
    overflow-y: auto;
    padding: 4px 0;
  }

  .item {
    display: flex;
    gap: 9px;
    padding: 7px 10px 7px 14px;
  }

  .item + .item {
    border-top: 1px solid var(--hud-divider);
  }

  .meta {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
    margin-left: auto;
    flex: none;
  }

  .date {
    color: var(--hud-faint);
    font-size: 11px;
    white-space: nowrap;
  }

  .locate {
    min-width: 26px;
    height: 24px;
    padding: 0;
    color: var(--hud-muted);
  }

  .empty {
    margin: 0;
    padding: 14px;
    color: var(--hud-muted);
  }

  @keyframes slide-in {
    from {
      opacity: 0;
      transform: translateX(16px);
    }
  }
</style>
