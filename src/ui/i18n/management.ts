// Budget and services windows (P2-10, GAME_DESIGN proto-2 §2–§6): tabs, statement lines, funding,
// the loan, the conditional forecast, services, waste and parks, and the v1 transition in the top
// bar. Numbers of the rules come from BALANCE; the figures themselves come from the snapshot.

import { fundingShortfall, strikeChance, utilityStrikeChance } from '../../core/sim/strikes.ts';
import { BALANCE } from '../../core/config/balance.ts';
import type { ExpenseLine } from '../../core/config/civic.ts';
import type { FacilityStatus, ForecastAssumption } from '../../core/contracts.ts';
import type { Department, PlaceableKind, ServiceKind } from '../../core/types.ts';
import type { UnservedReason } from '../../game/ui-management.ts';
import { formatCount, formatMoney, formatMoneyRate } from '../format.ts';

const { loans, funding } = BALANCE;
const plural = (n: number, one: string, many: string): string => `${formatCount(n)} ${n === 1 ? one : many}`;
const months = (n: number): string => plural(n, 'month', 'months');
const percent = (bp: number): string => `${(bp / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

export type BudgetTab = 'overview' | 'funding' | 'ordinances' | 'loan' | 'forecast' | 'history';
export const BUDGET_TABS: readonly BudgetTab[] = ['overview', 'funding', 'ordinances', 'loan', 'forecast', 'history'];

const departments: Record<Department, string> = {
  police: 'Police',
  fire: 'Fire',
  education: 'Education',
  health: 'Health',
  parks: 'Parks',
  waste: 'Waste',
  power: 'Power',
  water: 'Water',
};

const expenseLines: Record<ExpenseLine, string> = {
  roads: 'Road upkeep',
  power: 'Power plants and lines',
  water: 'Water buildings and pipes',
  police: 'Police',
  fire: 'Fire',
  education: 'Education',
  health: 'Health',
  parks: 'Parks',
  waste: 'Waste',
  ordinances: 'Ordinances',
  loanInterest: 'Loan interest',
};

/** What a department's capacity counts, after the number (police and fire: the strength of their stations, P3-05, P3-06). */
const capacityUnits: Record<Department, string> = {
  police: 'strength',
  fire: 'strength',
  education: 'pupils',
  health: 'patients',
  parks: '',
  waste: 'units a month',
  power: 'MWh a month',
  water: 'm³ a month',
};

const capacityHints: Record<Department, string> = {
  police: 'Strength of the working stations at their centres, added up; it fades out at the edge of their radius',
  fire: `Strength of the working stations at their centres, added up; it falls to a quarter at the edge of their radius (${BALANCE.fire.covered} for a station at 100%)`,
  education: `Pupils the working schools can teach this month (at their funding; on strike ${Math.round(BALANCE.strikes.efficiency * 100)}%)`,
  health: `Patients the working clinics and medical centers can treat this month (one in ${Math.round(1 / BALANCE.places.demand.health.R)} residents is a patient)`,
  parks: 'Parks lift the desirability of nearby homes and shops in proportion to funding',
  waste: 'Waste the city can take a month: recycling, incineration and landfill intake',
  power: 'Power the working plants give a month at this funding (the waste-to-energy plant is in Waste)',
  water: 'Water the working pumps and towers give a month at this funding: below 100% they pump less, above it no more',
};

const statuses: Record<FacilityStatus, string> = {
  working: 'working',
  construction: 'under construction',
  no_road: 'no road',
  no_power: 'no power',
  no_water: 'no water',
  unfunded: 'no funding',
  worn_out: 'worn out',
  polluted: 'polluted water',
};

const unserved: Record<UnservedReason, string> = {
  out_of_range: 'out of reach',
  over_capacity: 'over capacity',
  not_working: 'only stopped buildings in reach',
  no_road: 'no road',
};

/** Police has no places (P3-05): who goes without full police and why. */
const policeUnserved: Partial<Record<UnservedReason, string>> = {
  out_of_range: 'no police at all',
  over_capacity: `police too weak (strength under ${BALANCE.crime.suppression.full})`,
};
const policeUnservedHints: Partial<Record<UnservedReason, string>> = {
  out_of_range: 'No police field reaches their homes: build a station closer',
  over_capacity: `The field reaches them, but under ${BALANCE.crime.suppression.full} it prevents less than half of crime: another station nearby, or more funding`,
};

/** Fire has no places (P3-06): which buildings go without fire cover and why. */
const fireUnserved: Partial<Record<UnservedReason, string>> = {
  out_of_range: 'no fire cover at all',
  over_capacity: `fire cover too weak (strength under ${BALANCE.fire.covered})`,
};
const fireUnservedHints: Partial<Record<UnservedReason, string>> = {
  out_of_range: 'No fire field reaches these homes, shops and factories: a fire there burns the building out. Build a station closer',
  over_capacity: `The field reaches them, but under ${BALANCE.fire.covered} (a station's edge at 100%) fewer fires are put out: another station nearby, or more funding`,
};

