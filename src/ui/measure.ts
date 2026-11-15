import type { Attachment } from 'svelte/attachments';

/**
 * Reports an element's height (`offsetHeight`) at once and whenever it changes, like `bind:offsetHeight`,
 * but only while it is attached: `{@attach stacked && measureHeight(...)}` measures a panel only in the
 * layout that needs its height (UX review Medium 7). A height that feeds the size of another measured
 * element would make a ResizeObserver loop; measuring only where nothing measured depends on it avoids it.
 */
export function measureHeight(set: (height: number) => void): Attachment<HTMLElement> {
  return (node) => {
    const observer = new ResizeObserver(() => set(node.offsetHeight));
    observer.observe(node);
    set(node.offsetHeight);
    return () => observer.disconnect();
  };
}
