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

  const mouse = [r.left, r.pan, r.right, r.wheel, r.demand];
  const camera = [r.keys, r.space, r.speed, r.escape, r.grid, r.maps, r.perf, r.help];
  /** Tools with a key of their own, then the families (one key, the next kind on every press). */
  const tools: (readonly [string, string])[] = [
    ...TOOL_DEFS.filter((d) => d.codes.length > 0).map((d) => [d.hotkey, en.tools.names[d.tool.id]] as const),
    ...TOOL_FAMILIES.map((f) => [f.hotkey, `${en.tools.families[f.id]}: ${t.family(en.tools.familyHints[f.id].toLowerCase())}`] as const),
    r.density,
    r.shift,
    r.replace,
    en.undo.controls(en.undo.shortcut(isMacPlatform(typeof navigator === 'undefined' ? undefined : navigator))),
  ];
</script>

{#snippet table(title: string, rows: readonly (readonly [string, string])[])}
  <section>
    <h3>{title}</h3>
    <dl>
      {#each rows as [key, what] (key + what)}
        <dt><kbd>{key}</kbd></dt>
        <dd>{what}</dd>
      {/each}
    </dl>
  </section>
{/snippet}

<Modal title={t.title} {onclose} testid="controls-dialog" width={720}>
  <p class="first-steps">
    <span><strong>{steps.reopenTitle}</strong> {steps.reopenHint}</span>
    <button type="button" class="hud-button outlined" data-testid="controls-first-steps" onclick={onFirstSteps}>{steps.reopen}</button>
  </p>
  <div class="columns">
    <div>
      {@render table(t.mouse, mouse)}
      {@render table(t.camera, camera)}
    </div>
    {@render table(t.tools, tools)}
  </div>
</Modal>

<style>
  .columns {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 4px 24px;
  }

  section + section {
    margin-top: 14px;
  }

  .first-steps {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin: 0 0 14px;
    padding-bottom: 12px;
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
    margin: 0 0 8px;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--hud-muted);
  }

  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 5px 12px;
    margin: 0;
    align-items: baseline;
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
    font: 600 11px/19px var(--hud-font);
    text-align: center;
    white-space: nowrap;
  }
</style>