const ownUnserved: Partial<Record<ServiceKind, Partial<Record<UnservedReason, string>>>> = { police: policeUnserved, fire: fireUnserved };
const ownUnservedHints: Partial<Record<ServiceKind, Partial<Record<UnservedReason, string>>>> = { police: policeUnservedHints, fire: fireUnservedHints };

/** What the coverage line counts: served units of a service (police: residents with full police). */
const servedUnits: Record<ServiceKind, string> = {
  police: 'residents with full police',
  fire: 'buildings in fire cover',
  education: 'pupils',
  health: 'patients',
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
  health: 'Health care',
};

const serviceBuildings: Record<ServiceKind, [string, string]> = {
  police: ['police station', 'police stations'],
  fire: ['fire station', 'fire stations'],
  education: ['school', 'schools'],
  health: ['clinic', 'clinics'],
};

/** The places grade 0–5 of schools or health (P3-07), one decimal: "4.2 of 5". */
const gradeText = (grade: number): string => `${(Math.floor(grade * 10) / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} of 5`;

export const budgetTexts = {
  tabs: { overview: 'Overview', funding: 'Funding', ordinances: 'Ordinances', loan: 'Loans', forecast: 'Forecast', history: 'History' } as Record<BudgetTab, string>,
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
  gamblingLine: 'Licensed betting',
  gamblingHint: 'Income of the betting ordinance while it is in force',
  operatingExpenses: 'Upkeep and interest',
  operatingNet: 'Operating result',
  operatingNetHint: 'Taxes (and betting income) minus upkeep and loan interest. Loan money, repayments and building costs are not in it.',
  loanDraw: 'Loan received',
  loanDrawHint: 'Borrowed money: not income',
  capital: 'Building and zoning',
  capitalHint: 'One-off costs of construction, zoning and demolition',
  principal: 'Loan repayment',
  principalHint: 'Repaid principal: a cash outflow, not an expense',
  fundsChange: 'Change of funds',
  closingFunds: 'Funds at the end',
  expected: 'expected',
  /** The expense lines under "Upkeep and interest" (GAME_DESIGN proto-3 §3). */
  expenseLinesTitle: 'By line',
  expenseLineHints: {
    roads: `Roads: ${formatMoney(BALANCE.money.road.upkeep)} a tile a month (the highway is free)`,
    power: `Power plants at their own funding (more as they age), and power lines: ${formatMoneyRate(BALANCE.networks.powerLine.upkeep)} a tile a month at the power funding`,
    water: `Water towers, pumps and treatment plants at the water funding (more as they age), and pipes: ${formatMoneyRate(BALANCE.networks.pipe.upkeep)} a tile a month`,
    waste: 'Recycling, waste-to-energy and landfills at the waste funding, and the collection fee',
    ordinances: 'Ordinances in force',
    loanInterest: 'Interest of every loan; the repaid principal is below',
  } as Partial<Record<ExpenseLine, string>>,
  zoneTaxes: (r: string, c: string, i: string): string => `R ${r} · C ${c} · I ${i}`,
  forecastOk: 'Under the forecast’s assumptions funds stay above zero for 12 months.',
  forecastNegative: (month: string): string => `Under the forecast’s assumptions funds go below zero at the end of ${month}.`,
  openForecast: 'Forecast details',

  // Funding.
  fundingTitle: 'Department funding',
  fundingSlider: (department: string): string => `${department} funding`,
  fundingHint: `Funding is free to change, also in debt, and upkeep follows it: at 0% buildings stop and cost nothing. Below 100% they serve fewer people; up to ${funding.max}% (parks ${funding.maxOf.parks}%) adds a little for the full price. Underfunded police, fire, power, water and waste, and overcrowded schools and clinics, may go on strike. Below 50% power lines spark and pipes burst.`,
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
  /** The mark under a funding slider. */
  fullMark: '100%',
  fullMarkHint: 'Full funding: everything works as built',
  strikeUntil: (until: string): string => `On strike until ${until}: works at ${Math.round(BALANCE.strikes.efficiency * 100)}%`,
  strikeHint: (service: Department): string =>
    service === 'education' || service === 'health'
      ? `Overcrowded: it ends once the grade is ${BALANCE.strikes.endGrade} of 5 again, or after ${BALANCE.strikes.months} months`
      : service === 'power' || service === 'water' || service === 'waste'
        ? `Underfunded: it ends once the funding is ${BALANCE.utilityStrikes.endFunding}% again, or after ${BALANCE.utilityStrikes.months} months`
        : `Underfunded: it ends once the funding is ${BALANCE.strikes.endFunding}% again, or after ${BALANCE.strikes.months} months`,
  /**
   * The networks at a power or water level (P4-05, P4-07): below 50 % power lines spark and start fires, pipes burst
   * and the bursts spread; above 90 % the crews repair broken pipes.
   */
  networkRisk: (department: 'power' | 'water', level: number): string => {
    const { spark, burst, repairAbove } = BALANCE.incidents;
    if (department === 'power') {
      return level < spark.below ? `Below ${spark.below}%: power lines spark and start fires` : `Power lines spark below ${spark.below}%`;
    }
    if (level < burst.below) return `Below ${burst.below}%: pipes burst, the bursts spread and sinkholes wreck buildings`;
    return level > repairAbove ? `Above ${repairAbove}%: broken pipes are repaired at the month's end` : `Pipes burst below ${burst.below}%; above ${repairAbove}% broken ones are repaired`;
  },
  /** The monthly chance of a strike at a level below 100 % (police, fire: AP-04; power, water, waste: AP-36); `null` where the level does not decide it. */
  strikeChance: (department: Department, level: number): string | null => {
    const shortfall = fundingShortfall(level);
    const chance =
      department === 'power' || department === 'water' || department === 'waste'
        ? utilityStrikeChance(shortfall)
        : department === 'police' || department === 'fire'
          ? strikeChance(shortfall)
          : null;
    return chance === null || chance <= 0 ? null : `Strike chance: ${(chance * 100).toFixed(chance < 0.1 ? 1 : 0)}% a month`;
  },
  runDown: `Run down: parks below ${BALANCE.parks.neglectedBelow}% look neglected`,
  otherLines: 'Fixed upkeep',
  totalExpenses: 'Upkeep and interest this month',
  lastMonthTotal: (money: string): string => `last month ${money}`,

  // Loans (GAME_DESIGN proto-3 §4).
  loanTitle: 'Loans',
  /** Amounts to pick at once (P3-13): the SC4 bounds and a few steps between them. */
  presetsLabel: 'Amount to borrow',
  /** "$25k": a preset amount on its button (the field below shows it in full). */
  presetLabel: (amount: number): string => `$${formatCount(amount / 1000)}k`,
  overpayment: 'Overpayment',
  overpaymentValue: (interest: string, share: number): string =>
    `${interest} interest in all, ${Math.round(share * 1000) / 10}% of the amount`,
  overpaymentHint: 'What the loan costs beyond the borrowed money: the sum of its interest over the whole term',
  chartTitle: 'Payments by year',
  chartInterest: 'Interest',
  chartPrincipal: 'Principal',
  chartOwed: 'Owed at the end of the year',
  chartYear: (n: number): string => `Year ${n}`,
  chartLabel: (years: number, interest: string, principal: string): string =>
    `Payments over ${years} years: ${interest} interest and ${principal} principal`,
  loanTerms: `Up to ${formatCount(loans.maxCount)} loans of ${formatMoney(loans.min)}–${formatMoney(loans.max)} each, ${formatMoney(loans.maxDebt)} owed at most. Each is paid out at once and repaid over ${months(loans.termMonths)} in equal monthly payments at ${percent(loans.annualRateBp)} a year; the last payment takes what is left.`,
  loanHow: 'Borrowed money is not income. Interest is an operating expense; repaid principal is a separate outflow.',
  loanFirst: 'The first payment is at the end of this month.',
  loanNegative: 'Available with negative funds too. Payments are made even if funds go below zero.',
  amount: 'Amount',
  amountHint: `Steps of ${formatMoney(loans.step)}`,
  takeLoan: (money: string): string => `Take loan of ${money}`,
  takeLoanHint: 'Funds go up at once; nothing is charged before you press it',
  monthlyPayment: 'Monthly payment',
  firstPayment: 'First payment',
  nextPayment: 'Next payment',
  payment: (interest: string, principal: string, total: string): string => `${total} = ${interest} interest + ${principal} principal`,
  totalCost: 'Total cost',
  remainingCost: 'Still to pay',
  cost: (principal: string, interest: string, total: string): string => `${total} = ${principal} principal + ${interest} interest`,
  owed: 'Owed in all',
  owedOf: (owed: string): string => `${owed} of ${formatMoney(loans.maxDebt)}`,
  loanCount: (n: number): string => `${formatCount(n)} of ${formatCount(loans.maxCount)}`,
  loansHeading: 'Loans being repaid',
  loanColumns: { taken: 'Taken', principal: 'Amount', owed: 'Owed', left: 'Months left', payment: 'Payment' },
  rate: 'Interest',
  rateValue: `${percent(loans.annualRateBp)} a year`,
  schedule: 'Repayment schedule',
  scheduleAll: 'Repayment schedule, all loans',
  scheduleOffer: 'Repayment schedule of the new loan',
  scheduleMonth: 'Month',
  scheduleInterest: 'Interest',
  schedulePrincipal: 'Principal',
  schedulePayment: 'Payment',
  scheduleOwed: 'Owed after',

  // Ordinances (GAME_DESIGN proto-3 §6, P3-13).
  ordinancesTitle: 'Ordinances',
  ordinancesIntro:
    'An ordinance costs once to enact and once to repeal, and every month while it is in force: its monthly price and its effect count at the end of each month. None can be enacted in a city’s first month.',
  ordinancesSummary: (inForce: number, monthly: string): string =>
    inForce === 0 ? 'None in force' : `${formatCount(inForce)} in force, ${monthly} a month`,
  ordinanceIncome: (income: string): string => `bringing ${income} a month`,
  enact: 'Enact',
  repeal: 'Repeal',
  enactFor: (name: string, cost: string): string => `Enact ${name} for ${cost}`,
  repealFor: (name: string, cost: string): string => `Repeal ${name} for ${cost}`,
  inForce: 'In force',
  available: 'Available',
  onceCost: (enact: string, repeal: string): string => `${enact} to enact, ${repeal} to repeal`,
  monthlyCost: (money: string): string => `${money} a month now`,
  lineChange: (change: string): string => `this month's line ${change}`,
  lineChangeHint: 'How this month’s Ordinances line changes: the line is rounded once, so this is the honest change of the bill',
  incomeOf: (money: string): string => `brings ${money} a month`,

  // Forecast.
  forecastTitle: 'Conditional 12-month forecast',
  forecastDisclaimer: 'Not a prediction: the city as it is today, carried forward. It assumes:',
  assumptions,
  forecastChart: 'Funds at the end of each month',
  forecastMonth: 'Month',
  forecastTaxes: 'Income',
  forecastUpkeep: 'Upkeep + interest',
  forecastInterest: 'of it interest',
  forecastPrincipal: 'Repayment',
  forecastFunds: 'Funds at end',
  belowZero: 'below zero',

  // History.
  historyTitle: (n: number): string => `Closed months (${formatCount(n)} of up to ${BALANCE.finance.historyMonths})`,
  operatingChart: 'Operating result',
  historyMonth: 'Month',
  historyTaxes: 'Income',
  historyUpkeep: 'Upkeep',
  historyNet: 'Operating',
  historyCapital: 'Building',
  historyLoan: 'Loan in / out',
  historyFunds: 'Funds',
};

