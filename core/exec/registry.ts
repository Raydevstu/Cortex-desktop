import type { AnyRealAction } from './contract';
import { fsActions } from './actions-fs';
import { processActions } from './actions-process';
import { startupActions } from './actions-startup';
import { browserActions } from './actions-browser';

/**
 * Action registry (Sprint 2).
 *
 * The ONLY actions the executor will ever run. Unknown types are refused
 * before validation. Registering an action is a security decision: each
 * entry here is a real OS capability handed to the assistant layer.
 */

const registry = new Map<string, AnyRealAction>();

function register(actions: AnyRealAction[]): void {
  for (const action of actions) {
    if (registry.has(action.type)) {
      throw new Error(`duplicate action type registered: ${action.type}`);
    }
    registry.set(action.type, action);
  }
}

register(fsActions);
register(processActions);
register(startupActions);
register(browserActions);

export function getAction(type: string): AnyRealAction | null {
  return registry.get(type) ?? null;
}

export function listActions(): Array<{ type: string; riskTier: number; hasUndo: boolean }> {
  return [...registry.values()].map((a) => ({
    type: a.type,
    riskTier: a.riskTier,
    hasUndo: typeof a.undo === 'function',
  }));
}
