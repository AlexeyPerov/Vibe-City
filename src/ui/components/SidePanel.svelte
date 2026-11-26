<script lang="ts">
  import type { Snippet } from 'svelte';
  import { isFieldKey } from '../../game/input.ts';
  import { en } from '../i18n/en.ts';
  import { focusBack, panelKeepsKey, panelKeyRoute } from '../side-panel.ts';
  import Icon from './Icon.svelte';

  // The Budget and Services windows (P2-D54): a panel docked at the right edge under the top bar, not a
  // modal dialog. The city stays visible and alive around it — the camera, inspecting and building work —
  // so the player can watch a funding change work. Keys follow the last click: inside the panel they stay
  // there (sliders and tabs pick no tool), after a click on the map they are the game's. Esc closes it
  // from anywhere, after a modal dialog and before City issues and the log.

  interface Props {
    title: string;
    /** Called on Esc and the close button; the HUD removes the panel. */
    onclose: () => void;
    testid: string;
    children: Snippet;
  }

  let { title, onclose, testid, children }: Props = $props();

  let panel: HTMLElement | null = null;
  /** The panel had the keys last: it took the focus, or was clicked since the player clicked elsewhere. */
  let owns = true;

  /** Takes the focus as it opens (keys go to the panel) and gives it back as it closes, like a dialog. */
  function focusTrail(node: HTMLElement) {
    panel = node;
    const opener = document.activeElement;
    node.focus({ preventScroll: true });
    owns = true;
    return () => {
      panel = null;
      const back = focusBack(opener, document.activeElement, document.body, (el) => node.contains(el));
      if (back instanceof HTMLElement) back.focus({ preventScroll: true });
    };
  }

  /**
   * Keys the focused control in the panel uses (a slider's arrows, a button's Space, typing in a field) are
   * not game hotkeys: the window's listeners never see them. The rest reach the game (P3-D31).
   */
  function keepKeys(event: KeyboardEvent) {
    if (panelKeepsKey(event.target, event)) event.stopPropagation();
  }

  function within(target: EventTarget | null): boolean {
    return target instanceof Node && panel !== null && panel.contains(target);
  }

  /** A click or the focus elsewhere hands the keys over (the map's canvas, a field); in the panel, back. */
  function track(event: Event) {
    owns = within(event.target);
  }

  /**
   * Before anything else sees a key: Esc closes the panel wherever the focus is (the tool and the
   * selection stay); a key whose focus fell out of the panel onto the page — its element was removed —
   * is still the panel's, which takes the focus back.
   */
  function route(event: KeyboardEvent) {
    const target = event.target;
    const what = panelKeyRoute({
      key: event.key,
      modal: document.querySelector('dialog[open]') !== null,
      inside: within(target),
      typing: isFieldKey(target, event),
      stray: target === document.body || target === document.documentElement,
      owns,
    });
    if (what === 'pass') return;
    event.stopPropagation();
    if (what === 'close') onclose();
    else panel?.focus({ preventScroll: true });
  }
</script>

<svelte:window onkeydowncapture={route} />
<svelte:document onpointerdowncapture={track} onfocusin={track} />

<div
  class="side hud-panel"
  role="dialog"
  aria-labelledby={`${testid}-title`}
  tabindex="-1"
  data-side-panel
  data-testid={testid}
  {@attach focusTrail}
  onkeydown={keepKeys}
>
  <header>
    <h2 id={`${testid}-title`}>{title}</h2>
    <button type="button" class="hud-button" aria-label={en.budget.close} data-tip={en.budget.closeHint} onclick={onclose}>
      <Icon name="close" size={18} />
    </button>
  </header>
  <div class="body">
    {@render children()}
  </div>
</div>

<style>
  /* Fills the HUD's side region (its height is fixed: tabs never move, the body scrolls). */
  .side {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    background: var(--hud-panel-strong);
    font-size: 13px;
    line-height: 1.4;
    overflow: hidden;
    outline: none;
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 8px 6px 14px;
    border-bottom: 1px solid var(--hud-divider);
  }

  h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 650;
  }

  /* The contents lay out by the panel's width, not the window's. */
  .body {
    flex: 1;
    min-height: 0;
    padding: 12px 14px 14px;
    overflow: auto;
    overscroll-behavior: contain;
    container: side-panel / inline-size;
  }
</style>
