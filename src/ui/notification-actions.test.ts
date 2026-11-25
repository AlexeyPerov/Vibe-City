import { describe, expect, it } from 'vitest';
import { NOTIFICATIONS } from '../core/sim/notifications.ts';
import { ALERTS } from '../game/city-alerts.ts';
import type { UiNotification } from '../game/ui-snapshot.ts';
import { notificationFix, sameCause } from './notification-actions.ts';

const n = (key: UiNotification['key'], params: UiNotification['params'] = {}): Pick<UiNotification, 'key' | 'params'> => ({ key, params });

describe('sameCause', () => {
  it('a newer notice of the same cause replaces the older one, whatever its numbers', () => {
    expect(sameCause(n('street_waste', { cause: 'waste_no_handling', buildings: 4 }), n('street_waste', { cause: 'waste_no_handling', buildings: 10 }))).toBe(true);
    expect(sameCause(n('deficit_streak', { months: 3 }), n('deficit_streak', { months: 9 }))).toBe(true);
    expect(sameCause(n('milestone_population', { population: 100 }), n('milestone_population', { population: 500 }))).toBe(true);
  });

  it('another subject or key is another cause; fires are separate events', () => {
    expect(sameCause(n('service_overloaded', { service: 'police' }), n('service_overloaded', { service: 'fire' }))).toBe(false);
    expect(sameCause(n('facilities_stopped', { reason: 'no_power' }), n('facilities_stopped', { reason: 'no_water' }))).toBe(false);
    expect(sameCause(n('street_waste', { cause: 'waste_unfunded' }), n('street_waste', { cause: 'waste_capacity' }))).toBe(false);
    expect(sameCause(n('high_risk', { risk: 'crime' }), n('high_risk', { risk: 'fire' }))).toBe(false);
    expect(sameCause(n('first_building', { zone: 'R' }), n('first_building', { zone: 'C' }))).toBe(false);
    expect(sameCause(n('power_needed'), n('water_needed'))).toBe(false);
    expect(sameCause(n('fire_damaged', { kind: 'R' }), n('fire_damaged', { kind: 'R' }))).toBe(false);
    expect(sameCause(n('loan_repaid', { count: 1 }), n('loan_repaid', { count: 1 }))).toBe(false);
  });

  it('phases of one cause are one toast (P3-14): a strike and its end, the power hint and the blackout, hotspots', () => {
    expect(sameCause(n('strike_started', { service: 'police', months: 18 }), n('strike_ended', { service: 'police', reason: 'recovered' }))).toBe(true);
    expect(sameCause(n('strike_started', { service: 'police' }), n('strike_ended', { service: 'fire' }))).toBe(false);
    expect(sameCause(n('strike_started', { service: 'police' }), n('strike_started', { service: 'health' }))).toBe(false);
    // Before P3-14 the power hint and a missing plant were two toasts of one cause (not enough power).
    expect(sameCause(n('power_needed'), n('power_shortage'))).toBe(true);
    expect(sameCause(n('power_needed', { count: 5 }), n('rolling_blackout', { buildings: 40 }))).toBe(true);
    expect(sameCause(n('water_needed'), n('water_shortage'))).toBe(true);
    expect(sameCause(n('fire_hotspot'), n('hotspot_appeared', { hotspots: 1 }))).toBe(true);
    expect(sameCause(n('rolling_blackout'), n('hotspot_appeared'))).toBe(false);
  });
});

