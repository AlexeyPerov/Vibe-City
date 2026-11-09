// Export and import of save files (works with any store): `<city>-<game date>.citysave.json`, written
// through a Blob and `<a download>`, read from a file the player picks (`<input type=file>`).

import { dateOf } from '../core/sim/clock.ts';
import { SaveError } from './errors.ts';
import { parseSaveText, saveFileText, type SaveFile } from './format.ts';
import { MAX_SAVE_BYTES, toSlotName } from './slots.ts';

export const SAVE_FILE_EXTENSION = '.citysave.json';
/** What the import picker offers. */
export const SAVE_FILE_ACCEPT = `${SAVE_FILE_EXTENSION},.json,application/json`;

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** `new-city-2003-04-15.citysave.json`: the city and its game date (30-day months, D-14). */
export function exportFileName(city: string, tick: number): string {
  const { year, month, day } = dateOf(tick);
  return `${toSlotName(city) || 'city'}-${pad(year, 4)}-${pad(month)}-${pad(day)}${SAVE_FILE_EXTENSION}`;
}

/** Starts a download of the save; the browser saves it as `fileName`. */
export function downloadSave(file: SaveFile, fileName: string): void {
  const url = URL.createObjectURL(new Blob([saveFileText(file)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  // Revoke after the click has been handled (immediate revocation can cancel the download).
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save data from a picked file (`deserialize` validates and migrates it). */
export async function readSaveFile(file: Blob): Promise<unknown> {
  if (file.size > MAX_SAVE_BYTES) throw new SaveError('corrupted', `The file is larger than ${MAX_SAVE_BYTES >> 20} MB`);
  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    throw new SaveError('storage', 'Could not read the file', { cause: error });
  }
  return parseSaveText(text);
}
