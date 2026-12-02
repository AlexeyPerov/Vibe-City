// Notification texts by key (GAME_DESIGN §11). Params are those listed at `NOTIFICATIONS`
// (src/core/sim/notifications.ts); a missing param degrades the text instead of breaking it. The alerts
// of the session about changes of the city (P2-11, game/city-alerts.ts) are in diagnostics.ts.

import { BALANCE } from '../../core/config/balance.ts';
import type { NotificationKey, NotificationParams } from '../../core/sim/notifications.ts';
import { isPlaceableKind } from '../../core/types.ts';
import { formatCount, formatMoney } from '../format.ts';
import { kindTitle } from './kinds.ts';

export interface NotificationText {
  title: string;
  body: string;
}

const num = (p: NotificationParams, key: string): number => {
  const v = Number(p[key]);
  return Number.isFinite(v) ? v : 0;
};
const str = (p: NotificationParams, key: string): string => String(p[key] ?? '');

/** Departments that strike (P3-02), as the budget names them. */
const DEPARTMENTS: Record<string, string> = {
  police: 'Police',
  fire: 'Firefighters',
  education: 'Teachers',
  health: 'Health workers',
  power: 'Power workers',
  water: 'Water workers',
  waste: 'Waste collectors',
};
const department = (p: NotificationParams): string => DEPARTMENTS[str(p, 'service')] ?? 'A department';
const STRIKE_CAUSE: Record<string, string> = {
  police: `Police funding under 100%`,
  fire: `Fire funding under 100%`,
  education: 'Schools short of places',
  health: 'Clinics short of places',
  power: `Power funding under 100%`,
  water: `Water funding under 100%`,
  waste: `Waste funding under 100%`,
};
const STRIKE_END: Record<string, string> = {
  recovered: 'the cause is gone',
  expired: 'the strike ran its course',
  no_buildings: 'no building of the department is left',
};

/** "Coal power plant" of a `kind` param, a neutral word for anything else. */
const plant = (p: NotificationParams): string => {
  const kind = str(p, 'kind');
  return isPlaceableKind(kind) ? kindTitle(kind) : 'A utility';
};

const firstBuilding: Record<string, NotificationText> = {
  R: { title: 'First homes', body: 'Families are moving in: the first houses are going up.' },
  C: { title: 'First shops', body: 'The first shops are opening in the commercial zone.' },
  I: { title: 'First workshops', body: 'Industry has arrived: the first workshops are being built.' },
};

