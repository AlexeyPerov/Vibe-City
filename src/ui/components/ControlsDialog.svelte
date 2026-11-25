<script lang="ts">
  import { onMount } from 'svelte';
  import { TOOL_DEFS, TOOL_FAMILIES } from '../../game/tools/index.ts';
  import { en } from '../i18n/en.ts';
  import { getHud } from '../session-context.ts';
  import { isMacPlatform } from '../undo.ts';
  import Modal from './Modal.svelte';

  // Mouse, camera, time and every build tool with its key. The tools come from the registry, so the
  // window lists what the keys really do.

  interface Props {
    onclose: () => void;
    /** Brings the first steps checklist back (P2-D49). */
    onFirstSteps: () => void;
  }

  let { onclose, onFirstSteps }: Props = $props();

  const { bridge } = getHud();
  const t = en.controls;
  const r = t.rows;
  const steps = en.firstSteps;

  // Reading the controls is not playing: the clock waits, like in the other system dialogs (P2-D44).
  onMount(() => bridge.holdClock());

  const mac = isMacPlatform(typeof navigator === 'undefined' ? undefined : navigator);
  const mouse = [r.left, r.pan, r.right, r.wheel, r.demand];
  const camera = [r.keys, r.space, r.speed, r.escape, r.grid, r.maps, r.perf, r.help, en.saves.quick.controls(en.saves.quick.shortcut(mac))];
  /**
   * Tools with a key of their own, then the eight families (P3-13): short names, two to a row (the window fits
   * 1024×640, UX review Medium 7); a family's kinds are in its palette and in the key's tip.
   */
  const keys: (readonly [string, string])[] = [
    ...TOOL_DEFS.filter((d) => d.codes.length > 0).map((d) => [d.hotkey, en.tools.names[d.tool.id]] as const),
    ...TOOL_FAMILIES.map((f) => [f.hotkey, en.tools.families[f.id]] as const),
  ];
  /** What a family key does, and the modifiers. */
  const tools: (readonly [string, string])[] = [
    t.familyKeys,
    r.density,
    r.shift,
    r.replace,
    en.undo.controls(en.undo.shortcut(mac)),
  ];
</script>

{#snippet rows(list: readonly (readonly [string, string])[], pairs = false)}
  <dl class={{ pairs }}>
    {#each list as [key, what] (key + what)}
      <dt><kbd>{key}</kbd></dt>
      <dd>{what}</dd>
    {/each}
  </dl>
{/snippet}

{#snippet table(title: string, list: readonly (readonly [string, string])[])}
  <section>
    <h3>{title}</h3>
    {@render rows(list)}
  </section>
{/snippet}

<!-- Wide and tight enough to fit a 1024×640 window without scrolling (UX review Medium 7). -->
<Modal title={t.title} {onclose} testid="controls-dialog" width={940}>
  <p class="first-steps">
    <span><strong>{steps.reopenTitle}</strong> {steps.reopenHint}</span>
    <button type="button" class="hud-button outlined" data-testid="controls-first-steps" onclick={onFirstSteps}>{steps.reopen}</button>
  </p>
  <div class="columns">
    <div>
      {@render table(t.mouse, mouse)}
      {@render table(t.camera, camera)}
    </div>
    <section>
      <h3>{t.tools}</h3>
      {@render rows(keys, true)}
      {@render rows(tools)}
    </section>
  </div>
</Modal>

<style>
  .columns {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 4px 28px;
    line-height: 1.3;
  }

  section + section {
    margin-top: 12px;
  }

  .first-steps {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin: 0 0 10px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--hud-divider);
    color: var(--hud-muted);
  }

  .first-steps strong {
    color: var(--hud-text);
    font-weight: 600;
  }

  .first-steps .hud-button {
    flex: none;
    height: 28px;
    padding: 0 12px;
  }

  h3 {
    margin: 0 0 6px;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }

  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 3px 12px;
    margin: 0;
    align-items: baseline;
  }

  dl.pairs {
    grid-template-columns: max-content 1fr max-content 1fr;
    margin-bottom: 8px;
  }

  dt {
    text-align: right;
  }

  dd {
    margin: 0;
    color: var(--hud-text);
  }

  kbd {
    display: inline-block;
    min-width: 20px;
    padding: 0 6px;
    border-radius: 4px;
    border: 1px solid rgb(255 255 255 / 0.25);
    background: rgb(255 255 255 / 0.05);
    font: 600 11px/17px var(--hud-font);
    text-align: center;
    white-space: nowrap;
  }
</style>
