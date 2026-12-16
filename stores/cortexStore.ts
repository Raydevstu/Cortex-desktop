import { create } from 'zustand';
import type {
  AutomationRule,
  CortexState,
  GoalMode,
  SystemDecisionItem,
  TimelineMarkerCategory,
} from '@/lib/cortex-types';
import {
  SSR_SEED_ANCHOR_MS,
  applyGoalMode,
  captureTwinSnapshot,
  cleanSelectedStorage,
  createInitialCortexState,
  disableStartupApp,
  filterSnapshotsByMarker,
  optimizeAllBottlenecks,
  optimizeProcessById,
  organizeDesktopWorkspace,
  toggleStartupApp,
  triggerAutomationRule,
  updateProcessChildNode,
} from '@/lib/cortex-engine';
import { activeTelemetrySource } from '@/lib/telemetry-source';
import { parsePersistedState } from '@/lib/persistence';
import {
  DEFAULT_CAPTURE_INTERVAL_MS,
  captureDue,
} from '@/lib/twin-retention';
import { createTwinArchive } from '@/lib/twin-archive';

export const twinArchive = createTwinArchive();

function mirrorLatestSnapshotToArchive(state: CortexState): void {
  const latest = state.timelineSnapshots[state.timelineSnapshots.length - 1];
  if (!latest) return;
  void twinArchive.append(latest).catch(() => {
    // Fire-and-forget archive mirroring; never block live ticks or actions
  });
}

export type DvrMarkerFilter = TimelineMarkerCategory | 'all' | 'incident';
export type DvrPlaybackSpeed = 1 | 2 | 4;
export type DvrSeriesKey = 'cpu' | 'ram' | 'gpu' | 'disk';

export interface CortexStoreState {
  cortex: CortexState;
  hydrated: boolean;
  streaming: boolean;
  tickSeed: number;

  // Digital Twin DVR Playback Controller
  dvrFrameIndex: number;
  dvrPlaying: boolean;
  dvrSpeed: DvrPlaybackSpeed;
  dvrMarkerFilter: DvrMarkerFilter;
  dvrShowIncidentOverlays: boolean;
  dvrVisibleSeries: Record<DvrSeriesKey, boolean>;

  // Lifecycle & Engine Actions
  hydrateFromStorage: (rawJson: string | null) => void;
  toggleStreaming: () => void;
  tickTelemetry: () => void;
  optimizeAll: () => void;
  optimizeProcess: (processId: string) => void;
  applyGoal: (goal: GoalMode) => void;
  childNodeAction: (
    processId: string,
    childId: string,
    action: 'suspend' | 'kill' | 'optimize',
  ) => void;
  toggleCleanupCandidate: (candidateId: string) => void;
  cleanStorage: (candidateIds?: string[]) => void;
  organizeDesktop: () => void;
  toggleStartup: (appId: string) => void;
  disableStartup: (appId: string) => void;
  toggleRule: (ruleId: string) => void;
  triggerRule: (ruleId: string) => void;
  addRule: (rule: Omit<AutomationRule, 'id' | 'triggerCount'>) => void;
  dismissAlert: (alertId: string) => void;
  applyDecision: (decision: SystemDecisionItem) => void;
  resolveIncident: (incidentId: string) => void;
  recordRejectedAction: (reason: string) => void;
  resetBaseline: () => void;

  // DVR Actions
  setDvrFrame: (index: number) => void;
  stepDvrFrame: (delta: number) => void;
  advancePlaybackFrame: () => void;
  toggleDvrPlay: () => void;
  setDvrPlaying: (playing: boolean) => void;
  setDvrSpeed: (speed: DvrPlaybackSpeed) => void;
  setDvrMarkerFilter: (filter: DvrMarkerFilter) => void;
  jumpToNextMarker: () => void;
  toggleIncidentOverlays: () => void;
  toggleDvrSeries: (key: DvrSeriesKey) => void;
}

function clampFrame(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, index));
}