export const notificationTexts: Record<NotificationKey, (p: NotificationParams) => NotificationText> = {
  milestone_population: (p) => ({
    title: `${formatCount(num(p, 'population'))} residents`,
    body: 'Your city has reached a new population milestone.',
  }),
  first_building: (p) =>
    firstBuilding[str(p, 'zone')] ?? { title: 'First building', body: 'The first building is going up.' },
  funds_low: (p) => ({
    title: 'Funds are running low',
    body: `Only ${formatMoney(num(p, 'funds'))} left. Raise taxes or cut upkeep.`,
  }),
  funds_negative: (p) => ({
    title: 'The city is in debt',
    body: `Funds: ${formatMoney(num(p, 'funds'))}. Nothing can be built until the balance is positive again.`,
  }),
  deficit_streak: (p) => ({
    title: 'Budget deficit',
    body: `Expenses have exceeded income for ${formatCount(num(p, 'months'))} months in a row.`,
  }),
  power_needed: (p) => ({
    title: 'Buildings need power',
    body: `${formatCount(num(p, 'count'))} lots and buildings are ready to grow but have no power. Connect them to a power plant with a power line, or build one.`,
  }),
  water_needed: (p) => ({
    title: 'Buildings need water',
    body: `${formatCount(num(p, 'count'))} buildings are ready to grow but have no water. Build a water pump.`,
  }),
  power_shortage: (p) => ({
    title: 'No power',
    body:
      `${formatCount(num(p, 'buildings'))} buildings needing ${formatCount(num(p, 'demand'))} MWh a month are in ` +
      `${num(p, 'grids') === 1 ? 'a power grid' : `${formatCount(num(p, 'grids'))} power grids`} without a working plant. ` +
      `Draw a power line from a plant to them (power jumps ${BALANCE.networks.powerLine.reach} tiles; roads carry none), or build one there.`,
  }),
  rolling_blackout: (p) => ({
    title: 'Rolling blackout',
    body:
      `Buildings need ${formatCount(num(p, 'demand'))} MWh a month, plants make ${formatCount(num(p, 'supply'))}: ` +
      `${formatCount(num(p, 'buildings'))} buildings are dark this month, another part of the grid next month. Build more power or connect another plant.`,
  }),
  water_shortage: (p) => ({
    title: 'Water shortage',
    body:
      num(p, 'supply') > 0
        ? `Buildings need ${formatCount(num(p, 'demand'))} m³ of water a month, pumps supply ${formatCount(num(p, 'supply'))}: the farthest from the pipes go dry. Build another pump on the pipes.`
        : `Buildings on ${num(p, 'networks') === 1 ? 'a pipe network' : `${formatCount(num(p, 'networks'))} pipe networks`} need ${formatCount(num(p, 'demand'))} m³ a month and no working pump feeds them. Join the pipes to a pump.`,
  }),
  no_access: (p) => ({
    title: 'Zones without roads',
    body: `${formatCount(num(p, 'count'))} zoned tiles have no road connected to the highway within reach.`,
  }),
  high_unemployment: (p) => ({
    title: 'High unemployment',
    body: `${formatCount(num(p, 'percent'))}% of workers have no job. Zone more commercial or industrial land.`,
  }),
  worker_shortage: (p) => ({
    title: 'Not enough workers',
    body: `Only ${formatCount(num(p, 'percent'))}% of jobs are filled. Zone more housing.`,
  }),
  high_taxes: (p) => ({
    title: 'Taxes are high',
    body: `${str(p, 'zones')} taxed at up to ${formatCount(num(p, 'rate'))}%: growth is slowing down.`,
  }),
  buildings_abandoned: (p) => ({
    title: 'Buildings abandoned',
    body: `${formatCount(num(p, 'count'))} buildings were abandoned this month. Check demand and services.`,
  }),
  strike_started: (p) => ({
    title: `${department(p)} on strike`,
    body:
      `${STRIKE_CAUSE[str(p, 'service')] ?? 'Underfunding'}: they work at ${Math.round(BALANCE.strikes.efficiency * 100)}% ` +
      `for up to ${formatCount(num(p, 'months'))} months, or until the cause is fixed.`,
  }),
  strike_ended: (p) => ({
    title: `${department(p)} back at work`,
    body: `The strike is over: ${STRIKE_END[str(p, 'reason')] ?? 'it ended'}.`,
  }),
  fire_hotspot: (p) => ({
    title: 'Fire hotspot',
    body:
      `${formatCount(num(p, 'tiles'))} tiles of flammable buildings stand close together: a fire may break out there ` +
      `(${formatCount(num(p, 'chance'))}% a month)${num(p, 'hotspots') > 1 ? `, and in ${formatCount(num(p, 'hotspots') - 1)} more hotspots` : ''}. Keep it in a fire station's reach.`,
  }),
  loan_repaid: (p) =>
    num(p, 'count') > 1
      ? { title: 'Loans repaid', body: `${formatCount(num(p, 'count'))} loans (${formatMoney(num(p, 'amount'))}) are paid off.` }
      : { title: 'Loan repaid', body: `The loan of ${formatMoney(num(p, 'amount'))} is paid off; a new one can be taken.` },
  plant_exploded: (p) => ({
    title: `${plant(p)} exploded`,
    body: 'It reached the end of its life. Its grid lost its power: bulldoze the ruin and build a new plant.',
  }),
  utility_worn_out: (p) => ({
    title: `${plant(p)} worn out`,
    body: 'It reached the end of its life and stopped. Bulldoze it and build a new one.',
  }),
  power_line_spark: (p) => ({
    title: num(p, 'sparks') > 1 ? `${formatCount(num(p, 'sparks'))} power lines sparked` : 'A power line sparked',
    body:
      (str(p, 'outcome') === 'damaged'
        ? 'It set fire to a building next to it, and the building burnt out. '
        : str(p, 'outcome') === 'extinguished'
          ? 'It set fire to a building next to it; the firefighters put it out. '
          : '') + `Power funding is ${formatCount(num(p, 'funding'))}%: below 50% the lines spark. Raise it in the Budget.`,
  }),
  pipe_burst: (p) => ({
    title: num(p, 'tiles') > 1 ? `${formatCount(num(p, 'tiles'))} water pipes burst` : 'A water pipe burst',
    body:
      (num(p, 'wrecked') > 0 ? `A sinkhole wrecked ${formatCount(num(p, 'wrecked'))} ${num(p, 'wrecked') === 1 ? 'building' : 'buildings'} around it. ` : '') +
      `Water funding is ${formatCount(num(p, 'funding'))}%: below 50% pipes burst and the bursts spread; above 90% the crews repair them.`,
  }),
  pipes_repaired: (p) => ({
    title: 'Pipes repaired',
    body: `Water funding above 90%: ${formatCount(num(p, 'tiles'))} broken pipe ${num(p, 'tiles') === 1 ? 'tile is' : 'tiles are'} whole again.`,
  }),
  utility_aging: (p) => ({
    title: `${plant(p)} at ${formatCount(num(p, 'condition'))}% condition`,
    body: 'It gives less and costs more as it ages. Plan its replacement; less load and more funding slow the wear.',
  }),
};
