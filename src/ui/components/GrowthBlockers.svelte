<script lang="ts">
  import { isZoneKey, type ZoneKey } from '../../core/types.ts';
  import type { BuildingDetails, TileGrowth } from '../../game/ui-bridge.ts';
  import { en } from '../i18n/en.ts';
  import { inspectorSections } from '../inspector-sections.svelte.ts';
  import Icon from './Icon.svelte';

  interface Props {
    growth: TileGrowth;
    building: BuildingDetails | null;
    zone: ZoneKey | null;
  }

  let { growth, building, zone }: Props = $props();

  const t = en.growth;

  /** The building's zone wins over the tile's (a 2×2 keeps its kind). */
  const kind = $derived(building && isZoneKey(building.kind) ? building.kind : zone);
  /**
   * Fails the requirements of its stage: drops a stage (stage 1 and 2×2: abandoned) after the months its cause
   * allows (`troubleLimit`: 2 without a road, 6 without power or water, proto-3 P3-08).
   */
  const losing = $derived(growth.status.some((b) => b.decline && b.code !== 'zone_demand_negative'));
  const monthsLeft = $derived(Math.max(1, (growth.troubleLimit ?? 1) - (building?.troubleMonths ?? 0)));
  const abandon = $derived(building !== null && (building.stage === 1 || building.stage === 'big'));
  const missing = $derived(growth.checks.filter((c) => c.blocker !== null).length);
  /** Nothing holds the tile back: only chance stands before its next step. */
  const ok = $derived(growth.status.length === 0 && missing === 0);
  /**
   * Nothing to fix: the list of met conditions folds on a short window (UX review Medium 7) under one
   * line that says they are all met; anything unmet shows the whole list.
   */
  const folded = $derived(ok && !inspectorSections.isOpen('conditions'));
</script>

<section class="growth" aria-label={t.title} data-testid="growth-blockers">
  <h3>{t.title}</h3>
  {#if ok}
    <p class="ok" data-testid="growth-ok">{t.ok}</p>
    {#if growth.chance !== null && growth.next !== null}
      <p class="muted">{t.next(growth.next)} · {t.chance(growth.chance)}</p>
    {/if}
  {/if}
  {#if losing}
    <p class="decline" data-testid="growth-decline"><strong>{t.declining}:</strong> {t.decline(monthsLeft, abandon)}</p>
  {/if}
  {#if growth.status.length > 0}
    <ul class="status">
      {#each growth.status as blocker (blocker.code)}
        <li
          class={[blocker.decline ? 'bad' : blocker.code === 'max_level' ? 'done' : 'warn']}
          data-testid="growth-reason"
          data-code={blocker.code}
        >
          <span class="dot" aria-hidden="true"></span>
          <span>{t.reason(blocker, kind)}</span>
        </li>
      {/each}
    </ul>
  {/if}
  {#if growth.next !== null && growth.checks.length > 0}
    <div class="checklist" data-testid="growth-checklist" data-step={growth.next}>
      {#if ok}
        <button
          type="button"
          class="needs toggle"
          aria-expanded={!folded}
          aria-controls="growth-conditions"
          data-testid="growth-conditions-toggle"
          onclick={() => inspectorSections.toggle('conditions')}
        >
          <span class="chevron" aria-hidden="true"></span>
          <span>{t.allMet(growth.next, growth.checks.length)}</span>
        </button>
      {:else}
        <p class="needs">
          <span>{t.needs(growth.next)}</span>
          {#if missing > 0}<span class="missing" data-testid="growth-missing">{t.missing(missing)}</span>{/if}
        </p>
      {/if}
      <ul id="growth-conditions" hidden={folded}>
        {#each growth.checks as check (check.code)}
          <li
            class={['check', check.blocker ? 'unmet' : 'met']}
            data-testid={check.blocker ? 'growth-reason' : 'growth-met'}
            data-code={check.blocker?.code}
            data-check={check.code}
          >
            <span class="mark" role="img" aria-label={check.blocker ? t.unmetLabel : t.metLabel}>
              <Icon name={check.blocker ? 'close' : 'check'} size={12} />
            </span>
            <span>
              {t.check(check, growth.next, kind)}
              {#if check.code === 'desirability' && check.blocker && growth.drags.length > 0}
                <span class="drags" data-testid="growth-drags">{t.drags(growth.drags)}</span>
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</section>

<style>
  .growth {
    margin-top: 9px;
    padding-top: 8px;
    border-top: 1px solid var(--hud-divider);
  }

  h3 {
    margin: 0 0 5px;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.02em;
    color: var(--hud-muted);
  }

  p {
    margin: 0;
  }

  .ok {
    color: var(--hud-good);
    font-weight: 600;
  }

  .muted {
    margin-top: 2px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .decline {
    margin-bottom: 5px;
    padding: 3px 7px;
    border-radius: 6px;
    background: rgb(255 125 112 / 0.12);
    color: var(--hud-bad);
    font-size: 12px;
  }

  ul {
    display: grid;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    grid-template-columns: 12px 1fr;
    gap: 6px;
    align-items: baseline;
  }

  .dot {
    justify-self: center;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--tone);
    transform: translateY(-1px);
  }

  .warn {
    --tone: var(--hud-warn);
  }

  .bad {
    --tone: var(--hud-bad);
  }

  .done {
    --tone: var(--hud-good);
  }

  .checklist {
    margin-top: 7px;
  }

  .status + .checklist {
    margin-top: 9px;
  }

  .ok ~ .checklist {
    margin-top: 6px;
  }

  .needs {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
    color: var(--hud-text);
    font-size: 12px;
    font-weight: 600;
  }

  ul[hidden] {
    display: none;
  }

  /* The folding line of a checklist with nothing unmet. */
  .toggle {
    justify-content: flex-start;
    align-items: baseline;
    gap: 6px;
    width: 100%;
    margin: 0 -4px 4px;
    padding: 2px 4px;
    border: 0;
    border-radius: 6px;
    background: none;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  .toggle:hover {
    background: var(--hud-hover);
  }

  .chevron {
    flex: none;
    width: 0;
    height: 0;
    border-top: 4px solid transparent;
    border-bottom: 4px solid transparent;
    border-left: 5px solid var(--hud-muted);
    transform: translateY(-1px);
    transition: transform 0.12s;
  }

  .toggle[aria-expanded='true'] .chevron {
    transform: translateY(-1px) rotate(90deg);
  }

  .missing {
    color: var(--hud-warn);
    font-weight: 600;
    white-space: nowrap;
  }

  .check {
    font-size: 12.5px;
  }

  .mark {
    align-self: start;
    margin-top: 2px;
    color: var(--tone);
  }

  .met {
    --tone: var(--hud-good);
    color: var(--hud-muted);
  }

  .unmet {
    --tone: var(--hud-warn);
  }

  .drags {
    display: block;
    color: var(--hud-muted);
    font-size: 12px;
  }
</style>
