<script lang="ts">
  import { onDestroy } from 'svelte';
  import { isQuickSaveShortcut, isTextField } from '../../game/input.ts';
  import type { SaveManager } from '../../game/saves.ts';
  import { en } from '../i18n/en.ts';
  import { QUICK_SAVE_NOTE_MS, quickSaveFailed, quickSaveNote, type QuickSaveState } from '../quick-save.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';

  // Quick save, Ctrl+S / ⌘S (DECISIONS P2-D62): the key and the note under the top bar. No dialog, the
  // clock runs on; the slot is the save manager's choice. A written save's note goes by itself, a failure
  // stays until dismissed and offers Save / Load (Export file there keeps the city too).

  interface Props {
    saves: SaveManager;
    /** Opens Save / Load (from a failure's note). */
    onSaveLoad: () => void;
  }

  let { saves, onSaveLoad }: Props = $props();

  const { snapshot } = getHud();
  const t = en.saves.quick;

  let outcome: QuickSaveState | null = $state(null);
  const note = $derived(outcome ? quickSaveNote(outcome) : null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The latest press: an older press's outcome does not replace its note. */
  let press = 0;
  onDestroy(() => clearTimeout(timer));

  async function quickSave() {
    const id = ++press;
    clearTimeout(timer);
    const city = snapshot.current.name;
    outcome = { kind: 'saving', city };
    try {
      const meta = await saves.quickSave();
      if (id !== press) return;
      outcome = { kind: 'saved', city: meta.city ?? city, slot: meta.name };
      timer = setTimeout(() => (outcome = null), QUICK_SAVE_NOTE_MS);
    } catch (error) {
      if (id === press) outcome = quickSaveFailed(city, error);
    }
  }

  /**
   * Ctrl+S / ⌘S, taken from the browser's "Save page as" — not in a text field and not over a modal dialog
   * (their keys stay theirs). In the capture phase: keys in the Budget or Services panel stay there, this
   * one saves from there too.
   */
  function key(event: KeyboardEvent) {
    if (!isQuickSaveShortcut(event) || isTextField(event.target) || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    if (!event.repeat) void quickSave();
  }

  function dismiss() {
    clearTimeout(timer);
    outcome = null;
  }

  function openSaveLoad() {
    dismiss();
    onSaveLoad();
  }
</script>

<svelte:window onkeydowncapture={key} />

{#if note}
  <div class={['note', 'hud-panel', note.tone]} role={note.tone === 'bad' ? 'alert' : 'status'} data-testid="quick-save-note" data-tone={note.tone}>
    <span class="icon"><Icon name={note.tone === 'bad' ? 'warning' : note.tone === 'ok' ? 'check' : 'save'} size={16} /></span>
    <span class="text">
      <strong>{note.text}</strong>
      {#if note.reason}<span>{note.reason}</span>{/if}
      {#if note.detail}<small class="detail">{note.detail}</small>{/if}
      {#if note.hint}
        <span class="hint">{note.hint}</span>
        <button type="button" class="hud-button outlined open" data-testid="quick-save-open" onclick={openSaveLoad}>
          <Icon name="save" size={14} />{t.openSaveLoad}
        </button>
      {/if}
    </span>
    {#if note.tone === 'bad'}
      <button type="button" class="hud-button close" aria-label={t.dismiss} data-tip={t.dismiss} data-testid="quick-save-dismiss" onclick={dismiss}>
        <Icon name="close" size={14} />
      </button>
    {/if}
  </div>
{/if}

<style>
  .note {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    max-width: min(420px, calc(100vw - 32px));
    padding: 7px 10px;
    box-sizing: border-box;
    font-size: 13px;
    line-height: 1.3;
  }

  /* A written save's note never takes a click from the map under it. */
  .note:not(.bad) {
    pointer-events: none;
  }

  .icon {
    display: flex;
    flex: none;
    padding-top: 1px;
    color: var(--hud-muted);
  }

  .ok .icon {
    color: var(--hud-good);
  }

  .bad .icon {
    color: var(--hud-bad);
  }

  .text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
  }

  strong {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .detail {
    color: var(--hud-faint);
    font-size: 11px;
    overflow-wrap: anywhere;
  }

  .hint {
    color: var(--hud-muted);
    font-size: 12px;
  }

  .open {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    margin-top: 4px;
    padding: 0 10px;
    font-size: 12px;
  }

  .close {
    flex: none;
    width: 24px;
    height: 24px;
    padding: 0;
    color: var(--hud-muted);
  }
</style>
