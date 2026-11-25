<script lang="ts">
  import type { BreakdownRow } from '../i18n/diagnostics.ts';

  /**
   * Where an indicator of a home or workplace comes from (P3-14): its terms, folded under a link like the
   * desirability breakdown — crime (what homes breed, what the police prevent) and flammability.
   */
  interface Props {
    /** `data-testid` of the list and the prefix of its toggle's. */
    id: string;
    toggle: (open: boolean) => string;
    rows: readonly BreakdownRow[];
    total: { label: string; value: string };
    note: string;
  }

  let { id, toggle, rows, total, note }: Props = $props();

  let open = $state(false);
</script>

<div class="breakdown">
  <button type="button" class="toggle" aria-expanded={open} data-testid={`${id}-toggle`} onclick={() => (open = !open)}>
    {toggle(open)}
  </button>
  {#if open}
    <ul data-testid={id}>
      {#each rows as row (row.key)}
        <li data-testid={`${id}-term`} data-term={row.key} class={[row.tone]}>
          <span>{row.label}</span>
          <span class="num">{row.value}</span>
        </li>
      {/each}
      <li class="total"><span>{total.label}</span><span class="num" data-testid={`${id}-total`}>{total.value}</span></li>
    </ul>
    <p class="note">{note}</p>
  {/if}
</div>

<style>
  .breakdown {
    margin-top: 3px;
  }

  .toggle {
    padding: 0;
    border: 0;
    background: none;
    color: var(--hud-accent);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }

  .toggle:hover {
    text-decoration: underline;
  }

  ul {
    display: grid;
    gap: 1px;
    margin: 4px 0 0;
    padding: 0;
    list-style: none;
    font-size: 12px;
  }

  li {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }

  /* A term that raises crime or flammability is bad news; one that lowers it good. */
  .up .num {
    color: var(--hud-bad);
  }

  .down .num {
    color: var(--hud-good);
  }

  .total {
    margin-top: 2px;
    padding-top: 2px;
    border-top: 1px solid var(--hud-divider);
    font-weight: 600;
  }

  .note {
    margin: 3px 0 0;
    color: var(--hud-muted);
    font-size: 11px;
    line-height: 1.3;
  }
</style>
