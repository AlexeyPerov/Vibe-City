/** Text of the build badge in the overlay, e.g. `City Builder v0.1.0 (dev)`. */
export function versionLabel(version: string, dev: boolean): string {
  return `City Builder v${version}${dev ? ' (dev)' : ''}`;
}
