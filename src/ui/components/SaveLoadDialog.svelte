<script lang="ts">
  import { onMount } from 'svelte';
  import type { SaveManager } from '../../game/saves.ts';
  import { isSaveError } from '../../persistence/errors.ts';
  import { downloadSave, readSaveFile, SAVE_FILE_ACCEPT } from '../../persistence/file-io.ts';
  import { toSlotName, type SaveMeta } from '../../persistence/slots.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';
  import SaveList from './SaveList.svelte';

  let { saves, onclose }: { saves: SaveManager; onclose: () => void } = $props();

  const { bridge, snapshot } = getHud();
  const t = en.saves;

  // Saving, loading or importing: the city waits; its speed comes back when the dialog closes (P2-D44).
  onMount(() => bridge.holdClock());

  interface Status {
    ok: boolean;
    text: string;
    detail?: string;
  }

  /** Codes whose technical message adds nothing to the text. */
  const PLAIN: readonly string[] = ['not_found', 'unknown_format'];

  function errorStatus(error: unknown, prefix = ''): Status {
    const code = isSaveError(error) ? error.code : 'storage';
    const text = prefix ? `${prefix} ${t.errors[code]}.` : t.errors[code];
    if (PLAIN.includes(code)) return { ok: false, text };
    return { ok: false, text, detail: error instanceof Error ? error.message : String(error) };
  }

  /** `null` while the list loads. */
  let list = $state<SaveMeta[] | null>(null);
  let nameText = $state(toSlotName(snapshot.current.name) || 'city');
  let busy = $state(false);
  let status = $state<Status | null>(null);
  /** The slot a second press of Save overwrites. */
  let overwrite = $state<string | null>(null);
  /** The hidden file picker behind the Import button. */
  let fileInput: HTMLInputElement | null = null;

  function picker(node: HTMLInputElement) {
    fileInput = node;
    return () => {
      fileInput = null;
    };
  }

  const slot = $derived(toSlotName(nameText));
  const exists = $derived(list?.some((m) => m.name === slot) ?? false);
  const confirming = $derived(exists && overwrite === slot);

  async function refresh() {
    try {
      list = await saves.list();
    } catch (error) {
      list = [];
      status = errorStatus(error);
    }
  }

  onMount(() => {
    const failed = saves.startupError;
    if (failed) {
      status = errorStatus(failed.error, t.startFailed(failed.name));
      saves.dismissStartupError();
    }
    void refresh();
  });

  async function run(action: () => Promise<void>) {
    busy = true;
    status = null;
    try {
      await action();
    } catch (error) {
      status = errorStatus(error);
    } finally {
      busy = false;
    }
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!slot || busy) return;
    if (exists && !confirming) {
      overwrite = slot;
      return;
    }
    const name = slot;
    void run(async () => {
      await saves.save(name);
      overwrite = null;
      status = { ok: true, text: t.saved(name) };
      await refresh();
    });
  }

  function load(name: string) {
    void run(async () => {
      await saves.load(name);
      onclose();
    });
  }

  function remove(name: string) {
    void run(async () => {
      await saves.remove(name);
      status = { ok: true, text: t.deleted(name) };
      await refresh();
    });
  }

  function exportCity() {
    try {
      const { file, fileName } = saves.exportFile();
      downloadSave(file, fileName);
      status = { ok: true, text: t.exported(fileName) };
    } catch (error) {
      status = errorStatus(error);
    }
  }

  function importChosen(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = ''; // the same file can be picked again
    if (!file) return;
    void run(async () => {
      saves.importData(await readSaveFile(file));
      onclose();
    });
  }
</script>

<Modal title={t.title} {onclose} testid="save-load-dialog" width={540}>
  <div class="content">
    <p class="mode" title={t.modeHints[saves.mode]} data-testid="storage-mode">
      <Icon name={saves.mode === 'files' ? 'folder' : 'browser'} size={15} />
      <span>{t.modes[saves.mode]}</span>
      <small>{t.modeHints[saves.mode]}</small>
    </p>

    <form class="save-as" onsubmit={submit} novalidate>
      <label for="save-name">{t.saveAs}</label>
      <div class="row">
        <input
          id="save-name"
          type="text"
          bind:value={nameText}
          oninput={() => (overwrite = null)}
          maxlength={64}
          autocomplete="off"
          spellcheck="false"
          aria-describedby="save-name-hint"
          aria-invalid={!slot}
          data-testid="save-name"
        />
        <button type="submit" class={['primary', { warn: confirming }]} disabled={!slot || busy} data-testid="save-submit">
          <Icon name="save" size={16} />{confirming ? t.overwrite : t.save}
        </button>
      </div>
      <small id="save-name-hint" class="hint">{confirming ? t.overwriteHint(slot) : t.nameHint(slot)}</small>
    </form>

    <SaveList {list} {busy} onload={load} ondelete={remove} />

    <div class="files">
      <button type="button" class="secondary" title={t.exportHint} disabled={busy} onclick={exportCity} data-testid="export-save">
        <Icon name="download" size={16} />{t.export}
      </button>
      <button type="button" class="secondary" title={t.importHint} disabled={busy} onclick={() => fileInput?.click()} data-testid="import-save">
        <Icon name="upload" size={16} />{t.import}
      </button>
      <input {@attach picker} type="file" accept={SAVE_FILE_ACCEPT} hidden onchange={importChosen} data-testid="import-file" />
    </div>

    {#if status}
      <p class={['status', status.ok ? 'ok' : 'error']} role={status.ok ? 'status' : 'alert'} data-testid="save-status">
        {status.text}
        {#if status.detail}<small>{status.detail}</small>{/if}
      </p>
    {:else}
      <p class="status hint">{t.warning}</p>
    {/if}
  </div>
</Modal>

<style>
  .content {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .mode {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .mode span {
    color: var(--hud-text);
    font-weight: 600;
  }

  .mode small {
    overflow: hidden;
    color: var(--hud-faint);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .save-as {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  label {
    margin: 0;
    color: var(--hud-muted);
    font-size: 12px;
    font-weight: 400;
  }

  .row {
    display: flex;
    gap: 6px;
  }

  input[type='text'] {
    flex: 1;
    min-width: 0;
    height: 34px;
    padding: 0 10px;
    box-sizing: border-box;
    border: 1px solid rgb(255 255 255 / 0.16);
    border-radius: var(--hud-radius-sm);
    background: rgb(0 0 0 / 0.25);
    color: var(--hud-text);
    font: inherit;
    font-size: 14px;
  }

  input[type='text']:focus {
    border-color: var(--hud-active);
    outline: none;
  }

  input[aria-invalid='true'] {
    border-color: var(--hud-bad);
  }

  .hint {
    color: var(--hud-faint);
  }

  button:not(.hud-button) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 34px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--hud-radius-sm);
    font: inherit;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .primary {
    min-width: 116px;
    background: var(--hud-active);
    color: #0d1620;
  }

  .primary.warn {
    background: var(--hud-warn);
  }

  .secondary {
    background: rgb(255 255 255 / 0.1);
    color: var(--hud-text);
  }

  .secondary:hover:not(:disabled) {
    background: rgb(255 255 255 / 0.16);
  }

  .files {
    display: flex;
    gap: 8px;
  }

  .status {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    font-size: 12px;
  }

  .status small {
    color: var(--hud-faint);
    overflow-wrap: anywhere;
  }

  .ok {
    color: var(--hud-good);
  }

  .error {
    color: var(--hud-bad);
  }
</style>
