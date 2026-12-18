import { z } from 'zod';
import type { CortexState } from './cortex-types';

export const STORAGE_SCHEMA_VERSION = 1;
export const STORAGE_KEY_V5 = 'cortexos_mission_control_state_v5';
export const LEGACY_STORAGE_KEY_V4 = 'cortexos_mission_control_state_v4';

const ImpactLevelSchema = z.enum(['High', 'Moderate', 'Low']);
const ProcessRiskTierSchema = z.enum(['Safe', 'Moderate', 'Critical']);
const EnergyImpactSchema = z.enum(['Low', 'Medium', 'High']);
const GoalModeSchema = z.enum([
  'Balanced',
  'Gaming Mode',
  'Maximize Battery',
  'Deep Focus',
]);
const ChildNodeStatusSchema = z.enum(['running', 'suspended', 'terminated']);
const TimelineMarkerCategorySchema = z.enum([
  'cpu_spike',
  'memory_leak',
  'app_launch',
  'system_update',
]);

const TelemetryPointSchema = z.object({
  label: z.string(),
  cpu: z.number().finite(),
  ram: z.number().finite(),
  gpu: z.number().finite(),
  disk: z.number().finite(),
  networkMbps: z.number().finite(),
});

const ProcessChildSchema = z.object({
  id: z.string(),
  name: z.string(),
  ramMb: z.number().finite(),
  cpuPct: z.number().finite(),
  role: z.string(),
  risk: ProcessRiskTierSchema,
  status: ChildNodeStatusSchema,
});

const ProcessEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  executable: z.string(),
  ramGb: z.number().finite(),
  cpuPct: z.number().finite(),
  diskIoMbps: z.number().finite(),
  networkMbps: z.number().finite(),
  startupEffectSec: z.number().finite(),
  energyImpact: EnergyImpactSchema,
  childrenCount: z.number().finite(),
  children: z.array(ProcessChildSchema),
  aiCause: z.string(),
  impact: ImpactLevelSchema,
  recommendation: z.string(),
  estimatedSavingsGb: z.number().finite(),
  estimatedCpuReliefPct: z.number().finite(),
  isLeakSuspected: z.boolean(),
  memoryTrendGb: z.array(z.number().finite()),
  optimized: z.boolean(),
});

const StorageNodeSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  sizeGb: z.number().finite(),
  color: z.string(),
  category: z.enum(['media', 'downloads', 'projects', 'cache', 'temp', 'system']),
});

const CleanupCandidateSchema = z.object({
  id: z.string(),
  label: z.string(),
  category: z.string(),
  path: z.string(),
  sizeGb: z.number().finite(),
  selected: z.boolean(),
  cleaned: z.boolean(),
  detail: z.string(),
  decisionConfidencePct: z.number().finite(),
});

const DuplicateGroupSchema = z.object({
  id: z.string(),
  originalName: z.string(),
  duplicateName: z.string(),
  location: z.string(),
  sizeMb: z.number().finite(),
  resolved: z.boolean(),
});

const DesktopFolderBucketSchema = z.object({
  id: z.string(),
  name: z.string(),
  targetPath: z.string(),
  fileCount: z.number().finite(),
  sizeGb: z.number().finite(),
  sampleFiles: z.array(z.string()),
});

const StartupAppSchema = z.object({
  id: z.string(),
  name: z.string(),
  publisher: z.string(),
  impact: ImpactLevelSchema,
  bootDelaySec: z.number().finite(),
  enabled: z.boolean(),
  recommendation: z.string(),
  decisionConfidencePct: z.number().finite(),
});

const AutomationRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  triggerMetric: z.enum(['ram', 'disk', 'cpu', 'leak']),
  conditionText: z.string(),
  thresholdValue: z.number().finite(),
  actionText: z.string(),
  actionType: z.enum(['optimize_ram', 'clean_temp', 'alert_user', 'isolate_leak']),
  enabled: z.boolean(),
  triggerCount: z.number().finite(),
  lastTriggered: z.string().optional(),
});

const SystemAlertSchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  severity: ImpactLevelSchema,
  timestamp: z.string(),
  resolved: z.boolean(),
  suggestedAction: z
    .object({
      label: z.string(),
      type: z.enum([
        'optimize_all',
        'optimize_process',
        'clean_storage',
        'organize_desktop',
        'disable_startup',
      ]),
      targetId: z.string().optional(),
    })
    .optional(),
});

const DetectionBookkeepingSchema = z.object({
  breachStreak: z.number().finite(),
  clearStreak: z.number().finite(),
  lastSeenIso: z.string(),
});

const IncidentReportSchema = z
  .object({
    id: z.string(),
    key: z.string().optional(),
    incidentCode: z.string(),
    title: z.string(),
    rootCause: z.string(),
    impactSummary: z.string(),
    severity: ImpactLevelSchema,
    duration: z.string(),
    timestamp: z.string(),
    startTime: z.string(),
    detectedIso: z.string().optional(),
    lastSeenIso: z.string().optional(),
    breachStreak: z.number().finite().optional(),
    clearStreak: z.number().finite().optional(),
    affectedProcesses: z.array(z.string()),
    frameId: z.string().optional(),
    autoResolved: z.boolean(),
    status: z.enum(['Resolved', 'Monitoring']),
  })
  .transform((raw) => {
    const primaryProc = raw.affectedProcesses[0] ?? 'system';
    const text = `${raw.title} ${raw.rootCause}`.toLowerCase();
    const inferredType =
      text.includes('leak') || text.includes('heap')
        ? 'memory_leak'
        : text.includes('cpu')
          ? 'cpu'
          : text.includes('disk')
            ? 'disk'
            : 'process_memory';
    const fallbackKey = `${inferredType}:${primaryProc}`;
    const fallbackIso =
      raw.detectedIso ?? raw.lastSeenIso ?? new Date(0).toISOString();
    return {
      ...raw,
      key: raw.key && raw.key.length > 0 ? raw.key : fallbackKey,
      detectedIso:
        raw.detectedIso && raw.detectedIso.length > 0
          ? raw.detectedIso
          : fallbackIso,
      lastSeenIso:
        raw.lastSeenIso && raw.lastSeenIso.length > 0
          ? raw.lastSeenIso
          : fallbackIso,
    };
  });

const ActivityEventSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  actor: z.enum(['Cortex AI', 'Rule Engine', 'Operator', 'Execution Bridge']),
  summary: z.string(),
  outcome: z.string(),
  // Old persisted entries predate provenance tagging: 'demo' is the safe
  // default (they were all produced by the demo engine).
  provenance: z.enum(['demo', 'estimated', 'real']).default('demo'),
});

const CorrelatedTimelineEventSchema = z.object({
  id: z.string(),
  label: z.string(),
  detail: z.string(),
  category: TimelineMarkerCategorySchema,
  severity: ImpactLevelSchema,
  timestampOffset: z.string(),
  processName: z.string().optional(),
});

const TimelineSnapshotSchema = z.object({
  id: z.string(),
  timeLabel: z.string(),
  timestampIso: z.string(),
  cpu: z.number().finite(),
  ram: z.number().finite(),
  ramUsedGb: z.number().finite(),
  gpu: z.number().finite(),
  diskPct: z.number().finite(),
  networkMbps: z.number().finite(),
  fps: z.number().finite(),
  cpuTempC: z.number().finite(),
  activeProcessCount: z.number().finite(),
  topProcessName: z.string(),
  topProcessRamGb: z.number().finite(),
  healthScore: z.number().finite(),
  note: z.string(),
  cause: z.string(),
  impactDuration: z.string(),
  affectedApps: z.array(z.string()),
  markers: z.array(TimelineMarkerCategorySchema),
  incidentCode: z.string().optional(),
  source: z.enum(['simulated', 'live']).default('simulated'),
  correlatedEvents: z.array(CorrelatedTimelineEventSchema),
});

