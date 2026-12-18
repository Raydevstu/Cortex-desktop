export type NavSection =
  | 'command-center'
  | 'investigation'
  | 'performance'
  | 'processes'
  | 'storage'
  | 'desktop-ai'
  | 'startup-rules'
  | 'copilot'
  | 'alerts-reports';

export type TimeRange = '1m' | '15m' | '1h' | '24h' | '7d';

export type ImpactLevel = 'High' | 'Moderate' | 'Low';

export type ProcessRiskTier = 'Safe' | 'Moderate' | 'Critical';

export type EnergyImpact = 'Low' | 'Medium' | 'High';

export type GoalMode = 'Balanced' | 'Gaming Mode' | 'Maximize Battery' | 'Deep Focus';

export type HudMode = 'Minimal' | 'Compact' | 'Detailed' | 'Streamer';

export type DvrMode = 'LIVE' | 'PAUSED' | 'REPLAY' | 'BUFFERING';

export interface TelemetryPoint {
  label: string;
  cpu: number;
  ram: number;
  gpu: number;
  disk: number;
  networkMbps: number;
}

export type ChildNodeStatus = 'running' | 'suspended' | 'terminated';

export interface ProcessChild {
  id: string;
  name: string;
  ramMb: number;
  cpuPct: number;
  role: string;
  risk: ProcessRiskTier;
  status: ChildNodeStatus;
}

export interface ProcessEntry {
  id: string;
  name: string;
  executable: string;
  ramGb: number;
  cpuPct: number;
  diskIoMbps: number;
  networkMbps: number;
  startupEffectSec: number;
  energyImpact: EnergyImpact;
  childrenCount: number;
  children: ProcessChild[];
  aiCause: string;
  impact: ImpactLevel;
  recommendation: string;
  estimatedSavingsGb: number;
  estimatedCpuReliefPct: number;
  isLeakSuspected: boolean;
  memoryTrendGb: number[];
  optimized: boolean;
}

export interface ProcessRiskEvaluation {
  score: number;
  tier: ProcessRiskTier;
  energy: EnergyImpact;
  breakdown: {
    ramPts: number;
    cpuPts: number;
    diskPts: number;
    netPts: number;
    startupPts: number;
  };
}

export interface StorageNode {
  id: string;
  name: string;
  path: string;
  sizeGb: number;
  color: string;
  category: 'media' | 'downloads' | 'projects' | 'cache' | 'temp' | 'system';
}

export interface CleanupCandidate {
  id: string;
  label: string;
  category: string;
  path: string;
  sizeGb: number;
  selected: boolean;
  cleaned: boolean;
  detail: string;
  decisionConfidencePct: number;
}

export interface DuplicateGroup {
  id: string;
  originalName: string;
  duplicateName: string;
  location: string;
  sizeMb: number;
  resolved: boolean;
}

export interface DesktopFolderBucket {
  id: string;
  name: string;
  targetPath: string;
  fileCount: number;
  sizeGb: number;
  sampleFiles: string[];
}

export interface StartupApp {
  id: string;
  name: string;
  publisher: string;
  impact: ImpactLevel;
  bootDelaySec: number;
  enabled: boolean;
  recommendation: string;
  decisionConfidencePct: number;
}

export interface AutomationRule {
  id: string;
  name: string;
  triggerMetric: 'ram' | 'disk' | 'cpu' | 'leak';
  conditionText: string;
  thresholdValue: number;
  actionText: string;
  actionType: 'optimize_ram' | 'clean_temp' | 'alert_user' | 'isolate_leak';
  enabled: boolean;
  triggerCount: number;
  lastTriggered?: string;
}

export interface SystemAlert {
  id: string;
  title: string;
  detail: string;
  severity: ImpactLevel;
  timestamp: string;
  resolved: boolean;
  suggestedAction?: {
    label: string;
    type:
      | 'optimize_all'
      | 'optimize_process'
      | 'clean_storage'
      | 'organize_desktop'
      | 'disable_startup';
    targetId?: string;
  };
}

export interface DetectionBookkeeping {
  breachStreak: number;
  clearStreak: number;
  lastSeenIso: string;
}

export interface IncidentReport {
  id: string;
  key: string;
  incidentCode: string;
  title: string;
  rootCause: string;
  impactSummary: string;
  severity: ImpactLevel;
  duration: string;
  timestamp: string;
  startTime: string;
  detectedIso: string;
  lastSeenIso: string;
  breachStreak?: number;
  clearStreak?: number;
  affectedProcesses: string[];
  frameId?: string;
  autoResolved: boolean;
  status: 'Resolved' | 'Monitoring';
}

