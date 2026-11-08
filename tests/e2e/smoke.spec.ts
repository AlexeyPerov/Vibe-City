import { expect, test } from '@playwright/test';

test('game page boots with a full-screen canvas and no console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));

  await page.goto('/');

  // Guards against `reuseExistingServer` picking up some other app on the same port.
  await expect(page).toHaveTitle('City Builder');

  const canvas = page.locator('canvas#game');
  await expect(canvas).toBeVisible();
  const viewport = page.viewportSize();
  expect(await canvas.boundingBox()).toEqual({
    x: 0,
    y: 0,
    width: viewport?.width,
    height: viewport?.height,
  });

  await expect(page.getByTestId('version')).toHaveText(/^City Builder v\d+\.\d+\.\d+/);

  // Babylon (T02) needs WebGL2; headless Chromium gets it through SwiftShader.
  const hasWebGl2 = await page.evaluate(
    () => document.createElement('canvas').getContext('webgl2') !== null,
  );
  expect(hasWebGl2).toBe(true);

  expect(errors).toEqual([]);
});
