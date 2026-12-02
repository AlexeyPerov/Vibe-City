// Command handler registry. Gameplay tasks add their handler group at the bottom (one line each).

import type { SimEvent, WorldChange } from '../events.ts';
import type { GameState } from '../state.ts';
import { bulldoze } from './cmd-bulldoze.ts';
import { setCityName, setTaxRate } from './cmd-city.ts';
import { debugSetWear, debugSpawnBuilding } from './cmd-debug.ts';
import { setZoneDensity } from './cmd-density.ts';
import { setBuildingFunding, setFunding, takeLoan } from './cmd-finance.ts';
import { zoneLandfill } from './cmd-landfill.ts';
import { buildPipe, buildPowerLine, removePipes } from './cmd-networks.ts';
import { enactOrdinance, repealOrdinance } from './cmd-ordinances.ts';
import { placeBuilding } from './cmd-place.ts';
import { buildRoad } from './cmd-roads.ts';
import { undo } from './cmd-undo.ts';
import { dezone, zone } from './cmd-zones.ts';
import type { Command, CommandOf, CommandType, ValidationResult } from './commands.ts';

/** Collects what applying commands changed; shared by a whole tick. */
export interface ApplyContext {
  changes: WorldChange;
  events: SimEvent[];
}

export interface CommandHandler<C extends Command = Command> {
  /** Pure check: never mutates `state`. Funds are checked centrally by `validateCommand`. */
  validate(state: GameState, cmd: C): ValidationResult;
  /** Mutates `state` for a validated command and records changes. Cost is charged by `applyCommand`. */
  apply(state: GameState, cmd: C, validation: ValidationResult, ctx: ApplyContext): void;
  /** Debug commands: the session accepts them only with `devCommands: true`. */
  devOnly?: boolean;
}

const handlers = new Map<CommandType, CommandHandler>();

export function registerCommand<T extends CommandType>(type: T, handler: CommandHandler<CommandOf<T>>): void {
  const existing = handlers.get(type);
  if (existing && existing !== handler) {
    throw new Error(`Command "${type}" already has a different handler`);
  }
  // Safe: the registry only ever looks up a handler by its own command's type.
  handlers.set(type, handler as unknown as CommandHandler);
}

export function getCommandHandler(type: CommandType): CommandHandler | undefined {
  return handlers.get(type);
}

registerCommand('setTaxRate', setTaxRate);
registerCommand('setCityName', setCityName);
registerCommand('buildRoad', buildRoad);
registerCommand('zone', zone);
registerCommand('dezone', dezone);
registerCommand('bulldoze', bulldoze);
registerCommand('placeBuilding', placeBuilding);
registerCommand('debugSpawnBuilding', debugSpawnBuilding);
registerCommand('setZoneDensity', setZoneDensity);
registerCommand('setFunding', setFunding);
registerCommand('setBuildingFunding', setBuildingFunding);
registerCommand('takeLoan', takeLoan);
registerCommand('enactOrdinance', enactOrdinance);
registerCommand('repealOrdinance', repealOrdinance);
registerCommand('zoneLandfill', zoneLandfill);
registerCommand('undo', undo);
registerCommand('buildPowerLine', buildPowerLine);
registerCommand('buildPipe', buildPipe);
registerCommand('removePipes', removePipes);
registerCommand('debugSetWear', debugSetWear);
