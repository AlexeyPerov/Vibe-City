<script lang="ts">
  import { onDestroy } from 'svelte';

  // One styled tooltip for the HUD: any element with `data-tip` shows its text after a short hover (or on
  // keyboard focus), next to the element. It replaces the browser's `title` there, which comes late and
  // looks like another program. The Budget and Services side panels use it too (P2-D54); the modal
  // dialogs (New City, Save / Load, Controls) keep `title`: the top layer would cover this tip.

  /** Hover time before the tip shows, ms. */
  const DELAY_MS = 300;
  /** Gap between the element and the tip, px; the tip keeps this far from the window's edges. */
  const GAP = 6;
  const MARGIN = 8;
  const MAX_WIDTH = 300;

  interface Tip {
    text: string;
    x: number;
    y: number;
    /** Below the element (it is in the top half of the window), else above it. */
    below: boolean;
  }

  let tip: Tip | null = $state(null);
  let current: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function tipTarget(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    const el = target.closest<HTMLElement>('[data-tip]');
    return el && !el.closest('dialog') ? el : null;
  }

  function hide() {
    clearTimeout(timer);
    timer = undefined;
    current = null;
    tip = null;
  }

  function place(el: HTMLElement) {
    const text = el.dataset.tip;
    if (!text || !el.isConnected) return;
    const r = el.getBoundingClientRect();
    const below = r.top + r.height / 2 < window.innerHeight / 2;
    const half = Math.min(MAX_WIDTH, window.innerWidth - 2 * MARGIN) / 2;
    const x = Math.min(window.innerWidth - MARGIN - half, Math.max(MARGIN + half, r.left + r.width / 2));
    tip = { text, x, y: below ? r.bottom + GAP : r.top - GAP, below };
  }

  function show(el: HTMLElement, delay: number) {
    if (el === current) return;
    hide();
    current = el;
    timer = setTimeout(() => place(el), delay);
  }

  function over(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    const el = tipTarget(event.target);
    if (el) show(el, DELAY_MS);
    else if (current) hide();
  }

  function out(event: PointerEvent) {
    if (!current) return;
    const to = event.relatedTarget;
    if (to instanceof Node && current.contains(to)) return;
    hide();
  }

  function focusIn(event: FocusEvent) {
    const el = tipTarget(event.target);
    if (el && el.matches(':focus-visible')) show(el, 0);
  }

  onDestroy(() => clearTimeout(timer));
</script>

<svelte:document onpointerover={over} onpointerout={out} onpointerdown={hide} onfocusin={focusIn} onfocusout={hide} onkeydown={hide} />

{#if tip}
  <div
    class={['hud-tip', { below: tip.below }]}
    role="tooltip"
    data-testid="hud-tip"
    style:left={`${tip.x}px`}
    style:top={`${tip.y}px`}
    style:max-width={`${MAX_WIDTH}px`}
  >
    {tip.text}
  </div>
{/if}

<style>
  .hud-tip {
    position: fixed;
    z-index: 50;
    width: max-content;
    padding: 6px 9px;
    border-radius: 8px;
    border: 1px solid var(--hud-border);
    background: var(--hud-panel-strong);
    box-shadow: var(--hud-shadow);
    color: var(--hud-text);
    font: 12px/1.35 var(--hud-font);
    pointer-events: none;
    transform: translate(-50%, -100%);
    animation: tip-in 0.1s ease-out;
  }

  .hud-tip.below {
    transform: translate(-50%, 0);
  }

  @keyframes tip-in {
    from {
      opacity: 0;
    }
  }
</style>
