<script lang="ts">
  import type { ServiceKind } from '../../core/types.ts';
  import type { BuildingService, ShortageView, ZoneDiagnostics } from '../../core/sim/diagnostics.ts';
  import { en } from '../i18n/en.ts';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  import InfoSection from './InfoSection.svelte';
  import TermBreakdown from './TermBreakdown.svelte';

  /**
   * Services, indicators and street waste of a home or workplace (P2-11). `shortage`: while the penalty
   * factor is 0 a missing service costs nothing, so its gap is shown muted, not as an alarm.
   */
  let { info, shortage }: { info: ZoneDiagnostics; shortage: ShortageView } = $props();

  const t = en.inspect;
  const ICONS: Record<ServiceKind, IconName> = { police: 'police', fire: 'fire', education: 'school', health: 'hospital' };
  const backlog = $derived(info.backlog);
  const over = $derived(backlog.units > backlog.free);
  const free = $derived(shortage.factor === 0);
  /** A gap the building has now (it needs the service and does not get all of it). */
  const isGap = (s: BuildingService): boolean => s.gap !== 'none' && s.gap !== 'not_needed';
  const gaps = $derived(info.services.some(isGap));
  /** Services the building needs and does not fully get: the folded section's line (UX review Medium 7). */
  const short = $derived(info.services.filter(isGap).length);
  const needed = $derived(info.services.filter((s) => s.gap !== 'not_needed').length);

  function tone(s: BuildingService): string {
    if (t.serviceGood(s)) return 'good';
    // Below the penalty ramp a missing service costs nothing — but fires break out at any size (P3-06).
    if (s.gap === 'not_needed' || (free && s.service !== 'fire')) return 'muted';
    return s.gap === 'over_capacity' ? 'warn' : 'bad';
  }
</script>

{#if info.services.length > 0}
  <InfoSection id="services" title={t.sections.services} summary={t.servicesSummary(short, needed)} tone={short === 0 ? 'good' : free ? 'muted' : 'bad'}>
    <ul data-testid="info-services">
      {#each info.services as s (s.service)}
        <li
          class={[tone(s)]}
          data-testid="info-service"
          data-service={s.service}
          data-gap={s.gap}
        >
          <Icon name={ICONS[s.service]} size={16} />
          <span><strong>{t.serviceNames[s.service]}</strong> {t.serviceLine(s)}</span>
        </li>
      {/each}
    </ul>
    {#if free && gaps}<p class="small" data-testid="info-services-later">{t.servicesLater(shortage)}</p>{/if}
  </InfoSection>
{/if}

{#if info.crime !== null || info.education !== null}
  <InfoSection id="indicators" title={t.sections.indicators} summary={t.indicatorsSummary(info.crime, info.fireRisk)}>
    <dl data-tip={t.towardsHint} data-testid="info-indicators">
      {#if info.crime !== null}
        <dt>{t.crime}</dt>
        <dd class="num" data-testid="info-crime">{info.crime}</dd>
      {/if}
      {#if info.fireRisk !== null}
        <dt>{t.fireRisk}</dt>
        <dd class="num" data-testid="info-fire-risk">{info.fireRisk}</dd>
      {/if}
      {#if info.fireRisk !== null && info.flammability !== null}
        <dt>{t.flammability}</dt>
        <dd class="num" data-testid="info-flammability">{t.flammabilityValue(info.flammability)}</dd>
      {/if}
      {#if info.education}
        <dt>{t.education}</dt>
        <dd class="num" data-testid="info-education">{t.towards(info.education.value, info.education.target)}</dd>
      {/if}
      {#if info.health}
        <dt>{t.health}</dt>
        <dd class="num" data-testid="info-health">{t.towards(info.health.value, info.health.target)}</dd>
      {/if}
    </dl>
    {#if info.crimeParts}
      {@const c = info.crimeParts}
      <TermBreakdown id="crime-breakdown" toggle={t.crimeToggle} rows={t.crimeRows(c)} total={{ label: t.crimeTotal, value: `${c.crime}` }} note={t.crimeNote(c)} />
    {/if}
    {#if info.fireParts && info.fireRisk !== null}
      {@const f = info.fireParts}
      <TermBreakdown id="fire-breakdown" toggle={t.fireToggle} rows={t.fireRows(f)} total={{ label: t.fireTotal, value: `${f.total}` }} note={t.fireNote(f)} />
    {/if}
    {#if info.hotspot && info.fireRisk !== null}
      <p class="small warn" data-testid="info-hotspot">{t.hotspot(info.hotspot)}</p>
      <p class={['small', (info.fireParts?.strength ?? 0) > 0 ? 'good' : 'bad']} data-testid="info-hotspot-cover">{t.hotspotCover(info.fireParts?.strength ?? 0)}</p>
    {/if}
  </InfoSection>
{/if}

{#if backlog.units > 0}
  <section aria-label={t.backlog} data-testid="info-backlog">
    <h3>{t.backlog}</h3>
    <p class={['num', { bad: over }]}>{t.backlogValue(backlog)}</p>
    {#if over}<p class="small">{t.backlogEffect(backlog)}</p>{/if}
    {#if !backlog.reachable}<p class="small bad">{t.backlogUnreachable}</p>{/if}
  </section>
{/if}

<style>
  section {
    margin-top: 8px;
    padding-top: 7px;
    border-top: 1px solid var(--hud-divider);
  }

  h3 {
    margin: 0 0 4px;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.02em;
    color: var(--hud-muted);
  }

  ul {
    display: grid;
    gap: 3px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    grid-template-columns: 16px 1fr;
    gap: 6px;
    align-items: start;
    font-size: 12px;
    color: var(--tone);
  }

  li strong {
    color: var(--hud-text);
    font-weight: 600;
  }

  .good {
    --tone: var(--hud-good);
  }

  .warn {
    --tone: var(--hud-warn);
  }

  .bad {
    --tone: var(--hud-bad);
    color: var(--hud-bad);
  }

  .muted {
    --tone: var(--hud-muted);
    color: var(--hud-muted);
  }

  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 12px;
    margin: 0;
  }

  dt {
    color: var(--hud-muted);
  }

  dd {
    margin: 0;
    text-align: right;
  }

  p {
    margin: 0;
  }

  .small {
    margin-top: 2px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .small.good {
    color: var(--hud-good);
  }

  .small.bad {
    color: var(--hud-bad);
  }

  .small.warn {
    margin-top: 4px;
    color: var(--hud-warn);
  }
</style>
