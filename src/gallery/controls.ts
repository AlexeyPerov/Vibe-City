// Gallery control panel: form fields ⇄ GalleryOptions, synced to the URL.

import { formatOptions, parseOptions, type GalleryOptions, type StateFilter, type TierFilter, type ZoneFilter } from './layout.ts';

export interface ControlEvents {
  /** Layout changed; `refit` is false when only the seed offset moved. */
  onOptions(options: GalleryOptions, refit: boolean): void;
  onLabels(visible: boolean): void;
  onShadows(enabled: boolean): void;
  onResetView(): void;
}

function field<T extends HTMLElement>(form: HTMLFormElement, name: string): T {
  const el = form.elements.namedItem(name);
  if (!el) throw new Error(`gallery.html: missing control "${name}"`);
  return el as unknown as T;
}

export function bindControls(form: HTMLFormElement, events: ControlEvents): GalleryOptions {
  const options = parseOptions(window.location.search);
  const zone = field<HTMLSelectElement>(form, 'zone');
  const tier = field<HTMLSelectElement>(form, 'tier');
  const state = field<HTMLSelectElement>(form, 'state');
  const offset = field<HTMLInputElement>(form, 'offset');
  const labels = field<HTMLInputElement>(form, 'labels');
  const shadows = field<HTMLInputElement>(form, 'shadows');

  const show = (): void => {
    zone.value = options.zone;
    tier.value = String(options.tier);
    state.value = options.state;
    offset.value = String(options.offset);
    // The decor, waste and states sections have no stages or states; civic buildings, parks and utilities have no stages.
    const section = options.zone === 'decor' || options.zone === 'waste' || options.zone === 'states' || options.zone === 'networks';
    tier.disabled = section || options.zone === 'civic' || options.zone === 'parks' || options.zone === 'utility';
    state.disabled = section;
  };
  const commit = (refit: boolean): void => {
    window.history.replaceState(null, '', formatOptions(options));
    show();
    events.onOptions({ ...options }, refit);
  };

  zone.addEventListener('change', () => {
    options.zone = zone.value as ZoneFilter;
    commit(true);
  });
  tier.addEventListener('change', () => {
    options.tier = (tier.value === 'all' || tier.value === 'large' ? tier.value : Number(tier.value)) as TierFilter;
    commit(true);
  });
  state.addEventListener('change', () => {
    options.state = state.value as StateFilter;
    commit(true);
  });
  offset.addEventListener('change', () => {
    const v = Math.max(0, Math.floor(Number(offset.value) || 0));
    options.offset = v;
    commit(false);
  });
  for (const button of form.querySelectorAll<HTMLButtonElement>('button[data-step]')) {
    button.addEventListener('click', () => {
      options.offset = Math.max(0, options.offset + Number(button.dataset.step) * options.perRow);
      commit(false);
    });
  }
  labels.addEventListener('change', () => events.onLabels(labels.checked));
  shadows.addEventListener('change', () => events.onShadows(shadows.checked));
  form.querySelector('#reset-view')?.addEventListener('click', () => events.onResetView());
  form.addEventListener('submit', (e) => e.preventDefault());
  show();
  return { ...options };
}
