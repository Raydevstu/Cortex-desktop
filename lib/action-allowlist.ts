import type {
  CortexState,
  InvestigationOneClickAction,
  SystemAlert,
} from './cortex-types';

export const ACTION_TYPES = [
  'optimize_all',
  'optimize_process',
  'clean_storage',
  'organize_desktop',
  'disable_startup',
] as const;

export type AllowedActionType = (typeof ACTION_TYPES)[number];

type SystemAlertActionType = NonNullable<SystemAlert['suggestedAction']>['type'];

type AssertEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : never;

const _assertActionTypesEqual: AssertEqual<AllowedActionType, SystemAlertActionType> = true;
void _assertActionTypesEqual;

export type ActionValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

export function isAllowedActionType(value: unknown): value is AllowedActionType {
  return (
    typeof value === 'string' &&
    (ACTION_TYPES as readonly string[]).includes(value)
  );
}

export function validateAction(
  actionType: unknown,
  targetId: string | undefined,
  state: CortexState,
): ActionValidationResult {
  if (!isAllowedActionType(actionType)) {
    return {
      ok: false,
      reason: `Unrecognized action type: ${String(actionType)}`,
    };
  }

  switch (actionType) {
    case 'optimize_all':
    case 'organize_desktop':
      return { ok: true };

    case 'optimize_process': {
      if (!targetId || !state.processes.some((p) => p.id === targetId)) {
        return {
          ok: false,
          reason: `Unknown target process: ${String(targetId ?? 'missing')}`,
        };
      }
      return { ok: true };
    }

    case 'disable_startup': {
      if (!targetId || !state.startupApps.some((a) => a.id === targetId)) {
        return {
          ok: false,
          reason: `Unknown startup app: ${String(targetId ?? 'missing')}`,
        };
      }
      return { ok: true };
    }

    case 'clean_storage': {
      if (
        targetId !== undefined &&
        !state.cleanupCandidates.some((c) => c.id === targetId)
      ) {
        return {
          ok: false,
          reason: `Unknown cleanup candidate: ${targetId}`,
        };
      }
      return { ok: true };
    }
  }
}

export function validateInvestigationAction(
  action: InvestigationOneClickAction,
  state: CortexState,
): ActionValidationResult {
  if (action.actionType === 'resolve_incident') {
    if (
      !action.incidentId ||
      !state.incidents.some((inc) => inc.id === action.incidentId)
    ) {
      return {
        ok: false,
        reason: `Unknown incident: ${String(action.incidentId ?? 'missing')}`,
      };
    }
    return { ok: true };
  }

  return validateAction(action.actionType, action.targetId, state);
}

export function claimExecutedActionId(
  executedIds: readonly string[],
  actionId: string,
): { allowed: boolean; nextExecutedIds: string[] } {
  if (!actionId || executedIds.includes(actionId)) {
    return {
      allowed: false,
      nextExecutedIds: [...executedIds],
    };
  }
  return {
    allowed: true,
    nextExecutedIds: [...executedIds, actionId],
  };
}
