// English texts of the ordinances (GAME_DESIGN proto-3 §6, P3-04): our own names (DECISIONS proto-3 P3-D05;
// the SC4 prototype is named only in the balance comments), what each one does, the buildings some require
// and why one cannot be enacted now. The budget window's ordinance list (P3-13) reads them.

import { BALANCE } from '../../core/config/balance.ts';
import type { OrdinanceAvailability, OrdinanceRequirement } from '../../core/sim/ordinances.ts';
import type { OrdinanceId } from '../../core/types.ts';
import { formatMoney } from '../format.ts';
import { kindWithArticle } from './kinds.ts';

const names: Readonly<Record<OrdinanceId, string>> = {
  clean_air: 'Factory Smoke Limits',
  cpr_training: 'First Aid Courses',
  curfew: 'Teen Night Curfew',
  emission_checks: 'Vehicle Emission Checks',
  free_clinics: 'Free Clinic Days',
  gambling: 'Licensed Betting',
  landfill_gas: 'Methane Capture',
  neighborhood_watch: 'Street Watch Groups',
  paper_reduction: 'Less Paper',
  power_saving: 'Power Saving',
  smoke_detectors: 'Home Smoke Alarms',
  tire_recycling: 'Used Tire Collection',
  trash_presort: 'Trash Sorting',
  water_saving: 'Water Saving',
  youth_sports: 'Youth Sports Clubs',
};

/** What it does, one line; the numbers are the `BALANCE.ordinances` multipliers. */
const effects: Readonly<Record<OrdinanceId, string>> = {
  clean_air: 'Air pollution −10%; industry demand slightly lower',
  cpr_training: 'Health of residents +10%',
  curfew: 'Crime −5%',
  emission_checks: 'Air pollution −10%',
  free_clinics: 'Health of residents +10%; costs more as health funding grows',
  gambling: `Brings ${formatMoney(BALANCE.ordinances.gambling.income)} a month; crime +20%`,
  landfill_gas: 'Air pollution of recycling and waste-to-energy plants −3%',
  neighborhood_watch: 'Crime −5%',
  paper_reduction: 'Waste −10%; commercial demand slightly lower',
  power_saving: 'Power use −10%; industry demand slightly lower',
  smoke_detectors: 'Fire risk −5%',
  tire_recycling: 'Waste −3%',
  trash_presort: 'Waste −3%; costs more as recycling funding grows',
  water_saving: 'Water use −10%; industry demand slightly lower',
  youth_sports: 'Crime −5%; costs more as park funding grows',
};

/** A building an ordinance requires, as the object of "Needs …". */
const requirements: Readonly<Record<OrdinanceRequirement, string>> = {
  police: 'a police building',
  park: 'a park or plaza',
  landfill: 'a landfill',
  gas_plant: kindWithArticle('gas_plant'),
  recycling_center: kindWithArticle('recycling_center'),
};

function joinAnd(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export const ordinanceTexts = {
  names,
  effects,
  requirements,
  /** "Needs a landfill and a gas power plant". */
  needs: (missing: readonly OrdinanceRequirement[]): string => `Needs ${joinAnd(missing.map((r) => requirements[r]))}`,
  /** Why it cannot be enacted now, `null` when it can. */
  blocked: (a: Pick<OrdinanceAvailability, 'block' | 'missing'>): string | null => {
    switch (a.block) {
      case null:
        return null;
      case 'in_force':
        return 'Already in force';
      case 'first_month':
        return 'Ordinances open after the first month';
      case 'requires':
        return ordinanceTexts.needs(a.missing);
    }
  },
  /** One-off prices and the monthly price now. */
  price: (enact: number, repeal: number, monthly: number): string =>
    `${formatMoney(enact)} to enact, ${formatMoney(repeal)} to repeal, ${formatMoney(monthly)} a month`,
};
