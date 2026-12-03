import { expect, test, type Page } from '@playwright/test';
import { aimAt, collectConsoleErrors, dragTiles, funds, gotoGame, preview, selectTool, setFundingInBudget, snapshot, startDrag, tileInfo, view, type Tile } from './helpers.ts';

// Network diagnosis of proto-4 (P4-07): City issues names the cause in the networks and its fix leads to the right
// tool, map and place. The player acts with the mouse and the HUD; the debug API aims, steps and reads.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, fixture: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: `fixture:${fixture}`, speed: 0, autosave: 0 });
  return errors;
}

test('a district cut off its power line: City issues names the gap, its fix is the line tool there; the line connects the plant again', async ({ page }) => {
  test.slow(); // a town, City issues and two drags on software WebGL
  const errors = await boot(page, 'e2e-town-32');
  // The town's only line runs from its plant across the highway, (21, 23) to (21, 19): bulldoze it.
  const house = (await page.evaluate(() => window.__city!.getSnapshot().stats.population)) > 0;
  expect(house).toBe(true);
  await selectTool(page, 'bulldoze');
  await aimAt(page, { x: 21, y: 21 });
  await dragTiles(page, { x: 21, y: 19 }, { x: 21, y: 23 });
  expect((await tileInfo(page, { x: 21, y: 21 })).powerLine).toBe(0);
  expect((await tileInfo(page, { x: 8, y: 6 })).power).not.toBe(1);

  // City issues: the cause, the line it takes, the place to start it.
  await page.getByTestId('open-issues').click();
  const issue = page.locator('[data-testid="issue"][data-code="no_power_reach"]');
  await expect(issue).toHaveCount(1);
  await expect(issue).toContainText('Districts out of a power grid');
  await expect(issue).toContainText('A power line of');
  const problem = (await snapshot(page)).issues!.find((p) => p.code === 'no_power_reach')!;
  const gap: Tile = { x: problem.exampleTile! % 32, y: Math.floor(problem.exampleTile! / 32) };
  await issue.getByTestId('issue-show').click();
  await expect.poll(async () => (await view(page)).target).toEqual({ x: gap.x + 0.5, y: gap.y + 0.5 });
  await issue.getByTestId('issue-action').click();
  await expect.poll(async () => (await snapshot(page)).tool).toBe('power-line');

  // The line again: the preview names the plant and what it lights; the charge is the preview's price.
  const before = await funds(page);
  await startDrag(page, { x: 21, y: 23 }, { x: 21, y: 19 });
  await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
  const cost = (await preview(page))!.result.cost;
  await expect(page.getByTestId('tool-tooltip')).toContainText('Connects coal power plant to');
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(cost);
  expect((await tileInfo(page, { x: 8, y: 6 })).power).toBe(1);
  await expect.poll(async () => (await snapshot(page)).issues?.some((p) => p.code === 'no_power_reach') ?? false).toBe(false);
  expect(errors).toEqual([]);
});

test('water at 40 %: City issues says the radius shrank and by how much; its fix is a pump with the water map', async ({ page }) => {
  test.slow(); // demo-64 and the budget on software WebGL
  const errors = await boot(page, 'demo-64');
  await setFundingInBudget(page, 'water', 40);
  await page.getByTestId('open-issues').click();
  const issue = page.locator('[data-testid="issue"][data-code="water_radius_shrunk"]');
  await expect(issue).toHaveCount(1);
  await expect(issue).toContainText('Water radius shrunk');
  const problem = (await snapshot(page)).issues!.find((p) => p.code === 'water_radius_shrunk')!;
  await expect(issue).toContainText(`The pumps cover ${problem.detail.share}% of what their network uses`);
  // The inspector of its worst building says the same.
  await issue.getByTestId('issue-show').click();
  await expect(page.getByTestId('info-water-cause')).toContainText('Water radius shrunk');
  // Show keeps City issues open beside the inspector on a wide window; open it again only if it closed.
  if (!(await issue.isVisible())) await page.getByTestId('open-issues').click();
  await issue.getByTestId('issue-action').click();
  await expect.poll(async () => (await snapshot(page)).tool).toBe('place-water_pump');
  expect((await snapshot(page)).overlay).toBe('water');
  expect(errors).toEqual([]);
});