const SystemMetricsSchema = z.object({
  cpuPct: z.number().finite(),
  cpuTempC: z.number().finite(),
  cpuFreqGhz: z.number().finite(),
  cpuPowerWatts: z.number().finite(),
  ramTotalGb: z.number().finite(),
  ramUsedGb: z.number().finite(),
  ramCachedGb: z.number().finite(),
  gpuPct: z.number().finite(),
  gpuVramUsedGb: z.number().finite(),
  gpuVramTotalGb: z.number().finite(),
  gpuTempC: z.number().finite(),
  fps: z.number().finite(),
  diskTotalGb: z.number().finite(),
  diskUsedGb: z.number().finite(),
  diskReadMbps: z.number().finite(),
  diskWriteMbps: z.number().finite(),
  ssdHealthPct: z.number().finite(),
  networkDownMbps: z.number().finite(),
  networkUpMbps: z.number().finite(),
});

export const CortexStateSchema: z.ZodType<CortexState> = z.object({
  activeGoal: GoalModeSchema,
  metrics: SystemMetricsSchema,
  timeSeries: z.object({
    '1m': z.array(TelemetryPointSchema),
    '15m': z.array(TelemetryPointSchema),
    '1h': z.array(TelemetryPointSchema),
    '24h': z.array(TelemetryPointSchema),
    '7d': z.array(TelemetryPointSchema),
  }),
  processes: z.array(ProcessEntrySchema),
  storageNodes: z.array(StorageNodeSchema),
  cleanupCandidates: z.array(CleanupCandidateSchema),
  duplicates: z.array(DuplicateGroupSchema),
  desktopOrganized: z.boolean(),
  desktopBuckets: z.array(DesktopFolderBucketSchema),
  startupApps: z.array(StartupAppSchema),
  automationRules: z.array(AutomationRuleSchema),
  alerts: z.array(SystemAlertSchema),
  incidents: z.array(IncidentReportSchema),
  detection: z.record(z.string(), DetectionBookkeepingSchema).default({}),
  activityLog: z.array(ActivityEventSchema),
  timelineSnapshots: z.array(TimelineSnapshotSchema),
  lastCaptureTs: z.number().finite().nullable().default(null),
});

export interface PersistedCortexEnvelope {
  schemaVersion: number;
  savedAtIso: string;
  state: CortexState;
}

const PersistedEnvelopeSchema = z.object({
  schemaVersion: z.literal(STORAGE_SCHEMA_VERSION),
  savedAtIso: z.string().min(1),
  state: CortexStateSchema,
});

export function createPersistedEnvelope(
  state: CortexState,
  savedAtIso = new Date().toISOString(),
): PersistedCortexEnvelope {
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    savedAtIso,
    state,
  };
}

export function serializePersistedEnvelope(
  state: CortexState,
  savedAtIso = new Date().toISOString(),
): string {
  return JSON.stringify(createPersistedEnvelope(state, savedAtIso));
}

export function parsePersistedState(
  rawJson: string | null,
): PersistedCortexEnvelope | null {
  if (!rawJson) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    console.warn('[CortexOS persistence] Corrupt JSON in persisted state:', err);
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    console.warn('[CortexOS persistence] Persisted payload is not a JSON object');
    return null;
  }

  if ('schemaVersion' in parsed) {
    const version = (parsed as { schemaVersion: unknown }).schemaVersion;
    if (version !== STORAGE_SCHEMA_VERSION) {
      console.warn(
        `[CortexOS persistence] Unsupported schemaVersion (${String(version)}); expected ${STORAGE_SCHEMA_VERSION}`,
      );
      return null;
    }

    const envelopeResult = PersistedEnvelopeSchema.safeParse(parsed);
    if (!envelopeResult.success) {
      console.warn(
        '[CortexOS persistence] Persisted envelope failed validation:',
        envelopeResult.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      );
      return null;
    }
    return envelopeResult.data;
  }

  // Legacy bare CortexState (v4 format)
  const legacyResult = CortexStateSchema.safeParse(parsed);
  if (!legacyResult.success) {
    console.warn(
      '[CortexOS persistence] Legacy v4 state failed validation:',
      legacyResult.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    );
    return null;
  }

  return createPersistedEnvelope(legacyResult.data);
}