export const servicesTexts = {
  title: 'City services',
  intro: 'Coverage is weighted by need, not by buildings.',
  build: 'Build',
  showMap: 'Show map',
  showMapHint: 'Show the map of what each building gets beside this panel',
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
  /** A reason of `service` (police and fire have their own words, P3-05, P3-06). */
  unservedOf: (service: ServiceKind, r: UnservedReason): string => ownUnserved[service]?.[r] ?? unserved[r],
  unservedHintOf: (service: ServiceKind, r: UnservedReason): string => ownUnservedHints[service]?.[r] ?? unservedHints[r],
  allServed: 'Everyone in need is served',
  unitNames: capacityUnits,
  servedUnits,
  /** Schools and health (P3-07): places for the users of the working buildings, 5 when everyone has one. */
  grade: 'Grade',
  gradeOf: gradeText,
  gradeHint: (service: ServiceKind): string =>
    `Places of the working ${serviceBuildings[service][1]} (at their funding) for the ${servedUnits[service]} within their reach: 5 when there is a place for everyone. Below 5 they may go on strike; at 4 a strike ends`,

  wasteTitle: 'Waste',
  generation: 'Made a month',
  /** P3-09: what recycling keeps from being made now. */
  recycledNow: (n: string): string => `${n} fewer thanks to recycling`,
  handling: 'Can take a month',
  recycling: 'Recycling',
  /** P3-09: the share of the city's waste the working centres take off (SC4: 20 % for up to 25 000 residents a centre). */
  recyclingShare: (share: number): string => `−${Math.round(share * 1000) / 10}% of the waste`,
  recyclingServes: (served: string, population: string): string => `serves ${served} of ${population} residents`,
  incineration: 'Burning',
  /** P3-09: power the waste-to-energy plants give this month from last month's burning. */
  powerNow: (mwh: string): string => `${mwh} MWh this month`,
  intake: 'Landfill intake',
  plants: (n: number, one: string, many: string): string => plural(n, one, many),
  recyclingCenters: ['recycling center', 'recycling centers'] as [string, string],
  wasteToEnergy: ['waste-to-energy plant', 'waste-to-energy plants'] as [string, string],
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
  flowRecycled: 'not made (recycling)',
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
  liftCap: (cap: { R: number; C: number }, neglected = false): string =>
    `All parks together add at most +${cap.R} to a home lot and +${cap.C} to a shop lot, scaled by funding${neglected ? '; below 60% they look run down' : ''}`,
};


