<script lang="ts">
  import { en } from '../i18n/en.ts';

  /** The actions of a Services panel card: build one, show its map, open its funding. */
  interface Props {
    /** Test id prefix (`service-police`, `services-waste`, …). */
    id: string;
    /** What the build button builds, in full (its tooltip and accessible name). */
    buildHint: string;
    onbuild: () => void;
    onmap: () => void;
    onfunding: () => void;
  }

  let { id, buildHint, onbuild, onmap, onfunding }: Props = $props();

  const t = en.services;
</script>

<div class="actions">
  <button type="button" class="hud-button outlined" aria-label={buildHint} data-tip={buildHint} data-testid={`${id}-build`} onclick={onbuild}>{t.build}</button>
  <button type="button" class="hud-button outlined" data-tip={t.showMapHint} data-testid={`${id}-map`} onclick={onmap}>{t.showMap}</button>
  <button type="button" class="hud-button outlined" data-tip={t.fundingHint} data-testid={`${id}-funding`} onclick={onfunding}>{t.fundingButton}</button>
</div>

<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 10px;
  }

  .hud-button {
    height: 24px;
    padding: 0 9px;
    font-size: 12px;
  }
</style>
