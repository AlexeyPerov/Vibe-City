<script lang="ts">
  import type { Snippet } from 'svelte';
  import { inspectorSections, type InspectorSection } from '../inspector-sections.svelte.ts';

  // A folding section of the inspector (UX review Medium 7): the heading is a button that opens or folds
  // it; a folded one still says the gist in a line. The body stays in the document, hidden.

  interface Props {
    id: InspectorSection;
    title: string;
    /** What the folded section still says (a count, a value); its tone colours it. */
    summary?: string;
    tone?: 'good' | 'warn' | 'bad' | 'muted';
    children: Snippet;
  }

  let { id, title, summary, tone = 'muted', children }: Props = $props();

  const open = $derived(inspectorSections.isOpen(id));
</script>

<section class="fold" aria-label={title} data-testid={`info-section-${id}`} data-open={open}>
  <h3>
    <button
      type="button"
      class="toggle"
      aria-expanded={open}
      aria-controls={`info-section-body-${id}`}
      data-testid={`info-section-toggle-${id}`}
      onclick={() => inspectorSections.toggle(id)}
    >
      <span class="chevron" aria-hidden="true"></span>
      <span class="title">{title}</span>
      {#if summary && !open}<span class={['summary', tone]} data-testid={`info-section-summary-${id}`}>{summary}</span>{/if}
    </button>
  </h3>
  <div class="body" id={`info-section-body-${id}`} hidden={!open}>
    {@render children()}
  </div>
</section>

<style>
  .fold {
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--hud-divider);
  }

  h3 {
    margin: 0;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.02em;
  }

  .toggle {
    display: flex;
    align-items: baseline;
    gap: 6px;
    width: 100%;
    margin: 0 -4px;
    padding: 2px 4px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--hud-muted);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .toggle:hover {
    background: var(--hud-hover);
  }

  /* A small triangle: right when folded, down when open. */
  .chevron {
    flex: none;
    width: 0;
    height: 0;
    border-top: 4px solid transparent;
    border-bottom: 4px solid transparent;
    border-left: 5px solid currentColor;
    transform: translateY(-1px);
    transition: transform 0.12s;
  }

  [aria-expanded='true'] .chevron {
    transform: translateY(-1px) rotate(90deg);
  }

  .title {
    flex: none;
  }

  .summary {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
    font-weight: 500;
    letter-spacing: 0;
  }

  .good {
    color: var(--hud-good);
  }

  .warn {
    color: var(--hud-warn);
  }

  .bad {
    color: var(--hud-bad);
  }

  .muted {
    color: var(--hud-muted);
  }

  .body {
    margin-top: 4px;
  }
</style>