describe('notificationFix', () => {
  it('money opens the budget, a coming deficit its forecast, unfunded buildings the funding tab', () => {
    expect(notificationFix(n('deficit_streak', { months: 3 }))).toMatchObject({ kind: 'budget', tab: 'overview', label: 'Open the budget' });
    expect(notificationFix(n('forecast_deficit'))).toMatchObject({ kind: 'budget', tab: 'forecast' });
    expect(notificationFix(n('facilities_stopped', { reason: 'unfunded' }))).toMatchObject({ kind: 'budget', tab: 'funding' });
    expect(notificationFix(n('street_waste', { cause: 'waste_unfunded' }))).toMatchObject({ kind: 'budget', tab: 'funding' });
  });

  it('a missing thing picks its build tool with the map that shows it', () => {
    expect(notificationFix(n('no_access'))).toEqual({ kind: 'tool', tool: 'road', map: 'access', label: 'Build a road' });
    expect(notificationFix(n('power_needed'))).toMatchObject({ tool: 'place-coal_plant', map: 'power' });
    expect(notificationFix(n('water_shortage'))).toMatchObject({ tool: 'place-water_pump', map: 'water' });
    expect(notificationFix(n('service_overloaded', { service: 'education' }))).toMatchObject({ tool: 'place-primary_school', map: 'education', label: 'Build a primary school' });
    expect(notificationFix(n('facilities_stopped', { reason: 'no_water' }))).toMatchObject({ tool: 'place-water_pump' });
    expect(notificationFix(n('street_waste', { cause: 'waste_no_handling' }))).toMatchObject({ tool: 'landfill', map: 'waste', label: 'Zone a landfill' });
    expect(notificationFix(n('high_risk', { risk: 'fire' }))).toMatchObject({ tool: 'place-fire_station', map: 'fire' });
    expect(notificationFix(n('high_risk', { risk: 'crime' }))).toMatchObject({ tool: 'place-police_station', map: 'police' });
    expect(notificationFix(n('fire_damaged', { kind: 'R' }))).toMatchObject({ tool: 'bulldoze', map: null });
    // P3-11: a hotspot wants fire cover; a strike over funding the funding tab, one over places more of them.
    // P3-14: a hotspot opens the fire map on its hazard view.
    expect(notificationFix(n('fire_hotspot', { hotspots: 1 }))).toMatchObject({ tool: 'place-fire_station', map: 'fire', view: 'hazard' });
    expect(notificationFix(n('hotspot_appeared', { hotspots: 1 }))).toEqual({ kind: 'tool', tool: 'place-fire_station', map: 'fire', view: 'hazard', label: 'Build a fire station' });
    expect(notificationFix(n('rolling_blackout', { buildings: 40 }))).toMatchObject({ tool: 'place-coal_plant', map: 'power' });
    expect(notificationFix(n('strike_started', { service: 'fire' }))).toMatchObject({ kind: 'budget', tab: 'funding', label: 'Open funding' });
    expect(notificationFix(n('strike_started', { service: 'education' }))).toMatchObject({ tool: 'place-primary_school', map: 'education' });
    // A deficit the loans make: the loans tab, with the payments and when they end.
    expect(notificationFix(n('forecast_deficit', { month: 4, loans: 2 }))).toMatchObject({ kind: 'budget', tab: 'loan', label: 'Open the loans' });
    expect(notificationFix(n('strike_started', { service: 'police' }))).toMatchObject({ kind: 'budget', tab: 'funding' });
    expect(notificationFix(n('strike_started', { service: 'health' }))).toMatchObject({ tool: 'place-clinic' });
    expect(notificationFix(n('strike_ended', { service: 'police' }))).toBeNull();
    expect(notificationFix(n('loan_repaid', { count: 1 }))).toBeNull();
  });

  it('news asks for nothing, and every key has an answer (a fix or none) without throwing', () => {
    expect(notificationFix(n('milestone_population', { population: 100 }))).toBeNull();
    expect(notificationFix(n('recovered', { items: 'street_waste' }))).toBeNull();
    expect(notificationFix(n('service_overloaded', { service: 'nobody' }))).toBeNull();
    for (const key of [...Object.keys(NOTIFICATIONS), ...Object.keys(ALERTS)] as UiNotification['key'][]) {
      const fix = notificationFix(n(key));
      if (fix) expect(fix.label.length).toBeGreaterThan(0);
    }
  });
});
