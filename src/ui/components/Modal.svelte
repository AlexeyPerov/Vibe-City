<script lang="ts">
  import type { Snippet } from 'svelte';
  import { en } from '../i18n/en.ts';
  import Icon from './Icon.svelte';

  interface Props {
    title: string;
    /** Called when the dialog closes: Esc, the close button or a click on the backdrop. */
    onclose: () => void;
    testid: string;
    width?: number;
    /** A fixed height (CSS length) for windows with tabs: switching tabs never moves the tabs; the body scrolls. */
    height?: string | null;
    children: Snippet;
  }

  let { title, onclose, testid, width = 440, height = null, children }: Props = $props();

  /** The press started on the backdrop (a drag that ends there, e.g. off a slider, does not close). */
  let pressedBackdrop = false;

  let dialog: HTMLDialogElement | null = null;

  /** Opens as a modal (focus trap, inert map) as soon as it is in the document. */
  function open(node: HTMLDialogElement) {
    dialog = node;
    node.showModal();
    return () => {
      dialog = null;
      if (node.open) node.close();
    };
  }

  /** Keys pressed inside the dialog are not game hotkeys (Esc closes the dialog, not the tool). */
  function keepKeys(event: KeyboardEvent) {
    event.stopPropagation();
  }

  /**
   * The focus may fall out of the dialog onto the page body (the focused element was removed, e.g. a
   * tab's content): keys still belong to the open dialog, not to the map behind it, and Esc closes it.
   */
  function strayKeys(event: KeyboardEvent) {
    if (!dialog?.open || (event.target instanceof Node && dialog.contains(event.target))) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close();
    }
  }

  /** A click on the backdrop lands on the dialog element itself. */
  function backdropDown(event: PointerEvent & { currentTarget: HTMLDialogElement }) {
    pressedBackdrop = event.target === event.currentTarget;
  }

  function backdropClick(event: MouseEvent & { currentTarget: HTMLDialogElement }) {
    if (pressedBackdrop && event.target === event.currentTarget) event.currentTarget.close();
    pressedBackdrop = false;
  }

  function closeDialog(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    event.currentTarget.closest('dialog')?.close();
  }
</script>

<svelte:window onkeydowncapture={strayKeys} />

<dialog
  class={['modal', { fixed: height !== null }]}
  aria-labelledby={`${testid}-title`}
  data-testid={testid}
  style:--modal-width={`${width}px`}
  style:--modal-height={height}
  {@attach open}
  {onclose}
  onkeydown={keepKeys}
  onpointerdown={backdropDown}
  onclick={backdropClick}
>
  <div class="frame">
    <header>
      <h2 id={`${testid}-title`}>{title}</h2>
      <button type="button" class="hud-button" aria-label={en.budget.close} onclick={closeDialog}>
        <Icon name="close" size={18} />
      </button>
    </header>
    <div class="body">
      {@render children()}
    </div>
  </div>
</dialog>

<style>
  .modal {
    width: min(var(--modal-width), calc(100vw - 32px));
    max-height: calc(100vh - 48px);
    padding: 0;
    border: 1px solid var(--hud-border);
    border-radius: 14px;
    background: var(--hud-panel-strong);
    box-shadow: 0 18px 48px rgb(0 0 0 / 0.45);
    color: var(--hud-text);
    font-family: var(--hud-font);
    font-size: 13px;
    line-height: 1.4;
    pointer-events: auto;
    overflow: hidden;
  }

  .modal.fixed {
    height: min(var(--modal-height), calc(100vh - 48px));
  }

  .modal.fixed .frame {
    height: 100%;
  }

  .modal.fixed .body {
    flex: 1;
    min-height: 0;
  }

  .modal::backdrop {
    background: rgb(8 12 16 / 0.35);
    backdrop-filter: blur(2px);
  }

  .frame {
    display: flex;
    flex-direction: column;
    max-height: calc(100vh - 48px);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 12px 8px 18px;
    border-bottom: 1px solid var(--hud-divider);
  }

  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 650;
  }

  .body {
    padding: 14px 18px 18px;
    overflow: auto;
  }
</style>
