<script lang="ts">
  /**
   * A range slider with a mark on its track (P3-13): 100 % on a funding slider, the neutral rate on a tax
   * slider. The mark sits where the thumb's centre stands at that value.
   */
  interface Props {
    id: string;
    min: number;
    max: number;
    step: number;
    value: number;
    /** The value the mark stands at; `null` for none. */
    mark: number | null;
    label: string;
    valuetext: string;
    testid: string;
    /** The thumb and fill colour. */
    accent?: string;
    oninput: (event: Event & { currentTarget: HTMLInputElement }) => void;
    onchange: (event: Event & { currentTarget: HTMLInputElement }) => void;
  }

  let { id, min, max, step, value, mark, label, valuetext, testid, accent = 'var(--hud-active)', oninput, onchange }: Props = $props();

  const at = $derived(mark === null || max <= min ? null : Math.min(1, Math.max(0, (mark - min) / (max - min))));
</script>

<span class="range" style:--accent={accent}>
  <input {id} type="range" {min} {max} {step} {value} aria-label={label} aria-valuetext={valuetext} data-testid={testid} {oninput} {onchange} />
  {#if at !== null}<span class="mark" style:--at={at} data-testid={`${testid}-mark`} aria-hidden="true"></span>{/if}
</span>

<style>
  .range {
    /* The thumb's width in Chromium and Firefox: the mark keeps to the thumb's travel. */
    --thumb: 16px;
    position: relative;
    display: block;
    min-width: 0;
  }

  input {
    display: block;
    width: 100%;
    margin: 0;
    accent-color: var(--accent);
    cursor: pointer;
  }

  .mark {
    position: absolute;
    left: calc(var(--thumb) / 2 + (100% - var(--thumb)) * var(--at));
    /* Just under the track, below the thumb: visible also while the thumb stands on it. */
    bottom: -5px;
    width: 2px;
    height: 5px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--hud-text);
    opacity: 0.7;
    pointer-events: none;
  }
</style>
