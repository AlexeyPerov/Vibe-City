/** Text of the build badge in the overlay, e.g. `Vibe City v0.1.0 (dev)`. */
export function versionLabel(version: string, dev: boolean): string {
  return `Vibe City v${version}${dev ? ' (dev)' : ''}`;
}
