// Budget and services windows (P2-10, GAME_DESIGN proto-2 §2–§6): tabs, statement lines, funding,
// the loan, the conditional forecast, services, waste and parks, and the v1 transition in the top
// bar. Numbers of the rules come from BALANCE; the figures themselves come from the snapshot.

import { BALANCE } from '../../core/config/balance.ts';
import type { ExpenseLine } from '../../core/config/civic.ts';
import type { FacilityStatus, ForecastAssumption } from '../../core/contracts.ts';
import type { Department, ServiceKind } from '../../core/types.ts';
import type { UnservedReason } from '../../game/ui-management.ts';
import { formatCount, formatMoney } from '../format.ts';

const { loan, funding } = BALANCE;
const plural = (n: number, one: string, many: string): string => `${formatCount(n)} ${n === 1 ? one : many}`;
const months = (n: number): string => plural(n, 'month', 'months');
const percent = (bp: number): string => `${(bp / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

export type BudgetTab = 'overview' | 'funding' | 'loan' | 'forecast' | 'history';
export const BUDGET_TABS: readonly BudgetTab[] = ['overview', 'funding', 'loan', 'forecast', 'history'];

const departments: Record<Department, string> = {
  police: 'Police',
  fire: 'Fire',
  education: 'Education',
  health: 'Health',
  parks: 'Parks',
  waste: 'Waste',
};

const expenseLines: Record<ExpenseLine, string> = {
  roads: 'Road upkeep',
  power: 'Power plants',
  water: 'Water pumps',
  police: 'Police',
  fire: 'Fire',
  education: 'Education',
  health: 'Health',
  parks: 'Parks',
  waste: 'Waste',
  loanInterest: 'Loan interest',
};

/** What a department's capacity counts, after the number. */
const capacityUnits: Record<Department, string> = {
  police: 'residents',
  fire: 'risk points',
  education: 'pupils',
  health: 'residents',
  parks: '',
  waste: 'units a month',
};

const capacityHints: Record<Department, string> = {
  police: 'Residents the working stations can protect',
  fire: 'Residents and jobs the working stations cover, weighted by fire risk (shops 1.5, industry 2)',
  education: 'Pupils the working schools can teach',
  health: 'Residents the working hospitals can treat',
  parks: 'Parks lift the desirability of nearby homes and shops in proportion to funding',
  waste: 'Waste the city can take a month: recycling, incineration and landfill intake',
};

const statuses: Record<FacilityStatus, string> = {
  working: 'working',
  construction: 'under construction',
  no_road: 'no road',
  no_power: 'no power',
  no_water: 'no water',
  unfunded: 'no funding',
};

const unserved: Record<UnservedReason, string> = {
  out_of_range: 'out of reach',
  over_capacity: 'over capacity',
  not_working: 'only stopped buildings in reach',
  no_road: 'no road',
};

const unservedHints: Record<UnservedReason, string> = {
  out_of_range: 'No building of the service within its radius: build one closer',
  over_capacity: 'Within reach, but nearer buildings took all the places: more capacity or funding',
  not_working: 'Only buildings that do not work reach them: see why above',
  no_road: 'These buildings have no road to the highway: nobody can serve them',
};

const assumptions: Record<ForecastAssumption, string> = {
  no_growth: 'No growth or decline: today’s buildings, residents and jobs stay as they are',
  no_demolition: 'Nothing is bulldozed or built',
  no_new_loans: 'No new loan',
  current_taxes_and_funding: 'Today’s tax rates and department funding',
  construction_upkeep_included: 'Buildings under construction already pay upkeep; unfinished homes pay no taxes yet',
};

const serviceNames: Record<ServiceKind, string> = {
  police: 'Police',
  fire: 'Fire protection',
  education: 'Schools',
  health: 'Hospitals',
};

const serviceBuildings: Record<ServiceKind, [string, string]> = {
  police: ['police station', 'police stations'],
  fire: ['fire station', 'fire stations'],
  education: ['school', 'schools'],
  health: ['hospital', 'hospitals'],
};

export const budgetTexts = {
  tabs: { overview: 'Overview', funding: 'Funding', loan: 'Loan', forecast: 'Forecast', history: 'History' } as Record<BudgetTab, string>,
  tablist: 'Budget sections',
  departments,
  expenseLines,

  // Overview: the statement of the open and the last month.
  statement: 'Month statement',
  thisMonth: 'This month',
  thisMonthHint: 'Loan money and building costs so far; taxes, upkeep and loan payments as the end of the month would book them with the city as it is now',
  expectedNote: 'This month: loan money and building costs are booked as they happen; the italic figures are what the end of the month would book with the city as it is now.',
  lastMonthColumn: 'Last month',
  openingFunds: 'Funds at the start',
  taxesLine: 'Taxes',
  operatingExpenses: 'Upkeep and interest',
  operatingNet: 'Operating result',
  operatingNetHint: 'Taxes minus upkeep and loan interest. Loan money, repayments and building costs are not in it.',
  loanDraw: 'Loan received',
  loanDrawHint: 'Borrowed money: not income',
  capital: 'Building and zoning',
  capitalHint: 'One-off costs of construction, zoning and demolition',
  principal: 'Loan repayment',
  principalHint: 'Repaid principal: a cash outflow, not an expense',
  fundsChange: 'Change of funds',
  closingFunds: 'Funds at the end',
  expected: 'expected',
  legacyMonth: 'The last month was saved by an earlier version: its money flows were not recorded.',
  zoneTaxes: (r: string, c: string, i: string): string => `R ${r} · C ${c} · I ${i}`,
  forecastOk: 'Under the forecast’s assumptions funds stay above zero for 12 months.',
  forecastNegative: (month: string): string => `Under the forecast’s assumptions funds go below zero at the end of ${month}.`,
  openForecast: 'Forecast details',

  // Funding.
  fundingTitle: 'Department funding',
  fundingSlider: (department: string): string => `${department} funding`,
  fundingHint: `Funding is free to change, also in debt. Below 100% buildings serve fewer people; at 0% they stop but still cost ${Math.round(funding.baseShare * 100)}% of their upkeep.`,
  perMonth: (money: string): string => `${money}/mo`,
  capacityUnits,
  capacityHints,
  capacity: 'Capacity',
  ofFull: (full: string): string => `of ${full} at 100%`,
  effect: 'Park effect',
  noBuildings: 'Nothing built yet',
  working: (working: number, total: number): string => `${formatCount(working)} of ${plural(total, 'building', 'buildings')} working`,
  landfillOnly: 'Landfills only',
  previewHint: 'After the change',
  otherLines: 'Fixed upkeep',
  totalExpenses: 'Upkeep and interest this month',
  lastMonthTotal: (money: string): string => `last month ${money}`,

  // Loan.
  loanTitle: 'Loan',
  loanTerms: `${formatMoney(loan.principal)} paid out at once, repaid over ${months(loan.termMonths)} in equal parts; interest ${percent(loan.monthlyRateBp)} a month on what is still owed.`,
  loanHow: 'Borrowed money is not income. Interest is an operating expense; repaid principal is a separate outflow.',
  loanFirst: 'The first payment is at the end of this month.',
  loanNegative: 'Available with negative funds too. Payments are made even if funds go below zero.',
  takeLoan: (money: string): string => `Take loan of ${money}`,
  takeLoanHint: 'Funds go up at once; nothing is charged before you press it',
  firstPayment: 'First payment',
  nextPayment: 'Next payment',
  payment: (interest: string, principal: string, total: string): string => `${total} = ${interest} interest + ${principal} principal`,
  totalCost: 'Total cost',
  remainingCost: 'Still to pay',
  cost: (principal: string, interest: string, total: string): string => `${total} = ${principal} principal + ${interest} interest`,
  outstanding: 'Still owed',
  outstandingOf: (left: string, of: string): string => `${left} of ${of}`,
  term: 'Term',
  termLeft: (left: number, total: number): string => `${months(left)} left of ${total}`,
  rate: 'Interest',
  rateValue: percent(loan.monthlyRateBp) + ' a month',
  schedule: 'Repayment schedule',
  scheduleMonth: 'Month',
  scheduleInterest: 'Interest',
  schedulePrincipal: 'Principal',
  schedulePayment: 'Payment',
  scheduleOwed: 'Owed after',
  oneLoan: (left: number): string => `One loan at a time: this one is repaid in ${months(left)}.`,

  // Forecast.
  forecastTitle: 'Conditional 12-month forecast',
  forecastDisclaimer: 'Not a prediction: the city as it is today, carried forward. It assumes:',
  assumptions,
  forecastChart: 'Funds at the end of each month',
  forecastMonth: 'Month',
  forecastTaxes: 'Taxes',
  forecastUpkeep: 'Upkeep + interest',
  forecastInterest: 'of it interest',
  forecastPrincipal: 'Repayment',
  forecastFunds: 'Funds at end',
  belowZero: 'below zero',

  // History.
  historyTitle: (n: number): string => `Closed months (${formatCount(n)} of up to ${BALANCE.finance.historyMonths})`,
  operatingChart: 'Operating result',
  historyMonth: 'Month',
  historyTaxes: 'Taxes',
  historyUpkeep: 'Upkeep',
  historyNet: 'Operating',
  historyCapital: 'Building',
  historyLoan: 'Loan in / out',
  historyFunds: 'Funds',
  legacyRow: 'saved by an earlier version: no money flows recorded',
};

export const servicesTexts = {
  title: 'City services',
  intro: 'Coverage is weighted by need, not by buildings.',
  build: 'Build',
  showMap: 'Show map',
  showMapHint: 'Close this window and show the map of what each building gets',
  fundingButton: 'Funding',
  fundingHint: 'Open the funding of the departments in the budget',
  names: serviceNames,
  buildings: (service: ServiceKind, n: number): string => plural(n, ...serviceBuildings[service]),
  noBuildings: (service: ServiceKind): string => `No ${serviceBuildings[service][0]} yet`,
  statuses,
  statusList: (parts: string[]): string => parts.join(', '),
  funding: (level: number): string => `Funding ${level}%`,
  demand: 'Need',
  served: 'Served',
  capacity: 'Capacity',
  load: 'Load',
  coverage: 'Coverage',
  noDemand: 'Nobody needs it yet',
  servedOf: (served: string, demand: string, unit: string): string => `${served} of ${demand} ${unit}`,
  capacityOf: (capacity: string, nominal: string): string => (capacity === nominal ? capacity : `${capacity} of ${nominal}`),
  unservedTitle: 'Not served',
  unserved,
  unservedHints,
  allServed: 'Everyone in need is served',
  unitNames: capacityUnits,

  wasteTitle: 'Waste',
  generation: 'Made a month',
  generationRamp: (share: number): string => `${Math.round(share * 100)}% of full while the city adapts`,
  handling: 'Can take a month',
  recycling: 'Recycling',
  recyclingCap: (share: number): string => `at most ${Math.round(share * 100)}% of new waste`,
  incineration: 'Incineration',
  intake: 'Landfill intake',
  plants: (n: number, one: string, many: string): string => plural(n, one, many),
  recyclingCenters: ['recycling center', 'recycling centers'] as [string, string],
  incinerators: ['incinerator', 'incinerators'] as [string, string],
  landfill: 'Landfills',
  landfillTiles: (n: number): string => plural(n, 'tile', 'tiles'),
  landfillFill: (stored: string, capacity: string): string => `${stored} of ${capacity} units stored`,
  landfillFree: (free: string): string => `${free} free`,
  noLandfill: 'No landfill zoned',
  street: 'On the street',
  streetUnits: (n: string): string => `${n} units`,
  unreachable: (n: string): string => `${n} without road access`,
  lastMonth: 'Last month',
  lastMonthNone: 'Monthly figures appear after the next month ends.',
  flowGenerated: 'made',
  flowRecycled: 'recycled',
  flowBurned: 'burned',
  flowLandfilled: 'to landfills',
  flowDecomposed: 'decomposed',
  flowLeft: 'left on the street',
  units: (n: string): string => `${n} units`,

  parksTitle: 'Parks',
  parksCount: (parks: number, plazas: number): string => `${plural(parks, 'park', 'parks')}, ${plural(plazas, 'plaza', 'plazas')}`,
  noParks: 'No parks yet',
  lift: 'Lift',
  liftValue: (tiles: string, mean: string, max: string): string => `${tiles} homes and shops lots, +${mean} on average, up to +${max} desirability`,
  noLift: 'No lot is lifted now',
  liftCap: (cap: number): string => `All parks together add at most +${cap} to a lot, scaled by funding`,
};

export const adaptationTexts = {
  chip: (months: number): string => `${months} mo`,
  label: (left: number): string => `Transition to the new rules: ${months(left)} left`,
  hint: (left: number, share: number, end: string): string =>
    `This city was saved by an earlier version. Until ${end} (${months(left)}) the new rules phase in: ` +
    `service shortage penalties and waste are at ${Math.round(share * 100)}% of full strength and rise every month; ` +
    'no local fires until then. Growth follows the new rules and may differ from before.',
};