export const useCortexStore = create<CortexStoreState>((set) => ({
  cortex: createInitialCortexState(SSR_SEED_ANCHOR_MS, {
    locale: 'en-US',
    timeZone: 'UTC',
  }),
  hydrated: false,
  streaming: true,
  tickSeed: 1,

  dvrFrameIndex: 1,
  dvrPlaying: false,
  dvrSpeed: 1,
  dvrMarkerFilter: 'all',
  dvrShowIncidentOverlays: true,
  dvrVisibleSeries: {
    cpu: true,
    ram: true,
    gpu: true,
    disk: false,
  },

  hydrateFromStorage: (rawJson) =>
    set((state) => {
      const envelope = parsePersistedState(rawJson);
      if (!envelope) {
        const fresh = createInitialCortexState(Date.now());
        return {
          cortex: fresh,
          hydrated: true,
          dvrFrameIndex: clampFrame(
            state.dvrFrameIndex,
            fresh.timelineSnapshots.length,
          ),
        };
      }
      return {
        cortex: envelope.state,
        hydrated: true,
        dvrFrameIndex: clampFrame(
          state.dvrFrameIndex,
          envelope.state.timelineSnapshots.length,
        ),
      };
    }),

  toggleStreaming: () => set((state) => ({ streaming: !state.streaming })),

  tickTelemetry: () =>
    set((state) => {
      const nextSeed = state.tickSeed + 1;
      let nextCortex = activeTelemetrySource.tick(state.cortex, nextSeed);
      const now = Date.now();
      if (
        captureDue(
          nextCortex.lastCaptureTs,
          now,
          DEFAULT_CAPTURE_INTERVAL_MS,
        )
      ) {
        nextCortex = captureTwinSnapshot(nextCortex, now);
        mirrorLatestSnapshotToArchive(nextCortex);
      }
      return {
        tickSeed: nextSeed,
        cortex: nextCortex,
      };
    }),

  optimizeAll: () =>
    set((state) => {
      const next = optimizeAllBottlenecks(state.cortex);
      mirrorLatestSnapshotToArchive(next);
      return {
        cortex: next,
        dvrFrameIndex: Math.max(0, next.timelineSnapshots.length - 1),
      };
    }),

  optimizeProcess: (processId) =>
    set((state) => {
      const next = optimizeProcessById(state.cortex, processId);
      mirrorLatestSnapshotToArchive(next);
      return {
        cortex: next,
        dvrFrameIndex: Math.max(0, next.timelineSnapshots.length - 1),
      };
    }),

  applyGoal: (goal) =>
    set((state) => {
      const next = applyGoalMode(state.cortex, goal);
      mirrorLatestSnapshotToArchive(next);
      return {
        cortex: next,
        dvrFrameIndex: Math.max(0, next.timelineSnapshots.length - 1),
      };
    }),

  childNodeAction: (processId, childId, action) =>
    set((state) => ({
      cortex: updateProcessChildNode(state.cortex, processId, childId, action),
    })),

  toggleCleanupCandidate: (candidateId) =>
    set((state) => ({
      cortex: {
        ...state.cortex,
        cleanupCandidates: state.cortex.cleanupCandidates.map((c) =>
          c.id === candidateId ? { ...c, selected: !c.selected } : c,
        ),
      },
    })),

  cleanStorage: (candidateIds) =>
    set((state) => ({
      cortex: cleanSelectedStorage(state.cortex, candidateIds),
    })),

  organizeDesktop: () =>
    set((state) => ({
      cortex: organizeDesktopWorkspace(state.cortex),
    })),

  toggleStartup: (appId) =>
    set((state) => ({
      cortex: toggleStartupApp(state.cortex, appId),
    })),

  disableStartup: (appId) =>
    set((state) => ({
      cortex: disableStartupApp(state.cortex, appId),
    })),

  toggleRule: (ruleId) =>
    set((state) => ({
      cortex: {
        ...state.cortex,
        automationRules: state.cortex.automationRules.map((r) =>
          r.id === ruleId ? { ...r, enabled: !r.enabled } : r,
        ),
      },
    })),

  triggerRule: (ruleId) =>
    set((state) => ({
      cortex: triggerAutomationRule(state.cortex, ruleId),
    })),

  addRule: (ruleInput) =>
    set((state) => ({
      cortex: {
        ...state.cortex,
        automationRules: [
          {
            ...ruleInput,
            id: `rule-${Date.now()}`,
            triggerCount: 0,
          },
          ...state.cortex.automationRules,
        ],
      },
    })),

  dismissAlert: (alertId) =>
    set((state) => ({
      cortex: {
        ...state.cortex,
        alerts: state.cortex.alerts.map((a) =>
          a.id === alertId ? { ...a, resolved: true } : a,
        ),
      },
    })),

  applyDecision: (decision) =>
    set((state) => {
      if (decision.actionType === 'disable_startup') {
        return { cortex: disableStartupApp(state.cortex, decision.targetId) };
      }
      if (decision.actionType === 'clean_candidate') {
        return { cortex: cleanSelectedStorage(state.cortex, [decision.targetId]) };
      }
      if (decision.actionType === 'optimize_process') {
        const next = optimizeProcessById(state.cortex, decision.targetId);
        mirrorLatestSnapshotToArchive(next);
        return {
          cortex: next,
          dvrFrameIndex: Math.max(0, next.timelineSnapshots.length - 1),
        };
      }
      return state;
    }),

  resolveIncident: (incidentId) =>
    set((state) => {
      let nextCortex = state.cortex;
      if (incidentId === 'inc-193') {
        nextCortex = optimizeProcessById(nextCortex, 'vscode');
      } else if (incidentId === 'inc-191') {
        nextCortex = optimizeProcessById(nextCortex, 'chrome');
      }
      const target = nextCortex.incidents.find((inc) => inc.id === incidentId);
      return {
        cortex: {
          ...nextCortex,
          incidents: nextCortex.incidents.map((inc) =>
            inc.id === incidentId ? { ...inc, status: 'Resolved' as const } : inc,
          ),
          activityLog: target
            ? [
                {
                  id: `act-${Date.now()}-${incidentId}`,
                  timestamp: new Date().toLocaleTimeString([], { hour12: false }),
                  actor: 'Operator' as const,
                  summary: `Resolved ${target.incidentCode}`,
                  outcome: target.rootCause,
                },
                ...nextCortex.activityLog,
              ].slice(0, 12)
            : nextCortex.activityLog,
        },
      };
    }),

  recordRejectedAction: (reason) =>
    set((state) => ({
      cortex: {
        ...state.cortex,
        activityLog: [
          {
            id: `act-reject-${Date.now()}`,
            timestamp: new Date().toLocaleTimeString([], { hour12: false }),
            actor: 'Cortex AI' as const,
            summary: 'Rejected unrecognized action',
            outcome: reason,
          },
          ...state.cortex.activityLog,
        ].slice(0, 12),
      },
    })),

  resetBaseline: () =>
    set({
      cortex: createInitialCortexState(),
      dvrFrameIndex: 1,
      dvrPlaying: false,
      dvrMarkerFilter: 'all',
    }),

  setDvrFrame: (index) =>
    set((state) => ({
      dvrPlaying: false,
      dvrFrameIndex: clampFrame(index, state.cortex.timelineSnapshots.length),
    })),

  stepDvrFrame: (delta) =>
    set((state) => ({
      dvrPlaying: false,
      dvrFrameIndex: clampFrame(
        state.dvrFrameIndex + delta,
        state.cortex.timelineSnapshots.length,
      ),
    })),

  advancePlaybackFrame: () =>
    set((state) => {
      const len = state.cortex.timelineSnapshots.length;
      if (len === 0) return { dvrPlaying: false };
      return {
        dvrFrameIndex: state.dvrFrameIndex >= len - 1 ? 0 : state.dvrFrameIndex + 1,
      };
    }),

  toggleDvrPlay: () => set((state) => ({ dvrPlaying: !state.dvrPlaying })),

  setDvrPlaying: (playing) => set({ dvrPlaying: playing }),

  setDvrSpeed: (speed) => set({ dvrSpeed: speed }),

  setDvrMarkerFilter: (filter) =>
    set((state) => {
      const matching = filterSnapshotsByMarker(state.cortex.timelineSnapshots, filter);
      const nextFrame =
        matching.length > 0 && !matching.includes(state.dvrFrameIndex)
          ? matching[0]
          : state.dvrFrameIndex;
      return {
        dvrMarkerFilter: filter,
        dvrPlaying: false,
        dvrFrameIndex: nextFrame,
      };
    }),

  jumpToNextMarker: () =>
    set((state) => {
      const matching = filterSnapshotsByMarker(
        state.cortex.timelineSnapshots,
        state.dvrMarkerFilter,
      );
      if (matching.length === 0) return state;
      const nextMatch =
        matching.find((idx) => idx > state.dvrFrameIndex) ?? matching[0];
      return {
        dvrPlaying: false,
        dvrFrameIndex: nextMatch,
      };
    }),

  toggleIncidentOverlays: () =>
    set((state) => ({ dvrShowIncidentOverlays: !state.dvrShowIncidentOverlays })),

  toggleDvrSeries: (key) =>
    set((state) => {
      const next = {
        ...state.dvrVisibleSeries,
        [key]: !state.dvrVisibleSeries[key],
      };
      // Ensure at least one resource series stays visible
      if (!next.cpu && !next.ram && !next.gpu && !next.disk) {
        return state;
      }
      return { dvrVisibleSeries: next };
    }),
}));