/**
 * Where an activity entry's claim comes from:
 * - 'demo'      — fabricated by the simulated demo engine (never real).
 * - 'estimated' — a detection/heuristic derived from real telemetry.
 * - 'real'      — an outcome of the REAL execution bridge (verified by the
 *                 OS-level postcondition, hash-chained in the audit log).
 */
export type ActivityProvenance = 'demo' | 'estimated' | 'real';

export interface ActivityEvent {
  id: string;
  timestamp: string;
  actor: 'Cortex AI' | 'Rule Engine' | 'Operator' | 'Execution Bridge';
  summary: string;
  outcome: string;
  provenance: ActivityProvenance;
}

export type TimelineMarkerCategory =
  | 'cpu_spike'
  | 'memory_leak'
  | 'app_launch'
  | 'system_update';

export interface CorrelatedTimelineEvent {
  id: string;
  label: string;
  detail: string;
  category: TimelineMarkerCategory;
  severity: ImpactLevel;
  timestampOffset: string;
  processName?: string;
}

export interface TimelineIncidentWindow {
  id: string;
  incidentCode: string;
  title: string;
  severity: ImpactLevel;
  startFrameId: string;
  endFrameId: string;
  startTimeLabel: string;
  endTimeLabel: string;
  rootCause: string;
  status: 'Resolved' | 'Monitoring';
}

export interface TimelineSnapshot {
  id: string;
  timeLabel: string;
  timestampIso: string;
  cpu: number;
  ram: number;
  ramUsedGb: number;
  gpu: number;
  diskPct: number;
  networkMbps: number;
  fps: number;
  cpuTempC: number;
  activeProcessCount: number;
  topProcessName: string;
  topProcessRamGb: number;
  healthScore: number;
  note: string;
  cause: string;
  impactDuration: string;
  affectedApps: string[];
  markers: TimelineMarkerCategory[];
  incidentCode?: string;
  source: 'simulated' | 'live';
  correlatedEvents: CorrelatedTimelineEvent[];
}

export interface TwinComparisonDelta {
  cpuDelta: number;
  ramDeltaPct: number;
  ramDeltaGb: number;
  gpuDelta: number;
  healthDelta: number;
  summary: string;
}

export interface HealthFactor {
  id: string;
  label: string;
  score: number;
  weightPct: number;
  penaltyPts: number;
  status: 'Healthy' | 'Attention' | 'Critical';
  detail: string;
}

export interface WhatChangedSummary {
  healthDeltaPts: number;
  baselineScore: number;
  currentScore: number;
  baselineLabel: string;
  lastIncidentCode: string;
  lastIncidentTitle: string;
  lastIncidentSeverity: ImpactLevel;
  lastIncidentTime: string;
  lastIncidentStatus: 'Resolved' | 'Monitoring';
  rootCauseSummary: string;
  targetFrameIndex: number;
  targetTimeLabel: string;
}

export interface RootCauseEvidenceItem {
  id: string;
  component: string;
  observation: string;
  impactNote: string;
}

export interface RootCauseRecommendedAction {
  id: string;
  label: string;
  estimatedGain: string;
  actionType: 'optimize_process' | 'optimize_all' | 'clean_storage';
  targetId?: string;
}

export interface RootCauseInsightReport {
  isDegraded: boolean;
  confidencePct: number;
  headline: string;
  summary: string;
  potentialRecoveryGb: number;
  evidence: RootCauseEvidenceItem[];
  similarIncidents: Array<{
    id: string;
    incidentCode: string;
    title: string;
    timestamp: string;
    status: 'Resolved' | 'Monitoring';
    frameIndex: number;
  }>;
  recommendedActions: RootCauseRecommendedAction[];
}

export interface DigitalTwinStatusSummary {
  snapshotCount: number;
  maxRingCapacity: number;
  archiveCount?: number;
  retentionPeriod: string;
  timelineCoverage: string;
  incidentCount: number;
  activeIncidentCount: number;
  dataFreshness: string;
  dataSource: 'simulated' | 'live';
  latestTimeLabel: string;
}

export interface SystemMetrics {
  cpuPct: number;
  cpuTempC: number;
  cpuFreqGhz: number;
  cpuPowerWatts: number;
  ramTotalGb: number;
  ramUsedGb: number;
  ramCachedGb: number;
  gpuPct: number;
  gpuVramUsedGb: number;
  gpuVramTotalGb: number;
  gpuTempC: number;
  fps: number;
  diskTotalGb: number;
  diskUsedGb: number;
  diskReadMbps: number;
  diskWriteMbps: number;
  ssdHealthPct: number;
  networkDownMbps: number;
  networkUpMbps: number;
}

