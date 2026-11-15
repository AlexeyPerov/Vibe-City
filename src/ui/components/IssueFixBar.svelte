<script lang="ts">
  import { onMount } from 'svelte';
  import type { CityProblem } from '../../core/contracts.ts';
  import { causeIn, fixProgress, type IssueFix } from '../issue-fix.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  interface Props {
    /** The cause the player picked a build fix for. */
    fix: IssueFix;
    /** "Back to City issues": the list where the player left it. */
    onback: () => void;
    /** The ×: the bar goes, the tool stays. */
    ondismiss: () => void;
  }

  let { fix, onback, ondismiss }: Props = $props();

  const { bridge, snapshot } = getHud();
  const t = en.issues;
  // The bar follows its cause through the core's rankings: every snapshot ranks the problems again (P2-11).
  onMount(() => bridge.watch('issues'));

  /** The cause in the current ranking: `null` once it is gone, `undefined` before the first ranking. */
  const now = $derived(causeIn(snapshot.current.issues, fix.key));
  const progress = $derived(fixProgress(fix.before, now));
  /** What the bar names: the cause as it stands now, or as it was. */
  const shown = $derived(now ?? fix.before);
  const resolved = $derived(progress.kind === 'resolved');

  const SEVERITY_ICON: Record<CityProblem['severity'], IconName> = { critical: 'critical', warning: 'warning', info: 'info' };

  /** The camera to the worst place the cause has left; the tool stays in hand. */
  function show() {
    const tile = now?.exampleTile;
    if (tile === null || tile === undefined) return;
    const size = snapshot.current.mapSize;
    bridge.focusTile({ x: tile % size, y: Math.floor(tile / size) });
  }
</script>

<section
  class={['fix', 'hud-panel', resolved ? 'good' : shown.severity]}
  aria-label={t.fixingLabel(shown)}
  data-testid="issue-fix"
  data-code={shown.code}
  data-service={shown.service}
  data-reason={shown.reason}
  data-state={progress.kind}
>
  <div class="row">
    <span class="severity" data-tip={resolved ? t.resolved : t.severities[shown.severity]}>
      <Icon name={resolved ? 'check' : SEVERITY_ICON[shown.severity]} size={18} />
    </span>
    <div class="text">
      <span class="label">{t.fixing}</span>
      <strong data-testid="issue-fix-title">{t.problemTitle(shown)}</strong>
      <span class="now num" role="status" data-testid="issue-fix-now">{resolved ? t.resolved : t.affected(shown)}</span>
      {#if progress.kind !== 'same'}
        <span class="was num" data-testid="issue-fix-was">{t.was(fix.before, progress.metric)}</span>
      {/if}
    </div>
    <button type="button" class="hud-button close" aria-label={t.stopFix} data-tip={t.stopFix} data-testid="issue-fix-close" onclick={ondismiss}>
      <Icon name="close" size={14} />
    </button>
  </div>
  <div class="actions">
    {#if now && now.exampleTile !== null}
      <button type="button" class="hud-button outlined" data-tip={t.fixShowHint} data-testid="issue-fix-show" onclick={show}>
        <Icon name="target" size={14} />{t.show}
      </button>
    {/if}
    <button type="button" class="hud-button outlined" data-tip={t.backHint} data-testid="issue-fix-back" onclick={onback}>
      <Icon name="warning" size={14} />{t.back}
    </button>
  </div>
</section>

<style>
  /* A toast's width and look at the top of the column: the map keeps the rest (UX review Low 1). */
  .fix {
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: 320px;
    margin-bottom: 6px;
    border-left: 3px solid var(--tone);
  }

  .row {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 8px 0 0 10px;
  }

  .severity {
    margin-top: 13px;
    color: var(--tone);
  }

  .text {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }

  .label {
    font-size: 10px;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }

  strong {
    font-size: 13px;
  }

  .now {
    font-size: 12px;
  }

  .good .now {
    color: var(--hud-good);
    font-weight: 600;
  }

  .was {
    color: var(--hud-muted);
    font-size: 12px;
  }

  .close {
    min-width: 26px;
    height: 26px;
    margin: -3px 5px 0 0;
    padding: 0;
    color: var(--hud-muted);
  }

  /* Under the text: the severity icon (18 px) and its gap (9 px) after the padding (10 px). */
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 6px 10px 9px 37px;
  }

  .actions .hud-button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    font-size: 12px;
  }

  .critical {
    --tone: var(--hud-bad);
  }

  .warning {
    --tone: var(--hud-warn);
  }

  .info {
    --tone: var(--hud-info);
  }

  .good {
    --tone: var(--hud-good);
  }
</style>
