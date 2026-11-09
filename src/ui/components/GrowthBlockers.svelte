<script lang="ts">
  import { BALANCE } from '../../core/config/balance.ts';
  import { isZoneKey, type ZoneKey } from '../../core/types.ts';
  import type { BuildingDetails, TileGrowth } from '../../game/ui-bridge.ts';
  import { en } from '../i18n/en.ts';

  interface Props {
    growth: TileGrowth;
    building: BuildingDetails | null;
    zone: ZoneKey | null;
  }

  let { growth, building, zone }: Props = $props();

  const t = en.growth;
  const LIMIT = BALANCE.growth.troubleMonthsLimit;

  /** The building's zone wins over the tile's (a 2×2 keeps its kind). */
  const kind = $derived(building && isZoneKey(building.kind) ? building.kind : zone);
  /** Fails the requirements of its stage: drops a stage (stage 1 and 2×2: abandoned) after LIMIT months. */
  const losing = $derived(growth.blockers.some((b) => b.decline && b.code !== 'zone_demand_negative'));
  const monthsLeft = $derived(Math.max(1, LIMIT - (building?.troubleMonths ?? 0)));
  const abandon = $derived(building !== null && (building.stage === 1 || building.stage === 'big'));
  const next = $derived(
    !building ? 'lot' : building.stage === 1 ? 2 : building.stage === 2 ? 3 : 'merge',
  );
</script>

<section class="growth" aria-label={t.title} data-testid="growth-blockers">
  <h3>{t.title}</h3>
  {#if growth.blockers.length === 0}
    <p class="ok" data-testid="growth-ok">{t.ok}</p>
    {#if growth.chance !== null}
      <p class="muted">{t.next(next)} · {t.chance(growth.chance)}</p>
    {/if}
  {:else}
    {#if losing}
      <p class="decline" data-testid="growth-decline"><strong>{t.declining}:</strong> {t.decline(monthsLeft, abandon)}</p>
    {/if}
    <ul>
      {#each growth.blockers as blocker (blocker.code)}
        <li
          class={[blocker.decline ? 'bad' : blocker.code === 'max_level' ? 'done' : 'warn']}
          data-testid="growth-reason"
          data-code={blocker.code}
        >
          <span class="dot" aria-hidden="true"></span>
          <span>
            {t.reason(blocker, kind)}
            {#if blocker.code === 'low_desirability' && growth.drags.length > 0}
              <span class="drags" data-testid="growth-drags">{t.drags(growth.drags)}</span>
            {/if}
          </span>
        </li>
      {/each}
    </ul>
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
    grid-template-columns: 8px 1fr;
    gap: 7px;
    align-items: baseline;
  }

  .dot {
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

  .drags {
    display: block;
    color: var(--hud-muted);
    font-size: 12px;
  }
</style>
