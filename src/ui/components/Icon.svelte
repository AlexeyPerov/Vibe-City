<script lang="ts">
  import { ICONS, type IconDef, type IconName } from './icons.ts';

  let { name, size = 18 }: { name: IconName; size?: number } = $props();

  const icon: IconDef = $derived(ICONS[name]);
</script>

<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  {#if icon.src}
    <image class="asset" href={icon.src} width="24" height="24" />
  {:else}
    {#each icon.stroke ?? [] as d (d)}<path {d} />{/each}
    {#each icon.fill ?? [] as d (d)}<path {d} fill="currentColor" stroke="none" />{/each}
  {/if}
</svg>

<style>
  .icon {
    display: block;
    flex: none;
  }

  :global(button:disabled) .asset {
    opacity: 0.38;
    filter: grayscale(1);
  }
</style>
