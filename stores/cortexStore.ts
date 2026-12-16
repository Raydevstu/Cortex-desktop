import { create } from 'zustand';
import type {
  AutomationRule,
  CortexState,
  DvrMode,
  GoalMode,
  SystemDecisionItem,
  TimelineMarkerCategory,
} from '@/lib/cortex-types';
import {
  LIVE_TWIN_RING_CAPACITY,
  SSR_SEED_ANCHOR_MS,
  type TwinArchiveStats,
  applyGoalMode,
  captureTwinSnapshot,
  cleanSelectedStorage,
  createInitialCortexState,
  disableStartupApp,
  filterSnapshotsByMarker,
  optimizeAllBottlenecks,
  optimizeProcessById,
  organizeDesktopWorkspace,
  resolveDvrFrameIndex,
  toggleStartupApp,
  triggerAutomationRule,
  updateProcessChildNode,
} from '@/lib/cortex-engine';
import { activeTelemetrySource } from '@/lib/telemetry-source';
import { parsePersistedState } from '@/lib/persistence';
import {
  DEFAULT_CAPTURE_INTERVAL_MS,
  DEFAULT_RETENTION_TIERS,
  captureDue,
} from '@/lib/twin-retention';
import { createTwinArchive, type TwinArchive } from '@/lib/twin-archive';
import { detectIncidents } from '@/lib/incident-engine';

export const twinArchive = createTwinArchive();

export interface DvrModeInputs {
  buffering: boolean;
  streaming: boolean;
  dvrPlaying: boolean;
  scrubbing: boolean;
}

export function deriveDvrMode(input: DvrModeInputs): DvrMode {
  if (input.buffering) return 'BUFFERING';
  if (input.dvrPlaying) return 'REPLAY';
  if (!input.streaming || input.scrubbing) return 'PAUSED';
  return 'LIVE';
}

