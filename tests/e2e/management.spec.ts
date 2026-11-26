import { expect, test, type Page } from '@playwright/test';
import { collectConsoleErrors, gotoGame, hash, snapshot } from './helpers.ts';

// Budget and Services panels (P2-10, side panels since P2-D54): department funding, the loan, the conditional forecast, the
// month statement and history, the services' capacity and reasons.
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
  await expect(page.getByTestId('funding-capacity-police')).toContainText(`${halfPolice.capacity!.toLocaleString('en-US')} strength`); // police: the strength of its field (P3-05)

  // A focused slider keeps its keys: an arrow moves it by one step. Space is the game's (P3-D31, playtest
  // observation 1 of P3-18): it starts the clock and stops it again. (Fire: every station at 100 %; demo-64's
  // player funds some schools to their users since P3-15, so their slider shows a mean.)
  await page.getByTestId('funding-fire').focus();
  await page.keyboard.press('ArrowLeft');
  expect((await snapshot(page)).funding.fire).toBe(95);
  const speed = (await snapshot(page)).speed;
  await page.keyboard.press('Space');
  await expect.poll(async () => (await snapshot(page)).speed).not.toBe(speed);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await snapshot(page)).speed).toBe(speed);
  await expect(page.getByTestId('funding-fire')).toBeFocused();
  expect((await snapshot(page)).tool).toBe('inspect');

  // Tabs follow the arrow keys.
  await page.getByTestId('budget-tab-funding').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('budget-tab-ordinances')).toHaveAttribute('aria-selected', 'true'); // P3-13
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('budget-tab-loan')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('budget-tab-loan')).toBeFocused();

  // The demo city repays a loan of its own (P3-03): take another here, then it is repaid — what is left and
  // the next payment; more loans stay available (up to 10). The schedule of all loans runs as long as the
  // newest one; a month on, one month less.
  // (Taking loans of other amounts in a town is tested below on e2e-start.)
  await expect(page.getByTestId('loan-offer')).toBeVisible();
  await page.getByTestId('take-loan').click();
  await expect(page.getByTestId('loan-active')).toBeVisible();
  const had = (await snapshot(page)).budget!.loan.loans.length;
  const was = (await snapshot(page)).budget!.loan.loans.at(-1)!;
  expect(was.monthsLeft).toBe(120);
  await expect(page.getByTestId('loan-schedule').locator('tbody tr')).toHaveCount(was.monthsLeft);
  await page.evaluate(() => window.__city!.step(30));
  const repaying = await snapshot(page);
  const loans = repaying.budget!.loan;
  const active = loans.loans.at(-1)!;
  expect(active.outstanding).toBe(was.outstanding - was.next.principal);
  expect(active.monthsLeft).toBe(was.monthsLeft - 1);
  await expect(page.getByTestId('loan-active').locator('tbody tr')).toHaveCount(had);
  await expect(page.getByTestId('loan-debt')).toContainText(`$${loans.debt.toLocaleString('en-US')}`);
  await expect(page.getByTestId('take-loan')).toBeEnabled();
  await expect(page.getByTestId('loan-schedule').locator('tbody tr')).toHaveCount(active.monthsLeft);

  // The forecast: 12 months, its assumptions, the loan payments in it.
  await page.getByTestId('budget-tab-forecast').click();
  await expect(page.getByTestId('forecast-table').locator('tbody tr')).toHaveCount(12);
  await expect(page.getByTestId('forecast-assumptions').locator('li')).toHaveCount(5);
  expect((await snapshot(page)).budget!.forecast.months[0]).toMatchObject({ interest: loans.next.interest, principal: loans.next.principal });

  // A month later: interest is an expense, principal a separate outflow; closed months never change.
  await page.evaluate(() => window.__city!.step(30));
  const closed = await snapshot(page);
  expect(closed.lastMonth!.expenses.loanInterest).toBe(loans.next.interest);
  expect(closed.lastMonth!.cashflow).toMatchObject({ loanDraws: 0, principalPaid: loans.next.principal });
  expect(closed.history.at(-2)).toEqual(repaying.history.at(-1));
  await page.getByTestId('budget-tab-history').click();
  await expect(page.getByTestId('spark-operating')).toBeVisible();
  await expect(page.getByTestId('history-table').locator('tbody tr').first()).toContainText(`$0 / -$${loans.next.principal}`);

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
  // A town without a loan.
  const errors = await boot(page, '?load=fixture:e2e-start&speed=0&autosave=0');
  const before = await snapshot(page);
  expect(before.budget!.loan.loans).toEqual([]);
  await page.getByTestId('open-budget').click();
  const panel = page.getByTestId('budget-panel');
  await expect(panel).toBeVisible();
  await page.getByTestId('budget-tab-loan').click();

  // The loan: principal, the whole schedule and the total price before the button; then one draw.
  const offer = (await snapshot(page)).budget!.loan.offer;
  await expect(page.getByTestId('loan-total')).toContainText(`$${offer.totalPaid.toLocaleString('en-US')}`);
  await expect(page.getByTestId('loan-schedule').locator('tbody tr')).toHaveCount(offer.termMonths);
  await expect(page.getByTestId('loan-payment')).toHaveText('$123'); // BALANCE §6: 10 000 over 120 months at 8.5 %
  const fundsBefore = (await snapshot(page)).funds;
  await page.getByTestId('take-loan').click();
  await expect(page.getByTestId('loan-active')).toBeVisible();
  await expect(page.getByTestId('take-loan')).toBeEnabled();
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
  expect(loaned.budget!.forecast.months[0]).toMatchObject({ interest: 71, principal: 52 });

  // A month later: interest is an expense, principal a separate outflow, the draw a separate inflow.
  await page.evaluate(() => window.__city!.step(30));
  const closed = await snapshot(page);
  expect(closed.lastMonth!.expenses.loanInterest).toBe(71);
  expect(closed.lastMonth!.cashflow).toMatchObject({ loanDraws: 10_000, principalPaid: 52 });
  expect(closed.history.at(-2)).toEqual(before.history.at(-1)); // closed months never change
  await page.getByTestId('budget-tab-history').click();
  await expect(page.getByTestId('history-table').locator('tbody tr').first()).toContainText('$10,000 / -$52');

  // A second loan of another amount: the field steps it, the button and payment follow, the list and the
  // schedule hold both.
  await page.getByTestId('budget-tab-loan').click();
  await page.getByTestId('loan-amount').fill('24000');
  await page.getByTestId('loan-amount').press('Tab'); // rounded to a step of 5 000
  await expect(page.getByTestId('take-loan')).toHaveText('Take loan of $25,000');
  await expect(page.getByTestId('loan-payment')).toHaveText('$309');
  await page.getByTestId('take-loan').click();
  await expect(page.getByTestId('loan-active').locator('tbody tr')).toHaveCount(2);
  const two = (await snapshot(page)).budget!.loan;
  expect(two.loans.map((l) => l.principal)).toEqual([10_000, 25_000]);
  await expect(page.getByTestId('loan-debt')).toContainText(`$${two.debt.toLocaleString('en-US')} of $2,000,000`);
  expect(two.schedule.rows[0]!.payment).toBe(123 + 309);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('services: capacity, coverage and reasons per department, waste and parks', async ({ page }) => {
  const errors = await boot(page, '?load=fixture:demo-64&speed=0&autosave=0');

  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('services-panel')).toBeVisible();
  const view = (await snapshot(page)).services!;
  for (const s of view.services) {
    const card = page.getByTestId(`service-${s.service}`);
    await expect(card).toContainText(s.capacity.toLocaleString('en-US'));
    await expect(page.getByTestId(`service-${s.service}-served`)).toContainText(`${s.served.toLocaleString('en-US')} of ${s.demand.toLocaleString('en-US')}`);
    // Police and fire have no places (P3-05, P3-06): their own words for a building the field does not reach.
    const away = s.service === 'police' ? 'no police at all' : s.service === 'fire' ? 'no fire cover at all' : 'out of reach';
    if (s.unserved.out_of_range > 0) await expect(page.getByTestId(`service-${s.service}-unserved`)).toContainText(away);
  }
  await expect(page.getByTestId('waste-landfill')).toContainText(`${view.waste.capacities.landfillTiles} tiles`);
  await expect(page.getByTestId('waste-last-month')).toContainText('after the next month ends');
  await page.evaluate(() => window.__city!.step(30));
  const report = (await snapshot(page)).services!.waste.lastMonth!;
  await expect(page.getByTestId('waste-last-month')).toContainText(`${report.generated.toLocaleString('en-US')} made`);
  await expect(page.getByTestId('services-parks')).toBeVisible();
  await page.getByTestId('services-panel').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('services-panel')).toHaveCount(0);
  expect(errors).toEqual([]);
});