export interface SystemDecisionItem {
  id: string;
  question: string;
  recommendation: 'Approve' | 'Review';
  confidencePct: number;
  rationale: string;
  expectedGain: string;
  actionType: 'disable_startup' | 'clean_candidate' | 'optimize_process';
  targetId: string;
  applied: boolean;
}

export interface CortexState {
  activeGoal: GoalMode;
  metrics: SystemMetrics;
  timeSeries: Record<TimeRange, TelemetryPoint[]>;
  processes: ProcessEntry[];
  storageNodes: StorageNode[];
  cleanupCandidates: CleanupCandidate[];
  duplicates: DuplicateGroup[];
  desktopOrganized: boolean;
  desktopBuckets: DesktopFolderBucket[];
  startupApps: StartupApp[];
  automationRules: AutomationRule[];
  alerts: SystemAlert[];
  incidents: IncidentReport[];
  detection: Record<string, DetectionBookkeeping>;
  activityLog: ActivityEvent[];
  timelineSnapshots: TimelineSnapshot[];
  lastCaptureTs: number | null;
}

export interface CopilotActionSuggestion {
  id: string;
  label: string;
  description: string;
  actionType:
    | 'optimize_all'
    | 'optimize_process'
    | 'clean_storage'
    | 'organize_desktop'
    | 'disable_startup';
  targetId?: string;
  estimatedGain: string;
}

export interface CopilotAnalysisResponse {
  summary: string;
  primaryCause: string;
  secondaryCause: string;
  confidencePct: number;
  potentialImprovement: string;
  findings: Array<{
    component: string;
    usage: string;
    detail: string;
  }>;
  suggestedActions: CopilotActionSuggestion[];
}

export type InvestigationEvidenceSource =
  | 'Digital Twin'
  | 'Timeline'
  | 'Incident'
  | 'Process Graph'
  | 'Storage'
  | 'Startup';

export interface InvestigationEvidenceItem {
  id: string;
  source: InvestigationEvidenceSource;
  title: string;
  detail: string;
  metric: string;
  frameIndex?: number;
  timeLabel?: string;
}

export interface InvestigationAffectedProcess {
  processId: string;
  name: string;
  executable: string;
  ramGb: number;
  cpuPct: number;
  riskScore: number;
  riskTier: ProcessRiskTier;
  activeChildren: number;
  criticalChildren: Array<{
    id: string;
    name: string;
    ramMb: number;
    cpuPct: number;
    role: string;
    risk: ProcessRiskTier;
    status: ChildNodeStatus;
  }>;
}

export interface InvestigationOneClickAction {
  id: string;
  label: string;
  description: string;
  actionType:
    | 'optimize_process'
    | 'optimize_all'
    | 'clean_storage'
    | 'disable_startup'
    | 'resolve_incident';
  targetId?: string;
  incidentId?: string;
}

export interface InvestigationPotentialRecovery {
  ramGb: number;
  cpuPct: number;
  storageGb: number;
  bootSec: number;
  healthGainPts: number;
  summaryLabel: string;
}

export interface InvestigationFinding {
  id: string;
  rank: number;
  rankScore: number;
  severity: ImpactLevel;
  rootCause: string;
  confidencePct: number;
  startedTime: string;
  impact: string;
  trigger: string;
  evidence: InvestigationEvidenceItem[];
  affectedProcesses: InvestigationAffectedProcess[];
  potentialRecovery: InvestigationPotentialRecovery;
  recommendedFix: string;
  oneClickAction: InvestigationOneClickAction;
  relatedFrameIndex: number;
  relatedTimeLabel: string;
  relatedIncidentId?: string;
  relatedIncidentCode?: string;
  dependencyProcessId?: string;
}

export interface InvestigationCorrelatedEventSummary {
  id: string;
  frameIndex: number;
  timeLabel: string;
  category: TimelineMarkerCategory;
  label: string;
  detail: string;
  processName?: string;
  severity: ImpactLevel;
  incidentCode?: string;
}

export interface InvestigationScopeSummary {
  snapshotsAnalyzed: number;
  incidentsAnalyzed: number;
  activeIncidentsCount: number;
  timelineEventsCorrelated: number;
  processesAnalyzed: number;
  dependencyNodesAnalyzed: number;
  timelineRange: string;
  currentHealthScore: number;
  baselineHealthScore: number;
}

export interface InvestigationReport {
  id: string;
  generatedAt: string;
  triggerSource: string;
  systemStatus: 'Degraded' | 'Attention' | 'Nominal';
  executiveSummary: string;
  scope: InvestigationScopeSummary;
  findings: InvestigationFinding[];
  primaryFindingId: string;
  correlatedTimeline: InvestigationCorrelatedEventSummary[];
}
