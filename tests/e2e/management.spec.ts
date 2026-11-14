import { expect, test, type Page } from '@playwright/test';
import { collectConsoleErrors, gotoGame, hash, snapshot } from './helpers.ts';

// Budget and Services panels (P2-10, side panels since P2-D54): department funding, the loan, the conditional forecast, the
// month statement and history, the services' capacity and reasons, the v1 transition in the top bar.
// Actions go through the HUD (sliders, tabs, buttons, keys); the debug API reads the snapshot (the same
// data the windows show) and moves time. Paused game: commands apply at once.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, query: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, query);
  return errors;
}

test('budget: funding sliders preview and apply, the loan being repaid, forecast and history', async ({ page }) => {
  const errors = await boot(page, '?load=fixture:demo-64&speed=0&autosave=0');
  const before = await snapshot(page);
  const stateHash = await hash(page);

  await page.getByTestId('open-budget').click();
  const panel = page.getByTestId('budget-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('budget-report')).toContainText('Operating result');
  // Opening the window charges nothing and changes nothing.
  expect(await hash(page)).toBe(stateHash);

  // Funding: the slider moves the department; the panel shows the snapshot's numbers, which are the core's.
  await page.getByTestId('budget-tab-funding').click();
  await expect(page.getByTestId('budget-tab-funding')).toHaveAttribute('aria-selected', 'true');
  const police = before.budget!.departments.find((d) => d.department === 'police')!;
  await expect(page.getByTestId('funding-upkeep-police')).toHaveText(`$${police.upkeep}/mo`);
  await page.getByTestId('funding-police').fill('50');
  await expect(page.getByTestId('funding-level-police')).toHaveText('50%');
  const half = await snapshot(page);
  const halfPolice = half.budget!.departments.find((d) => d.department === 'police')!;
  expect(half.funding.police).toBe(50);
  expect(halfPolice.capacity).toBe(police.capacityAtFull! / 2);
  expect(halfPolice.upkeep).toBeLessThan(police.upkeep);
  expect(half.services!.services.find((s) => s.service === 'police')!.capacity).toBe(halfPolice.capacity);
  await expect(page.getByTestId('funding-upkeep-police')).toHaveText(`$${halfPolice.upkeep}/mo`);
  await expect(page.getByTestId('funding-capacity-police')).toContainText(`${halfPolice.capacity!.toLocaleString('en-US')} residents`);

  // Keys stay in the panel: an arrow moves the focused slider by one step, letters pick no tool.
  await page.getByTestId('funding-education').focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('x');
  expect((await snapshot(page)).funding.education).toBe(95);
  expect((await snapshot(page)).tool).toBe('inspect');

  // Tabs follow the arrow keys.
  await page.getByTestId('budget-tab-funding').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('budget-tab-loan')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('budget-tab-loan')).toBeFocused();

  // The demo city repays a loan (P2-12): what is left and the next payment; a second one is refused with
  // the reason. The schedule lists the months left.
  const active = (await snapshot(page)).budget!.loan.active!;
  expect(active.outstanding).toBeGreaterThan(0);
  await expect(page.getByTestId('loan-active')).toBeVisible();
  await expect(page.getByTestId('loan-offer')).toHaveCount(0);
  await expect(page.getByTestId('take-loan')).toBeDisabled();
  await expect(page.getByTestId('loan-reason')).toContainText('still being repaid');
  await expect(page.getByTestId('loan-schedule').locator('tbody tr')).toHaveCount(active.monthsLeft);

  // The forecast: 12 months, its assumptions, the loan payments in it.
  await page.getByTestId('budget-tab-forecast').click();
  await expect(page.getByTestId('forecast-table').locator('tbody tr')).toHaveCount(12);
  await expect(page.getByTestId('forecast-assumptions').locator('li')).toHaveCount(5);
  expect((await snapshot(page)).budget!.forecast.months[0]).toMatchObject({ interest: active.next.interest, principal: active.next.principal });

  // A month later: interest is an expense, principal a separate outflow; closed months never change.
  await page.evaluate(() => window.__city!.step(30));
  const closed = await snapshot(page);
  expect(closed.lastMonth!.expenses.loanInterest).toBe(active.next.interest);
  expect(closed.lastMonth!.cashflow).toMatchObject({ loanDraws: 0, principalPaid: active.next.principal });
  expect(closed.history.at(-2)).toEqual(before.history.at(-1));
  await page.getByTestId('budget-tab-history').click();
  await expect(page.getByTestId('spark-operating')).toBeVisible();
  await expect(page.getByTestId('history-table').locator('tbody tr').first()).toContainText(`$0 / -$${active.next.principal}`);

  // Focus that falls out of the panel onto the page (its element was removed) keeps the keys in the
  // panel: no tool is picked behind it, and Esc still closes it. (A click on the map hands them to the
  // game: side-panels.spec.ts.)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('x');
  expect((await snapshot(page)).tool).toBe('inspect');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('budget: the loan is shown before it is taken, drawn once, apart from taxes; its first payment', async ({ page }) => {
  // A town without a loan (the demo city repays one).
  const errors = await boot(page, '?load=fixture:e2e-start&speed=0&autosave=0');
  const before = await snapshot(page);
  expect(before.budget!.loan.active).toBeNull();
  await page.getByTestId('open-budget').click();
  const panel = page.getByTestId('budget-panel');
  await expect(panel).toBeVisible();
  await page.getByTestId('budget-tab-loan').click();

  // The loan: principal, the whole schedule and the total price before the button; then one draw.
  const offer = (await snapshot(page)).budget!.loan.offer;
  await expect(page.getByTestId('loan-total')).toContainText(`$${offer.totalPaid.toLocaleString('en-US')}`);
  await expect(page.getByTestId('loan-schedule').locator('tbody tr')).toHaveCount(offer.termMonths);
  const fundsBefore = (await snapshot(page)).funds;
  await page.getByTestId('take-loan').click();
  await expect(page.getByTestId('loan-active')).toBeVisible();
  await expect(page.getByTestId('take-loan')).toBeDisabled();
  await expect(page.getByTestId('loan-reason')).toContainText('still being repaid');
  const loaned = await snapshot(page);
  expect(loaned.funds).toBe(fundsBefore + offer.principal);
  expect(loaned.budget!.openMonth.loanDraws).toBe(offer.principal);
  expect(loaned.budget!.openMonth.taxesTotal).toBe(before.budget!.openMonth.taxesTotal); // a loan is not income

  // The statement keeps the loan apart from taxes.
  await page.getByTestId('budget-tab-overview').click();
  await expect(page.getByTestId('statement-draw')).toContainText('$10,000');
  await expect(page.getByTestId('statement-taxes')).not.toContainText('$10,000');

  // The forecast has the loan payments in it.
  await page.getByTestId('budget-tab-forecast').click();
  await expect(page.getByTestId('forecast-table').locator('tbody tr')).toHaveCount(12);
  expect(loaned.budget!.forecast.months[0]).toMatchObject({ interest: 50, principal: 166 });

  // A month later: interest is an expense, principal a separate outflow, the draw a separate inflow.
  await page.evaluate(() => window.__city!.step(30));
  const closed = await snapshot(page);
  expect(closed.lastMonth!.expenses.loanInterest).toBe(50);
  expect(closed.lastMonth!.cashflow).toMatchObject({ loanDraws: 10_000, principalPaid: 166 });
  expect(closed.history.at(-2)).toEqual(before.history.at(-1)); // closed months never change
  await page.getByTestId('budget-tab-history').click();
  await expect(page.getByTestId('history-table').locator('tbody tr').first()).toContainText('$10,000 / -$166');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('services: capacity, coverage and reasons per department, waste and parks; the v1 transition in the top bar', async ({ page }) => {
  const errors = await boot(page, '?load=fixture:demo-64&speed=0&autosave=0');
  await expect(page.getByTestId('hud-adaptation')).toHaveCount(0); // a city of these rules: no transition

  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('services-panel')).toBeVisible();
  const view = (await snapshot(page)).services!;
  for (const s of view.services) {
    const card = page.getByTestId(`service-${s.service}`);
    await expect(card).toContainText(s.capacity.toLocaleString('en-US'));
    await expect(page.getByTestId(`service-${s.service}-served`)).toContainText(`${s.served.toLocaleString('en-US')} of ${s.demand.toLocaleString('en-US')}`);
    if (s.unserved.out_of_range > 0) await expect(page.getByTestId(`service-${s.service}-unserved`)).toContainText('out of reach');
  }
  await expect(page.getByTestId('waste-landfill')).toContainText(`${view.waste.capacities.landfillTiles} tiles`);
  await expect(page.getByTestId('waste-last-month')).toContainText('after the next month ends');
  await page.evaluate(() => window.__city!.step(30));
  const report = (await snapshot(page)).services!.waste.lastMonth!;
  await expect(page.getByTestId('waste-last-month')).toContainText(`${report.generated.toLocaleString('en-US')} made`);
  await expect(page.getByTestId('services-parks')).toBeVisible();
  await page.getByTestId('services-panel').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('services-panel')).toHaveCount(0);

  // A first-prototype save: the top bar counts down the transition.
  await gotoGame(page, '?load=fixture:e2e-town-32&speed=0&autosave=0');
  const migrated = await snapshot(page);
  expect(migrated.adaptation).toMatchObject({ monthsLeft: 24 });
  await expect(page.getByTestId('hud-adaptation')).toHaveText('24 mo');
  await expect(page.getByTestId('hud-adaptation')).toHaveAccessibleName('Transition to the new rules: 24 months left');
  await page.evaluate(() => window.__city!.step(30));
  await expect(page.getByTestId('hud-adaptation')).toHaveText('23 mo');
  expect(errors).toEqual([]);
});