/** The building window's funding (P3-13, GAME_DESIGN proto-3 §3, §16): one building's own funding. */
export const buildingFundingTexts = {
  title: 'Funding',
  staff: (service: ServiceKind | null): string => (service === 'education' || service === 'health' ? 'Staff' : 'Funding'),
  staffHint: (service: ServiceKind | null): string =>
    service === 'education'
      ? 'Teachers: the places of the school (half at 50%, +10% at 120%)'
      : service === 'health'
        ? 'Doctors and nurses: the places of the building (half at 50%, +10% at 120%)'
        : service === 'police' || service === 'fire'
          ? 'Strength and radius of its field (half at 50%, +10% at 120%)'
          : 'Its output (half at 50%; above 100% no more)',
  fleet: (service: ServiceKind | null): string => (service === 'health' ? 'Ambulances' : 'School buses'),
  fleetHint: (service: ServiceKind | null): string =>
    `How far ${service === 'health' ? 'ambulances' : 'school buses'} go: the radius it takes ${service === 'health' ? 'patients' : 'pupils'} from (half at 50%, +10% at 120%)`,
  /** A slider's accessible name: "Clinic: staff funding"; a building with one slider, just "Wind turbine: funding". */
  slider: (name: string, part: string): string => (part.toLowerCase() === 'funding' ? `${name}: funding` : `${name}: ${part.toLowerCase()} funding`),
  upkeep: 'Upkeep',
  /** What it gives at its funding, by role. */
  gives: (kind: PlaceableKind, service: ServiceKind | null): string =>
    service === 'police' || service === 'fire' ? 'Strength'
    : service ? 'Places'
    : kind === 'waste_to_energy' ? 'Burns'
    : 'Output',
  givesValue: (kind: PlaceableKind, service: ServiceKind | null, capacity: number, radius: number | null): string => {
    const r = radius === null ? '' : `, ${radius.toLocaleString('en-US', { maximumFractionDigits: 1 })} tiles`;
    if (service === 'police' || service === 'fire') return `${formatCount(capacity)} at its centre${r}`;
    if (service) return `${formatCount(capacity)} ${capacityUnits[service]}${r}`;
    if (kind === 'waste_to_energy') return `up to ${formatCount(capacity)} units a month`;
    return `${formatCount(capacity)} MWh a month`;
  },
  department: (department: string, level: number): string =>
    `The ${department} slider of the budget (now ${formatCount(level)}%) sets every building of the department again`,
  /**
   * Power and waste plants with their own funding (P4-09 playtest): the risks go by the department's own level, not by
   * the mean the slider shows — said only when the two differ.
   */
  departmentRisks: (department: Department, own: number): string =>
    `${department === 'power' ? 'Power line sparks and strikes go' : department === 'water' ? 'Pipe bursts and strikes go' : 'Strikes go'} by the department's own level, ${formatCount(own)}%, not by plant funding`,
  strike: (service: string, until: string): string =>
    `${service} on strike until ${until}: every building of it works at ${Math.round(BALANCE.strikes.efficiency * 100)}%`,
  plantNote: 'A power plant keeps its own funding; it is paid from the Power plants line',
  hint: '0% stops it and costs nothing; above 100% adds a little for the full price.',
  /** Power plants (AP-17): the output never rises above its 100 % value. */
  plantHint: '0% stops it and costs nothing; above 100% it costs more but gives no more power.',
};
