<script lang="ts">
  import type { LandfillDiagnostics } from '../../core/sim/diagnostics.ts';
  import { en } from '../i18n/en.ts';

  /** One landfill tile: contents, intake, decomposition and when the zone can be removed (P2-11). */
  let { landfill }: { landfill: LandfillDiagnostics } = $props();

  const t = en.inspect;
</script>

<section aria-label={t.landfill} data-testid="info-landfill">
  <h3>{t.landfill}</h3>
  <div class="meter" aria-hidden="true"><span style:width={`${Math.min(1, landfill.fill) * 100}%`}></span></div>
  <dl>
    <dt>{t.holds}</dt>
    <dd class="num" data-testid="info-landfill-stored">{t.landfillHolds(landfill)}</dd>
    <dt>{t.intake}</dt>
    <dd class={['num', { bad: landfill.intakeStop !== null }]} data-testid="info-landfill-intake">{t.intakeValue(landfill)}</dd>
    <dt>{t.decay}</dt>
    <dd class="num" data-testid="info-landfill-decay">{t.decayValue(landfill)}</dd>
  </dl>
  <p class={['dezone', landfill.canDezone ? 'good' : 'warn']} data-testid="info-landfill-dezone">
    <strong>{t.dezone}:</strong> {t.dezoneValue(landfill)}
  </p>
</section>

<style>
  section {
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

  .meter {
    height: 6px;
    margin-bottom: 6px;
    border-radius: 3px;
    background: rgb(255 255 255 / 0.08);
    overflow: hidden;
  }

  .meter span {
    display: block;
    height: 100%;
    background: #a8803f;
  }

  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 3px 12px;
    margin: 0;
  }

  dt {
    color: var(--hud-muted);
  }

  dd {
    margin: 0;
    text-align: right;
  }

  .bad {
    color: var(--hud-bad);
  }

  .dezone {
    margin: 6px 0 0;
    font-size: 12px;
  }

  .good {
    color: var(--hud-good);
  }

  .warn {
    color: var(--hud-warn);
  }

  strong {
    font-weight: 600;
  }
</style>
