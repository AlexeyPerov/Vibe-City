import { expect, test, type Page } from '@playwright/test';
import { collectConsoleErrors, gotoGame, view } from './helpers.ts';

// Graphics settings (T18): the HUD menu switches quality and tilt-shift; the choice is a client
// setting in localStorage that survives a reload; `?quality=` overrides it for one page.

test.use({ viewport: { width: 1280, height: 800 } });

/** Shadow map draws so far: since T19 the map is drawn on demand (camera moves, rebuilt chunks, decor). */
const shadowDraws = (page: Page) => page.evaluate(() => window.__cityDev!.renderer!.lighting.shadowRenders);

/** Moves the camera 3 tiles and back, two frames each: the shadow window moves, so a shadow pass, if any, is drawn. */
const nudgeCamera = (page: Page) =>
  page.evaluate(async () => {
    const city = window.__city!;
    const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const { target } = city.view();
    city.setCamera({ x: target.x + 3, y: target.y });
    await frames();
    city.setCamera({ x: target.x, y: target.y });
    await frames();
  });

test('the graphics menu switches quality and tilt-shift and remembers them', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0 });
  expect(await view(page)).toMatchObject({ quality: 'high', shadows: true, tiltShift: false, tiltShiftActive: false });
  const highDraws = await shadowDraws(page);
  await nudgeCamera(page);
  expect(await shadowDraws(page)).toBeGreaterThan(highDraws);

  await page.getByTestId('open-graphics').click();
  const menu = page.getByTestId('graphics-menu');
  await expect(menu).toBeVisible();
  await expect(page.getByTestId('graphics-high')).toHaveAttribute('aria-pressed', 'true');

  // Low: no shadow pass, tilt-shift cannot be switched on.
  await page.getByTestId('graphics-low').click();
  await expect(page.getByTestId('graphics-low')).toHaveAttribute('aria-pressed', 'true');
  expect(await view(page)).toMatchObject({ quality: 'low', shadows: false });
  const lowDraws = await shadowDraws(page);
  await nudgeCamera(page);
  expect(await shadowDraws(page)).toBe(lowDraws);
  await expect(page.getByTestId('graphics-tilt-shift')).toBeDisabled();

  // High with tilt-shift: two blur passes on top of the scene.
  await page.getByTestId('graphics-high').click();
  await page.getByTestId('graphics-tilt-shift').click();
  await expect(page.getByTestId('graphics-tilt-shift')).toHaveAttribute('aria-pressed', 'true');
  expect(await view(page)).toMatchObject({ quality: 'high', shadows: true, tiltShift: true, tiltShiftActive: true });

  // Escape closes the menu; the settings survive a reload.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.__city?.view().tiltShiftActive ?? null)).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('city-builder:graphics'))).toBe('{"quality":"high","tiltShift":true}');
  expect(errors).toEqual([]);
});

test('?quality=low overrides the stored setting for the page only', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, quality: 'low' });
  expect(await view(page)).toMatchObject({ quality: 'low', shadows: false, tiltShiftActive: false });
  expect(await page.evaluate(() => localStorage.getItem('city-builder:graphics'))).toBeNull();
  expect(errors).toEqual([]);
});
