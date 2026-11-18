<script lang="ts">
  import { dateOf } from '../../core/sim/clock.ts';
  import { AUTOSAVE_SLOT, isPreviousSlot, type SaveMeta } from '../../persistence/slots.ts';
  import { formatMonthYear, formatMoney, formatSavedAt } from '../format.ts';
  import { en } from '../i18n/en.ts';
  import Icon from './Icon.svelte';

  interface Props {
    /** `null` while the list loads. */
    list: SaveMeta[] | null;
    busy: boolean;
    onload: (name: string) => void;
    /** Called after the inline confirmation. */
    ondelete: (name: string) => void;
  }

  let { list, busy, onload, ondelete }: Props = $props();

  const t = en.saves;

  /** The slot waiting for its delete confirmation. */
  let deleting = $state<string | null>(null);

  function describe(meta: SaveMeta): string {
    const s = meta.summary;
    if (!s) return '';
    return [formatMonthYear(dateOf(s.tick)), t.population(s.population), formatMoney(s.funds), t.mapSize(s.mapWidth, s.mapHeight)].join(' · ');
  }

  function confirmDelete(name: string) {
    deleting = null;
    ondelete(name);
  }
</script>

<section class="list" aria-labelledby="save-list-title">
  <h3 id="save-list-title">{t.list}</h3>
  {#if list === null}
    <p class="empty">{t.loading}</p>
  {:else if list.length === 0}
    <p class="empty">{t.empty}</p>
  {:else}
    <ul data-testid="save-list">
      {#each list as meta (meta.name)}
        {@const auto = meta.name === AUTOSAVE_SLOT}
        {@const previous = isPreviousSlot(meta.name)}
        <li class="item" data-testid={`save-row-${meta.name}`}>
          <div class="info">
            <div class="title">
              {#if auto}
                <span class="badge" title={t.autosaveHint}><Icon name="clock" size={12} />{t.autosave}</span>
              {:else if previous}
                <span class="badge previous" title={t.previousHint}><Icon name="undo" size={12} />{t.previous}</span>
              {/if}
              <strong>{meta.city ?? meta.name}</strong>
              {#if !auto && !previous && meta.city !== null}<span class="slot">{meta.name}</span>{/if}
            </div>
            {#if meta.broken}
              <small class="error">{t.unreadable}</small>
            {:else if meta.outdated}
              <small class="error" title={t.outdatedHint} data-testid={`save-outdated-${meta.name}`}>{t.outdated}</small>
              {#if meta.savedAt}<small class="when">{t.savedAt(formatSavedAt(meta.savedAt))}</small>{/if}
            {:else}
              <small class="num">{describe(meta)}</small>
              {#if meta.savedAt}<small class="when">{t.savedAt(formatSavedAt(meta.savedAt))}</small>{/if}
            {/if}
          </div>
          <div class="actions">
            {#if deleting === meta.name}
              <span class="confirm">{t.confirmDelete}</span>
              <button
                type="button"
                class="danger"
                disabled={busy}
                onclick={() => confirmDelete(meta.name)}
                data-testid={`save-delete-confirm-${meta.name}`}
              >{t.yes}</button>
              <button type="button" class="secondary" onclick={() => (deleting = null)}>{t.no}</button>
            {:else}
              {#if !meta.broken && !meta.outdated}
                <button
                  type="button"
                  class="secondary"
                  title={previous ? t.loadPreviousHint : t.loadHint(meta.name)}
                  disabled={busy}
                  onclick={() => onload(meta.name)}
                  data-testid={`save-load-${meta.name}`}
                >{t.load}</button>
              {/if}
              <button
                type="button"
                class="hud-button icon"
                aria-label={t.deleteHint(meta.name)}
                title={t.deleteHint(meta.name)}
                disabled={busy}
                onclick={() => (deleting = meta.name)}
                data-testid={`save-delete-${meta.name}`}
              ><Icon name="trash" size={16} /></button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  h3 {
    margin: 0;
    color: var(--hud-muted);
    font-size: 12px;
    font-weight: 400;
  }

  ul {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: min(320px, calc(100vh - 396px)); /* the note below takes up to three lines (P2-D57) */
    min-height: 60px;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }

  .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border: 1px solid rgb(255 255 255 / 0.08);
    border-radius: var(--hud-radius-sm);
    background: rgb(255 255 255 / 0.04);
  }

  .info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .title {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .title strong {
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .slot {
    color: var(--hud-faint);
    font-size: 11px;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 6px;
    border-radius: 9px;
    background: rgb(90 169 255 / 0.2);
    color: var(--hud-info);
    font-size: 11px;
    font-weight: 600;
  }

  .badge.previous {
    background: rgb(255 255 255 / 0.1);
    color: var(--hud-text);
  }

  .info small {
    color: var(--hud-muted);
  }

  .info .when {
    color: var(--hud-faint);
  }

  .info .error {
    color: var(--hud-bad);
  }

  .actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
  }

  .actions button:not(.hud-button) {
    height: 30px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--hud-radius-sm);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .actions button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .secondary {
    background: rgb(255 255 255 / 0.1);
    color: var(--hud-text);
  }

  .secondary:hover:not(:disabled) {
    background: rgb(255 255 255 / 0.16);
  }

  .danger {
    background: var(--hud-bad);
    color: #1d0d0b;
  }

  .icon {
    width: 30px;
    height: 30px;
    color: var(--hud-muted);
  }

  .confirm {
    color: var(--hud-bad);
    font-weight: 600;
  }

  .empty {
    margin: 0;
    padding: 14px 0;
    color: var(--hud-faint);
    text-align: center;
  }
</style>
