// Notification texts by key (GAME_DESIGN §11). Params are those listed at `NOTIFICATIONS`
// (src/core/sim/notifications.ts); a missing param degrades the text instead of breaking it. The alerts
// of the session about changes of the city (P2-11, game/city-alerts.ts) are in diagnostics.ts.

import type { NotificationKey, NotificationParams } from '../../core/sim/notifications.ts';
import { formatCount, formatMoney } from '../format.ts';

export interface NotificationText {
  title: string;
  body: string;
}

const num = (p: NotificationParams, key: string): number => {
  const v = Number(p[key]);
  return Number.isFinite(v) ? v : 0;
};
const str = (p: NotificationParams, key: string): string => String(p[key] ?? '');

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
    body: `${formatCount(num(p, 'count'))} lots and buildings are ready to grow but have no power. Build a power plant by a connected road.`,
  }),
  water_needed: (p) => ({
    title: 'Buildings need water',
    body: `${formatCount(num(p, 'count'))} buildings are ready to grow but have no water. Build a water pump.`,
  }),
  power_shortage: (p) => ({
    title: 'No power',
    body: `Buildings need ${formatCount(num(p, 'demand'))} MWh a month and no power plant supplies any. Build one by a connected road.`,
  }),
  rolling_blackout: (p) => ({
    title: 'Rolling blackout',
    body:
      `Buildings need ${formatCount(num(p, 'demand'))} MWh a month, plants make ${formatCount(num(p, 'supply'))}: ` +
      `${formatCount(num(p, 'buildings'))} buildings are dark this month, another part of the city next month. Build more power.`,
  }),
  water_shortage: (p) => ({
    title: 'Water shortage',
    body: `Buildings need ${formatCount(num(p, 'demand'))} m³ of water a month, pumps supply ${formatCount(num(p, 'supply'))}. The farthest go dry.`,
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
};
