<script lang="ts">
  import { onMount } from 'svelte';
  import { BALANCE } from '../../core/config/balance.ts';
  import { MAP_PRESETS, type MapPreset, type MapSize } from '../../core/types.ts';
  import { KeepError, type KeepPlan } from '../../game/saves.ts';
  import { randomSeed } from '../../game/ui-bridge.ts';
  import { isSaveError } from '../../persistence/errors.ts';
  import { en } from '../i18n/en.ts';
  import { drawTerrainPreview } from '../terrain-preview.ts';
  import { getHud } from '../session-context.ts';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';

  let { onclose }: { onclose: () => void } = $props();

  const { bridge } = getHud();
  const t = en.newCity;

  // The old city does not run on behind the dialog; its speed comes back when it closes (P2-D44).
  onMount(() => bridge.holdClock());

  // What happens to the current city (P2-D57): kept as a previous city when it has unsaved progress.
  const saves = bridge.saves;
  let plan = $state<KeepPlan | null>(saves?.keepPlan() ?? null);
  onMount(() => {
    // The save list names the slot it goes to and the previous city that makes room; without it the
    // note still says the city is kept.
    saves?.list().then(
      (list) => (plan = saves.keepPlan(list)),
      () => undefined,
    );
  });
  let busy = $state(false);
  /** Keeping the current city failed: why; the next press creates the city without keeping it. */
  let keepFailed = $state<string | null>(null);

  const SIZES = BALANCE.map.sizes;
  const MAX_SEED = 0xffff_ffff;

  let name = $state(BALANCE.city.defaultName);
  let seedText = $state(String(randomSeed()));
  let size: MapSize = $state(BALANCE.map.defaultSize);
  /** Local fires (GAME_DESIGN proto-2 §3.4): on by default; the city keeps the choice in its options. */
  let localFires = $state(true);
  /** Terrain (proto-5 §1, answer В3 «а»): flat by default, as the maps before terrain. */
  let preset: MapPreset = $state('flat');

  const trimmed = $derived(name.trim());
  const nameOk = $derived(trimmed.length > 0 && trimmed.length <= BALANCE.city.nameMaxLength);
  const seed = $derived(/^\d{1,10}$/.test(seedText.trim()) ? Number(seedText.trim()) : Number.NaN);
  const seedOk = $derived(Number.isInteger(seed) && seed >= 0 && seed <= MAX_SEED);

  /** The preview is the real generator's map: the attachment redraws it when the seed, size or terrain changes. */
  function drawPreview(canvas: HTMLCanvasElement): void {
    if (seedOk) drawTerrainPreview(canvas, seed, size, preset);
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (!nameOk || !seedOk || busy) return;
    busy = true;
    try {
      await bridge.newCity({ name: trimmed, seed, size, localFires, preset }, { keep: keepFailed === null });
      onclose();
    } catch (error) {
      if (!(error instanceof KeepError)) throw error;
      const reason = isSaveError(error.cause) ? en.saves.errors[error.cause.code] : String(error.cause);
      keepFailed = t.keepFailed(error.city, reason);
    } finally {
      busy = false;
    }
  }
</script>

