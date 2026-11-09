<script lang="ts">
  interface Props {
    label: string;
    values: readonly number[];
    format: (value: number) => string;
    testid: string;
    color?: string;
  }

  let { label, values, format, testid, color = 'var(--hud-active)' }: Props = $props();

  const W = 200;
  const H = 44;
  const PAD = 3;

  const view = $derived.by(() => {
    if (values.length === 0) return null;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const step = values.length > 1 ? (W - 2 * PAD) / (values.length - 1) : 0;
    const points = values.map((v, i) => {
      const x = values.length > 1 ? PAD + i * step : W / 2;
      const y = H - PAD - ((v - min) / span) * (H - 2 * PAD);
      return [x, y] as const;
    });
    const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const first = points[0]!;
    const last = points.at(-1)!;
    const area = `${first[0].toFixed(1)},${H} ${line} ${last[0].toFixed(1)},${H}`;
    // Zero line when the values cross it (funds in debt).
    const zero = min < 0 && max > 0 ? H - PAD - ((0 - min) / span) * (H - 2 * PAD) : null;
    return { min, max, line, area, last, zero, current: values.at(-1)! };
  });
</script>

<figure class="spark" data-testid={testid}>
  <figcaption>
    <span>{label}</span>
    {#if view}<strong class="num">{format(view.current)}</strong>{/if}
  </figcaption>
  {#if view}
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${label}: ${format(view.min)} – ${format(view.max)}`}>
      {#if view.zero !== null}<line class="zero" x1="0" x2={W} y1={view.zero} y2={view.zero} />{/if}
      <polygon class="area" points={view.area} style:fill={color} />
      <polyline class="line" points={view.line} style:stroke={color} />
      <circle cx={view.last[0]} cy={view.last[1]} r="2.5" style:fill={color} />
    </svg>
    <div class="range num"><span>{format(view.min)}</span><span>{format(view.max)}</span></div>
  {/if}
</figure>

<style>
  .spark {
    margin: 0;
    min-width: 0;
  }

  figcaption {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
    color: var(--hud-muted);
    font-size: 12px;
  }

  figcaption strong {
    color: var(--hud-text);
    font-weight: 600;
  }

  svg {
    display: block;
    width: 100%;
    height: 44px;
    overflow: visible;
  }

  .area {
    opacity: 0.14;
  }

  .line {
    fill: none;
    stroke-width: 1.8;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }

  .zero {
    stroke: var(--hud-bad);
    stroke-dasharray: 3 3;
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }

  .range {
    display: flex;
    justify-content: space-between;
    margin-top: 2px;
    color: var(--hud-faint);
    font-size: 10px;
  }
</style>
