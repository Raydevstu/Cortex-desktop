import type { RiskTier } from '@/core/exec/contract';

/**
 * Cloud deployment profile (public demo / ZCode Sites).
 *
 * The desktop build runs with full OS access; the cloud build runs on a
 * shared, recycled container that is NOT the operator's machine. Executing
 * tier >= 2 actions there would be both meaningless (wrong machine) and
 * dangerous (shared blast radius), so the cloud profile hard-disables them:
 *
 * - executeAction() refuses any action with riskTier >= 2 (T2/T3/T4), even
 *   with a valid approval token. planOnly dry-runs remain available so the
 *   protocol is still demonstrable.
 * - The refusal is audited like any other policy refusal.
 * - GET /api/actions reports the profile so clients can display it.
 *
 * Enabled when CORTEX_PROFILE=cloud or CORTEX_CLOUD=1.
 */

export const CLOUD_MAX_RISK_TIER: RiskTier = 1;

export interface CloudProfileInfo {
  enabled: boolean;
  maxRiskTier: RiskTier;
}

export function isCloudProfile(): boolean {
  const profile = (process.env.CORTEX_PROFILE ?? '').trim().toLowerCase();
  const flag = (process.env.CORTEX_CLOUD ?? '').trim().toLowerCase();
  return profile === 'cloud' || flag === '1' || flag === 'true';
}

/** Resolved cloud profile (cached per process once env is stable). */
export function cloudProfile(): CloudProfileInfo {
  return {
    enabled: isCloudProfile(),
    maxRiskTier: CLOUD_MAX_RISK_TIER,
  };
}

/**
 * True when the given tier is blocked from EXECUTION by the cloud profile.
 * Dry-run plans are never blocked — showing a plan is read-only.
 */
export function isTierBlockedInCloud(tier: RiskTier): boolean {
  return isCloudProfile() && tier > CLOUD_MAX_RISK_TIER;
}