<Modal title={t.title} {onclose} testid="new-city-dialog" width={440}>
  <form onsubmit={create} novalidate>
    <label class="field">
      <span>{t.name}</span>
      <input
        type="text"
        bind:value={name}
        maxlength={BALANCE.city.nameMaxLength}
        autocomplete="off"
        spellcheck="false"
        aria-invalid={!nameOk}
        data-testid="new-city-name"
      />
      {#if !nameOk}<small class="error">{t.invalidName}</small>{/if}
    </label>

    <div class="field">
      <label for="new-city-seed">{t.seed}</label>
      <div class="seed-row">
        <input
          id="new-city-seed"
          type="text"
          inputmode="numeric"
          bind:value={seedText}
          autocomplete="off"
          aria-invalid={!seedOk}
          aria-describedby="new-city-seed-hint"
          data-testid="new-city-seed"
        />
        <button
          type="button"
          class="hud-button dice"
          aria-label={t.reroll}
          title={t.reroll}
          data-testid="new-city-reroll"
          onclick={() => (seedText = String(randomSeed()))}
        >
          <Icon name="dice" size={18} />
        </button>
      </div>
      <small id="new-city-seed-hint" class={seedOk ? 'hint' : 'error'}>{seedOk ? t.seedHint : t.invalidSeed}</small>
    </div>

    <fieldset class="field">
      <legend>{t.size}</legend>
      <div class="sizes">
        {#each SIZES as s (s)}
          <label class={['size', { checked: size === s }]}>
            <input type="radio" name="map-size" value={s} bind:group={size} data-testid={`new-city-size-${s}`} />
            <strong>{t.sizeLabel(s)}</strong>
            <small>{t.sizeHints[s]}</small>
          </label>
        {/each}
      </div>
    </fieldset>

    <fieldset class="field">
      <legend>{t.terrain}</legend>
      <div class="terrain">
        <div class="presets">
          {#each MAP_PRESETS as p (p)}
            <label class={['preset', { checked: preset === p }]}>
              <input type="radio" name="map-preset" value={p} bind:group={preset} data-testid={`new-city-preset-${p}`} />
              <strong>{t.presets[p].name}</strong>
              <small>{t.presets[p].hint}</small>
            </label>
          {/each}
        </div>
        <figure class="preview">
          <canvas {@attach drawPreview} aria-label={t.previewLabel} data-testid="new-city-preview"></canvas>
          <figcaption>{seedOk ? t.previewCaption : t.invalidSeed}</figcaption>
        </figure>
      </div>
    </fieldset>

    <label class="option">
      <input type="checkbox" bind:checked={localFires} aria-describedby="new-city-fires-hint" data-testid="new-city-fires" />
      <span class="option-text">
        <strong>{t.fires}</strong>
        <small id="new-city-fires-hint">{t.firesHint}</small>
      </span>
    </label>

    <p class="start" data-testid="new-city-start">{t.start}</p>

    {#if keepFailed}
      <p class="warning error" role="alert" data-testid="new-city-note">{keepFailed}</p>
    {:else}
      <p class="warning" data-testid="new-city-note">{t.note(plan)}</p>
    {/if}

    <div class="actions">
      <button type="button" class="secondary" onclick={onclose}>{t.cancel}</button>
      <button type="submit" class={['primary', { warn: keepFailed !== null }]} disabled={!nameOk || !seedOk || busy} data-testid="new-city-create">
        {keepFailed ? t.createAnyway : t.create}
      </button>
    </div>
  </form>
</Modal>

<style>
  .start {
    margin: 0;
    color: var(--hud-muted);
    font-size: 12px;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin: 0;
    padding: 0;
    border: 0;
  }

  .field > span,
  .field > label,
  legend {
    padding: 0;
    color: var(--hud-muted);
    font-size: 12px;
  }

  legend {
    margin-bottom: 5px;
  }

  input[type='text'] {
    width: 100%;
    box-sizing: border-box;
    height: 34px;
    padding: 0 10px;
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

  .seed-row {
    display: flex;
    gap: 6px;
  }

  .dice {
    width: 34px;
    height: 34px;
    border: 1px solid rgb(255 255 255 / 0.16);
  }

  .hint {
    color: var(--hud-faint);
  }

  .error {
    color: var(--hud-bad);
  }

  .sizes {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }

  .size {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    padding: 7px 4px;
    border: 1px solid rgb(255 255 255 / 0.14);
    border-radius: var(--hud-radius-sm);
    cursor: pointer;
  }

  .size:has(:focus-visible) {
    outline: 2px solid var(--hud-active);
  }

  .size.checked {
    border-color: var(--hud-active);
    background: rgb(90 169 255 / 0.16);
  }

  .size input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  .size small {
    color: var(--hud-muted);
  }

  .terrain {
    display: grid;
    grid-template-columns: 1fr 150px;
    gap: 10px;
    align-items: start;
  }

  .presets {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .preset {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 5px 8px;
    border: 1px solid rgb(255 255 255 / 0.14);
    border-radius: var(--hud-radius-sm);
    cursor: pointer;
  }

  .preset:has(:focus-visible) {
    outline: 2px solid var(--hud-active);
  }

  .preset.checked {
    border-color: var(--hud-active);
    background: rgb(90 169 255 / 0.16);
  }

  .preset input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  .preset strong {
    flex: none;
    width: 44px;
    font-size: 13px;
  }

  .preset small {
    color: var(--hud-muted);
    font-size: 11px;
  }

  .preview {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
  }

  .preview canvas {
    width: 150px;
    height: 150px;
    border-radius: var(--hud-radius-sm);
    image-rendering: pixelated;
    background: rgb(0 0 0 / 0.25);
  }

  .preview figcaption {
    color: var(--hud-faint);
    font-size: 11px;
  }

  .option {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    cursor: pointer;
  }

  .option input {
    flex: none;
    width: 16px;
    height: 16px;
    margin: 2px 0 0;
    accent-color: var(--hud-active);
  }

  .option-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .option-text strong {
    font-size: 13px;
    font-weight: 600;
  }

  .option-text small {
    color: var(--hud-muted);
    font-size: 12px;
  }

  .warning {
    margin: 0;
    color: var(--hud-muted);
    font-size: 12px;
  }

  .warning.error {
    color: var(--hud-bad);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  .actions button {
    height: 34px;
    padding: 0 16px;
    border: 0;
    border-radius: var(--hud-radius-sm);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .secondary {
    background: rgb(255 255 255 / 0.1);
    color: var(--hud-text);
  }

  .primary {
    background: var(--hud-active);
    color: #0d1620;
  }

  .primary.warn {
    background: var(--hud-warn);
  }

  .primary:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