function mirrorLatestSnapshotToArchive(
  state: CortexState,
  archive: TwinArchive = twinArchive,
): void {
  const latest = state.timelineSnapshots[state.timelineSnapshots.length - 1];
  if (!latest) return;
  void archive
    .append(latest)
    .then(() => archive.stats())
    .then((stats) => {
      useCortexStore.setState({ archiveStats: stats });
    })
    .catch(() => {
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
  archiveStats: TwinArchiveStats;

  // Digital Twin DVR Playback Controller (ID-keyed & derived mode)
  dvrMode: DvrMode;
  dvrBuffering: boolean;
  dvrScrubbing: boolean;
  dvrFrameId: string;
  dvrFrameTimestampIso: string | null;
  dvrPlaying: boolean;
  dvrSpeed: DvrPlaybackSpeed;
  dvrMarkerFilter: DvrMarkerFilter;
  dvrShowIncidentOverlays: boolean;
  dvrVisibleSeries: Record<DvrSeriesKey, boolean>;

  // Lifecycle & Engine Actions
  hydrateFromStorage: (rawJson: string | null) => void;
  hydrateTwinArchive: (archive?: TwinArchive) => Promise<void>;
  pruneTwinArchive: (archive?: TwinArchive, now?: number) => Promise<number>;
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

  // DVR Actions (ID-keyed)
  setDvrFrame: (frameIdOrIndex: string | number) => void;
  stepDvrFrame: (delta: number) => void;
  advancePlaybackFrame: () => void;
  toggleDvrPlay: () => void;
  setDvrPlaying: (playing: boolean) => void;
  jumpToLive: () => void;
  setDvrSpeed: (speed: DvrPlaybackSpeed) => void;
  setDvrMarkerFilter: (filter: DvrMarkerFilter) => void;
  jumpToNextMarker: () => void;
  toggleIncidentOverlays: () => void;
  toggleDvrSeries: (key: DvrSeriesKey) => void;
}

export const selectDvrMode = (state: CortexStoreState): DvrMode => state.dvrMode;

export const selectDvrFrameIndex = (state: CortexStoreState): number =>
  resolveDvrFrameIndex(
    state.cortex.timelineSnapshots,
    state.dvrFrameId,
    state.dvrFrameTimestampIso,
  );

export const selectIsStreaming = (state: CortexStoreState): boolean =>
  state.streaming;

export const selectIsDvrPlaying = (state: CortexStoreState): boolean =>
  state.dvrMode === 'REPLAY';

function resolveTargetSnapshot(
  state: CortexStoreState,
  frameIdOrIndex: string | number,
) {
  const snapshots = state.cortex.timelineSnapshots;
  if (snapshots.length === 0) return null;

  if (typeof frameIdOrIndex === 'string') {
    const exact = snapshots.find((s) => s.id === frameIdOrIndex);
    if (exact) return exact;
    const fallbackIdx = resolveDvrFrameIndex(
      snapshots,
      frameIdOrIndex,
      state.dvrFrameTimestampIso,
    );
    return snapshots[fallbackIdx] ?? snapshots[snapshots.length - 1];
  }

  const clampedIdx = Math.max(
    0,
    Math.min(snapshots.length - 1, Math.round(frameIdOrIndex)),
  );
  return snapshots[clampedIdx] ?? null;
}

function nextPlayheadOnAppend(
  state: CortexStoreState,
  nextCortex: CortexState,
): Pick<CortexStoreState, 'dvrFrameId' | 'dvrFrameTimestampIso'> {
  if (state.dvrMode === 'LIVE') {
    const latest =
      nextCortex.timelineSnapshots[nextCortex.timelineSnapshots.length - 1];
    if (latest) {
      return {
        dvrFrameId: latest.id,
        dvrFrameTimestampIso: latest.timestampIso,
      };
    }
  }
  return {
    dvrFrameId: state.dvrFrameId,
    dvrFrameTimestampIso: state.dvrFrameTimestampIso,
  };
}

const initialSsrCortex = createInitialCortexState(SSR_SEED_ANCHOR_MS, {
  locale: 'en-US',
  timeZone: 'UTC',
});
const initialSsrLatest =
  initialSsrCortex.timelineSnapshots[
    initialSsrCortex.timelineSnapshots.length - 1
  ];

export const useCortexStore = create<CortexStoreState>((set, get) => ({
  cortex: initialSsrCortex,
  hydrated: false,
  streaming: true,
  tickSeed: 1,
  archiveStats: { count: 0 },

  dvrMode: 'BUFFERING',
  dvrBuffering: true,
  dvrScrubbing: false,
  dvrFrameId: initialSsrLatest?.id ?? 'tl-8',
  dvrFrameTimestampIso: initialSsrLatest?.timestampIso ?? null,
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
      const nextCortex = envelope
        ? envelope.state
        : createInitialCortexState(Date.now());
      const snapshots = nextCortex.timelineSnapshots;
      const targetIdx = state.dvrScrubbing
        ? resolveDvrFrameIndex(
            snapshots,
            state.dvrFrameId,
            state.dvrFrameTimestampIso,
          )
        : Math.max(0, snapshots.length - 1);
      const targetSnap = snapshots[targetIdx];

      return {
        cortex: nextCortex,
        hydrated: true,
        dvrFrameId: targetSnap?.id ?? state.dvrFrameId,
        dvrFrameTimestampIso:
          targetSnap?.timestampIso ?? state.dvrFrameTimestampIso,
      };
    }),

  hydrateTwinArchive: async (archive = twinArchive) => {
    set((state) => {
      const dvrBuffering = true;
      const dvrPlaying = false;
      return {
        dvrBuffering,
        dvrPlaying,
        dvrMode: deriveDvrMode({
          buffering: dvrBuffering,
          streaming: state.streaming,
          dvrPlaying,
          scrubbing: state.dvrScrubbing,
        }),
      };
    });

    try {
      let archived = await archive.latestN(LIVE_TWIN_RING_CAPACITY);
      const currentSnapshots = get().cortex.timelineSnapshots;
      if (archived.length === 0 && currentSnapshots.length > 0) {
        await archive.appendMany(currentSnapshots);
        archived = await archive.latestN(LIVE_TWIN_RING_CAPACITY);
      }

      const stats = await archive.stats();
      set((state) => {
        const nextSnapshots =
          archived.length > 0 ? archived : state.cortex.timelineSnapshots;
        const latest = nextSnapshots[nextSnapshots.length - 1];
        const latestTs = latest ? Date.parse(latest.timestampIso) : Number.NaN;
        const nextLastCaptureTs = Number.isFinite(latestTs)
          ? latestTs
          : state.cortex.lastCaptureTs;

        const dvrBuffering = false;
        const dvrScrubbing = false;
        const dvrPlaying = false;
        const streaming = true;

        return {
          cortex: {
            ...state.cortex,
            timelineSnapshots: nextSnapshots,
            lastCaptureTs: nextLastCaptureTs,
          },
          archiveStats: stats,
          dvrBuffering,
          dvrScrubbing,
          dvrPlaying,
          streaming,
          dvrMode: deriveDvrMode({
            buffering: dvrBuffering,
            streaming,
            dvrPlaying,
            scrubbing: dvrScrubbing,
          }),
          dvrFrameId: latest?.id ?? state.dvrFrameId,
          dvrFrameTimestampIso:
            latest?.timestampIso ?? state.dvrFrameTimestampIso,
        };
      });
    } catch {
      const currentSnapshots = get().cortex.timelineSnapshots;
      const latest = currentSnapshots[currentSnapshots.length - 1];
      set((state) => ({
        dvrBuffering: false,
        dvrScrubbing: false,
        dvrPlaying: false,
        streaming: true,
        dvrMode: deriveDvrMode({
          buffering: false,
          streaming: true,
          dvrPlaying: false,
          scrubbing: false,
        }),
        dvrFrameId: latest?.id ?? state.dvrFrameId,
        dvrFrameTimestampIso:
          latest?.timestampIso ?? state.dvrFrameTimestampIso,
      }));
    }
  },

  pruneTwinArchive: async (archive = twinArchive, now = Date.now()) => {
    try {
      const removed = await archive.prune(now, DEFAULT_RETENTION_TIERS);
      const stats = await archive.stats();
      set((state) => ({
        archiveStats: stats,
        cortex: {
          ...state.cortex,
          activityLog: [
            {
              id: `act-prune-${now}`,
              timestamp: new Date(now).toLocaleTimeString([], { hour12: false }),
              actor: 'Rule Engine' as const,
              summary: 'Pruned Digital Twin archive retention tiers',
              outcome: `Removed ${removed} frame${removed === 1 ? '' : 's'} · ${stats.count} retained`,
            },
            ...state.cortex.activityLog,
          ].slice(0, 12),
        },
      }));
      return removed;
    } catch {
      return 0;
    }
  },

  toggleStreaming: () =>
    set((state) => {
      const nextStreaming = !state.streaming;
      const nextScrubbing = nextStreaming ? false : true;
      const nextPlaying = false;
      const snapshots = state.cortex.timelineSnapshots;
      const latest = snapshots[snapshots.length - 1];

      return {
        streaming: nextStreaming,
        dvrScrubbing: nextScrubbing,
        dvrPlaying: nextPlaying,
        dvrMode: deriveDvrMode({
          buffering: state.dvrBuffering,
          streaming: nextStreaming,
          dvrPlaying: nextPlaying,
          scrubbing: nextScrubbing,
        }),
        ...(nextStreaming && latest
          ? {
              dvrFrameId: latest.id,
              dvrFrameTimestampIso: latest.timestampIso,
            }
          : {}),
      };
    }),

  tickTelemetry: () =>
    set((state) => {
      const nextSeed = state.tickSeed + 1;
      let nextCortex = activeTelemetrySource.tick(state.cortex, nextSeed);
      const now = Date.now();
      let captured = false;
      if (
        captureDue(
          nextCortex.lastCaptureTs,
          now,
          DEFAULT_CAPTURE_INTERVAL_MS,
        )
      ) {
        nextCortex = captureTwinSnapshot(nextCortex, now);
        captured = true;
      }

      const detectionResult = detectIncidents(nextCortex, now);
      nextCortex = {
        ...nextCortex,
        incidents: detectionResult.incidents,
        processes: detectionResult.processes,
        detection: detectionResult.detection,
        activityLog:
          detectionResult.activity.length > 0
            ? [...detectionResult.activity, ...nextCortex.activityLog].slice(0, 12)
            : nextCortex.activityLog,
      };

      if (detectionResult.createdIds.length > 0) {
        if (!captured) {
          nextCortex = captureTwinSnapshot(nextCortex, now);
          captured = true;
        }
        const createdSet = new Set(detectionResult.createdIds);
        const primaryCreated = nextCortex.incidents.find((inc) =>
          createdSet.has(inc.id),
        );
        const latestSnap =
          nextCortex.timelineSnapshots[nextCortex.timelineSnapshots.length - 1];
        if (latestSnap && primaryCreated) {
          const extraMarker: TimelineMarkerCategory =
            primaryCreated.key.startsWith('memory_leak:') ||
            primaryCreated.key.startsWith('ram:')
              ? 'memory_leak'
              : 'cpu_spike';
          const taggedSnap = {
            ...latestSnap,
            incidentCode: primaryCreated.incidentCode,
            cause: primaryCreated.title,
            markers: latestSnap.markers.includes(extraMarker)
              ? latestSnap.markers
              : [...latestSnap.markers, extraMarker],
          };
          nextCortex = {
            ...nextCortex,
            timelineSnapshots: [
              ...nextCortex.timelineSnapshots.slice(0, -1),
              taggedSnap,
            ],
            incidents: nextCortex.incidents.map((inc) =>
              createdSet.has(inc.id) ? { ...inc, frameId: taggedSnap.id } : inc,
            ),
          };
        }
      }

      if (captured) {
        mirrorLatestSnapshotToArchive(nextCortex);
      }

      return {
        tickSeed: nextSeed,
        cortex: nextCortex,
        ...(captured ? nextPlayheadOnAppend(state, nextCortex) : {}),
      };
    }),

  optimizeAll: () =>
    set((state) => {
      const next = optimizeAllBottlenecks(state.cortex);
      mirrorLatestSnapshotToArchive(next);
      return {
        cortex: next,
        ...nextPlayheadOnAppend(state, next),
      };
    }),

  optimizeProcess: (processId) =>
    set((state) => {
      const next = optimizeProcessById(state.cortex, processId);
      mirrorLatestSnapshotToArchive(next);
      return {
        cortex: next,
        ...nextPlayheadOnAppend(state, next),
      };
    }),

  applyGoal: (goal) =>
    set((state) => {
      const next = applyGoalMode(state.cortex, goal);
      mirrorLatestSnapshotToArchive(next);
      return {
        cortex: next,
        ...nextPlayheadOnAppend(state, next),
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
          ...nextPlayheadOnAppend(state, next),
        };
      }
      return state;
    }),

  resolveIncident: (incidentId) =>
    set((state) => {
      let nextCortex = state.cortex;
      const targetBefore = nextCortex.incidents.find(
        (inc) => inc.id === incidentId,
      );
      if (targetBefore && targetBefore.status === 'Monitoring') {
        for (const exec of targetBefore.affectedProcesses) {
          const execLower = exec.toLowerCase();
          const matchedProc = nextCortex.processes.find(
            (p) => !p.optimized && p.executable.toLowerCase() === execLower,
          );
          if (matchedProc) {
            nextCortex = optimizeProcessById(nextCortex, matchedProc.id);
            break;
          }
        }
      }
      const target = nextCortex.incidents.find((inc) => inc.id === incidentId);
      const snapshotAdded =
        nextCortex.timelineSnapshots.length !==
        state.cortex.timelineSnapshots.length;
      if (snapshotAdded) {
        mirrorLatestSnapshotToArchive(nextCortex);
      }
      return {
        cortex: {
          ...nextCortex,
          incidents: nextCortex.incidents.map((inc) =>
            inc.id === incidentId
              ? {
                  ...inc,
                  status: 'Resolved' as const,
                  lastSeenIso: new Date().toISOString(),
                }
              : inc,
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
        ...(snapshotAdded ? nextPlayheadOnAppend(state, nextCortex) : {}),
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
    set(() => {
      const fresh = createInitialCortexState();
      const latest = fresh.timelineSnapshots[fresh.timelineSnapshots.length - 1];
      return {
        cortex: fresh,
        streaming: true,
        dvrBuffering: false,
        dvrScrubbing: false,
        dvrPlaying: false,
        dvrMode: 'LIVE',
        dvrFrameId: latest?.id ?? 'tl-8',
        dvrFrameTimestampIso: latest?.timestampIso ?? null,
        dvrMarkerFilter: 'all',
      };
    }),

  setDvrFrame: (frameIdOrIndex) =>
    set((state) => {
      const target = resolveTargetSnapshot(state, frameIdOrIndex);
      if (!target) return state;
      const dvrPlaying = false;
      const dvrScrubbing = true;
      return {
        dvrPlaying,
        dvrScrubbing,
        dvrMode: deriveDvrMode({
          buffering: state.dvrBuffering,
          streaming: state.streaming,
          dvrPlaying,
          scrubbing: dvrScrubbing,
        }),
        dvrFrameId: target.id,
        dvrFrameTimestampIso: target.timestampIso,
      };
    }),

  stepDvrFrame: (delta) =>
    set((state) => {
      const snapshots = state.cortex.timelineSnapshots;
      if (snapshots.length === 0) return state;
      const currentIdx = resolveDvrFrameIndex(
        snapshots,
        state.dvrFrameId,
        state.dvrFrameTimestampIso,
      );
      const nextIdx = Math.max(
        0,
        Math.min(snapshots.length - 1, currentIdx + delta),
      );
      const target = snapshots[nextIdx];
      const dvrPlaying = false;
      const dvrScrubbing = true;
      return {
        dvrPlaying,
        dvrScrubbing,
        dvrMode: deriveDvrMode({
          buffering: state.dvrBuffering,
          streaming: state.streaming,
          dvrPlaying,
          scrubbing: dvrScrubbing,
        }),
        dvrFrameId: target.id,
        dvrFrameTimestampIso: target.timestampIso,
      };
    }),

  advancePlaybackFrame: () =>
    set((state) => {
      const snapshots = state.cortex.timelineSnapshots;
      if (snapshots.length === 0) {
        return {
          dvrPlaying: false,
          dvrMode: deriveDvrMode({
            buffering: state.dvrBuffering,
            streaming: state.streaming,
            dvrPlaying: false,
            scrubbing: state.dvrScrubbing,
          }),
        };
      }
      const currentIdx = resolveDvrFrameIndex(
        snapshots,
        state.dvrFrameId,
        state.dvrFrameTimestampIso,
      );
      const nextIdx = currentIdx >= snapshots.length - 1 ? 0 : currentIdx + 1;
      const target = snapshots[nextIdx];
      return {
        dvrFrameId: target.id,
        dvrFrameTimestampIso: target.timestampIso,
      };
    }),

  toggleDvrPlay: () =>
    set((state) => {
      const nextPlaying = !state.dvrPlaying;
      const nextScrubbing = true;
      return {
        dvrPlaying: nextPlaying,
        dvrScrubbing: nextScrubbing,
        dvrMode: deriveDvrMode({
          buffering: state.dvrBuffering,
          streaming: state.streaming,
          dvrPlaying: nextPlaying,
          scrubbing: nextScrubbing,
        }),
      };
    }),

  setDvrPlaying: (playing) =>
    set((state) => ({
      dvrPlaying: playing,
      dvrScrubbing: playing ? true : state.dvrScrubbing,
      dvrMode: deriveDvrMode({
        buffering: state.dvrBuffering,
        streaming: state.streaming,
        dvrPlaying: playing,
        scrubbing: playing ? true : state.dvrScrubbing,
      }),
    })),

  jumpToLive: () =>
    set((state) => {
      const snapshots = state.cortex.timelineSnapshots;
      const latest = snapshots[snapshots.length - 1];
      const dvrBuffering = false;
      const dvrScrubbing = false;
      const dvrPlaying = false;
      const streaming = true;
      return {
        dvrBuffering,
        dvrScrubbing,
        dvrPlaying,
        streaming,
        dvrMode: deriveDvrMode({
          buffering: dvrBuffering,
          streaming,
          dvrPlaying,
          scrubbing: dvrScrubbing,
        }),
        ...(latest
          ? {
              dvrFrameId: latest.id,
              dvrFrameTimestampIso: latest.timestampIso,
            }
          : {}),
      };
    }),

  setDvrSpeed: (speed) => set({ dvrSpeed: speed }),

  setDvrMarkerFilter: (filter) =>
    set((state) => {
      const snapshots = state.cortex.timelineSnapshots;
      const matching = filterSnapshotsByMarker(snapshots, filter);
      const currentIdx = resolveDvrFrameIndex(
        snapshots,
        state.dvrFrameId,
        state.dvrFrameTimestampIso,
      );
      const nextIdx =
        matching.length > 0 && !matching.includes(currentIdx)
          ? matching[0]
          : currentIdx;
      const target = snapshots[nextIdx];
      const dvrPlaying = false;
      const dvrScrubbing = true;
      return {
        dvrMarkerFilter: filter,
        dvrPlaying,
        dvrScrubbing,
        dvrMode: deriveDvrMode({
          buffering: state.dvrBuffering,
          streaming: state.streaming,
          dvrPlaying,
          scrubbing: dvrScrubbing,
        }),
        ...(target
          ? {
              dvrFrameId: target.id,
              dvrFrameTimestampIso: target.timestampIso,
            }
          : {}),
      };
    }),

  jumpToNextMarker: () =>
    set((state) => {
      const snapshots = state.cortex.timelineSnapshots;
      const matching = filterSnapshotsByMarker(
        snapshots,
        state.dvrMarkerFilter,
      );
      if (matching.length === 0) return state;
      const currentIdx = resolveDvrFrameIndex(
        snapshots,
        state.dvrFrameId,
        state.dvrFrameTimestampIso,
      );
      const nextMatch =
        matching.find((idx) => idx > currentIdx) ?? matching[0];
      const target = snapshots[nextMatch];
      if (!target) return state;
      const dvrPlaying = false;
      const dvrScrubbing = true;
      return {
        dvrPlaying,
        dvrScrubbing,
        dvrMode: deriveDvrMode({
          buffering: state.dvrBuffering,
          streaming: state.streaming,
          dvrPlaying,
          scrubbing: dvrScrubbing,
        }),
        dvrFrameId: target.id,
        dvrFrameTimestampIso: target.timestampIso,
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
