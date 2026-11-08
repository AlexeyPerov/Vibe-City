// UI strings (D-09: English UI). Sections per feature; T13 adds HUD, budget and notifications.

import type { IssueCode } from '../../core/rules/commands.ts';
import type { ToolId } from '../../game/tools/types.ts';
import { formatCount } from '../format.ts';

const toolNames: Record<ToolId, string> = {
  inspect: 'Inspect',
  road: 'Road',
  'zone-r': 'Residential zone',
  'zone-c': 'Commercial zone',
  'zone-i': 'Industrial zone',
  dezone: 'Dezone',
  bulldoze: 'Bulldoze',
  'place-power': 'Power plant',
  'place-water': 'Water pump',
};

/** Why a tool action cannot (fully) happen, by validation issue code. */
const issues: Record<IssueCode, string> = {
  insufficient_funds: 'Not enough money',
  occupied: 'A building is in the way: bulldoze it first',
  out_of_bounds: 'Outside the map',
  highway_protected: 'The highway cannot be demolished',
  on_road: 'Zones cannot go on roads',
  same_zone: 'Already zoned',
  nothing_to_do: 'Nothing to change',
  invalid_value: 'Cannot do that here',
  unknown_command: 'Unknown action',
  not_implemented: 'Not available yet',
  dev_only: 'Debug builds only',
};

export const en = {
  tools: {
    names: toolNames,
    issues,
    tiles: (n: number): string => (n === 1 ? '1 tile' : `${formatCount(n)} tiles`),
  },
} as const;
