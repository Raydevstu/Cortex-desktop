'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Bot,
  Cpu,
  FolderKanban,
  HardDrive,
  Home,
  Layers,
  Menu,
  Microscope,
  Pause,
  Play,
  RotateCcw,
  Sliders,
  X,
} from 'lucide-react';
import type {
  CopilotActionSuggestion,
  CortexState,
  InvestigationOneClickAction,
  NavSection,
} from '@/lib/cortex-types';
import type { InvestigationOptions } from '@/lib/investigation-engine';
import { computeHealthBreakdown } from '@/lib/cortex-engine';
import {
  LEGACY_STORAGE_KEY_V4,
  STORAGE_KEY_V5,
  parsePersistedState,
  serializePersistedEnvelope,
} from '@/lib/persistence';
import {
  validateAction,
  validateInvestigationAction,
} from '@/lib/action-allowlist';
import { useCortexStore } from '@/stores/cortexStore';
import { useInvestigationStore } from '@/stores/InvestigationStore';
import { useLiveTelemetry } from '@/hooks/useLiveTelemetry';
import { FloatingHudOverlay } from '@/components/FloatingHudOverlay';
import { SimulationBadge } from '@/components/SimulationBadge';
import { CommandCenterView } from '@/components/views/CommandCenterView';
import { InvestigationView } from '@/components/views/InvestigationView';
import { PerformanceView } from '@/components/views/PerformanceView';
import { ProcessesView } from '@/components/views/ProcessesView';
import { StorageView } from '@/components/views/StorageView';
import { DesktopAiView } from '@/components/views/DesktopAiView';
import { StartupRulesView } from '@/components/views/StartupRulesView';
import { CopilotView } from '@/components/views/CopilotView';
import { AlertsReportsView } from '@/components/views/AlertsReportsView';

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'command-center', label: 'Command Center', icon: Home },
  { id: 'investigation', label: 'Investigate PC', icon: Microscope },
  { id: 'performance', label: 'Timeline DVR', icon: Activity },
  { id: 'processes', label: 'Processes', icon: Cpu },
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'desktop-ai', label: 'Desktop AI', icon: FolderKanban },
  { id: 'startup-rules', label: 'Startup & Rules', icon: Sliders },
  { id: 'copilot', label: 'AI Copilot', icon: Bot },
  { id: 'alerts-reports', label: 'Alerts & Reports', icon: Bell },
];

export function CortexMissionControl() {
  const state = useCortexStore((s) => s.cortex);
  const hydrated = useCortexStore((s) => s.hydrated);
  const streaming = useCortexStore((s) => s.streaming);

  const hydrateFromStorage = useCortexStore((s) => s.hydrateFromStorage);
  const hydrateTwinArchive = useCortexStore((s) => s.hydrateTwinArchive);
  const pruneTwinArchive = useCortexStore((s) => s.pruneTwinArchive);
  const toggleStreaming = useCortexStore((s) => s.toggleStreaming);
  const tickTelemetry = useCortexStore((s) => s.tickTelemetry);
  const handleOptimizeAll = useCortexStore((s) => s.optimizeAll);
  const handleOptimizeProcess = useCortexStore((s) => s.optimizeProcess);
  const handleChangeGoal = useCortexStore((s) => s.applyGoal);
  const handleChildNodeAction = useCortexStore((s) => s.childNodeAction);
  const handleToggleCleanupCandidate = useCortexStore((s) => s.toggleCleanupCandidate);
  const handleCleanStorage = useCortexStore((s) => s.cleanStorage);
  const handleOrganizeDesktop = useCortexStore((s) => s.organizeDesktop);
  const handleToggleStartup = useCortexStore((s) => s.toggleStartup);
  const handleDisableStartup = useCortexStore((s) => s.disableStartup);
  const handleToggleRule = useCortexStore((s) => s.toggleRule);
  const handleTriggerRule = useCortexStore((s) => s.triggerRule);
  const handleAddRule = useCortexStore((s) => s.addRule);
  const handleDismissAlert = useCortexStore((s) => s.dismissAlert);
  const handleApplyDecision = useCortexStore((s) => s.applyDecision);
  const handleResolveIncident = useCortexStore((s) => s.resolveIncident);
  const recordRejectedAction = useCortexStore((s) => s.recordRejectedAction);
  const setDvrFrame = useCortexStore((s) => s.setDvrFrame);
  const resetBaseline = useCortexStore((s) => s.resetBaseline);

  const runInvestigation = useInvestigationStore((s) => s.runInvestigation);
  const refreshInvestigationFromCortex = useInvestigationStore((s) => s.refreshFromCortex);
  const markActionExecuted = useInvestigationStore((s) => s.markActionExecuted);

  // Sprint 0: connect to the Cortex core's live telemetry SSE stream.
  // Real OS telemetry drives the store ticks; on failure the hook falls
  // back to the simulated source and the badge reflects it.
  useLiveTelemetry();

  const [activeSection, setActiveSection] = useState<NavSection>('command-center');
  const [hudOpen, setHudOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [actionToast, setActionToast] = useState<string | null>(null);

  const latestStateRef = useRef(state);
  const dirtyRef = useRef(false);
  const skipNextPersistRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const quotaWarnedRef = useRef(false);

  const writeEnvelopeNow = useCallback((targetState: CortexState) => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY_V5,
        serializePersistedEnvelope(targetState),
      );
      dirtyRef.current = false;
    } catch (err) {
      if (!quotaWarnedRef.current) {
        quotaWarnedRef.current = true;
        console.warn('[CortexOS persistence] Failed to write state to localStorage:', err);
      }
    }
  }, []);

  const showRejectionToast = useCallback(
    (reason: string) => {
      recordRejectedAction(reason);
      setActionToast(`Rejected unrecognized action: ${reason}`);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setActionToast(null);
      }, 4500);
    },
    [recordRejectedAction],
  );

  // Hydrate persisted state once on mount (v5 primary, one-time v4 migration),
  // reconstruct the DVR ring from TwinArchive (BUFFERING -> LIVE), and schedule hourly retention pruning
  useEffect(() => {
    let active = true;
    let hourlyPruneTimer: number | null = null;

    queueMicrotask(() => {
      if (!active) return;
      try {
        const rawV5 = window.localStorage.getItem(STORAGE_KEY_V5);
        if (rawV5 !== null) {
          hydrateFromStorage(rawV5);
        } else {
          const rawV4 = window.localStorage.getItem(LEGACY_STORAGE_KEY_V4);
          hydrateFromStorage(rawV4);
          if (rawV4 !== null) {
            window.localStorage.removeItem(LEGACY_STORAGE_KEY_V4);
            const migrated = parsePersistedState(rawV4);
            if (migrated) {
              skipNextPersistRef.current = true;
              writeEnvelopeNow(migrated.state);
            }
          }
        }
      } catch {
        hydrateFromStorage(null);
      }

      void hydrateTwinArchive().then(async () => {
        if (!active) return;
        await pruneTwinArchive();
        if (!active) return;
        hourlyPruneTimer = window.setInterval(() => {
          void pruneTwinArchive();
        }, 60 * 60 * 1000);
      });
    });

    return () => {
      active = false;
      if (hourlyPruneTimer !== null) {
        window.clearInterval(hourlyPruneTimer);
      }
    };
  }, [hydrateFromStorage, hydrateTwinArchive, pruneTwinArchive, writeEnvelopeNow]);

  // Trailing-debounced persistence (at most one write per 5s)
  useEffect(() => {
    latestStateRef.current = state;
    if (!hydrated) return;
    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }

    dirtyRef.current = true;
    if (debounceTimerRef.current === null) {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (dirtyRef.current) {
          writeEnvelopeNow(latestStateRef.current);
        }
      }, 5000);
    }
  }, [state, hydrated, writeEnvelopeNow]);

  // Flush pending writes on pagehide / visibilitychange(hidden)
  useEffect(() => {
    const flushIfDirty = () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (dirtyRef.current) {
        writeEnvelopeNow(latestStateRef.current);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushIfDirty();
      }
    };

    window.addEventListener('pagehide', flushIfDirty);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushIfDirty);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      flushIfDirty();
    };
  }, [writeEnvelopeNow]);

  // Live telemetry tick
  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => {
      tickTelemetry();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [streaming, tickTelemetry]);

  const activeNavItem = NAV_ITEMS.find((n) => n.id === activeSection) ?? NAV_ITEMS[0];
  const health = computeHealthBreakdown(state);
  const openAlertCount = state.alerts.filter((a) => !a.resolved).length;

  const handleNavigate = (section: NavSection) => {
    setActiveSection(section);
    setMobileNavOpen(false);
  };

  const handleExecuteSuggestion = (suggestion: CopilotActionSuggestion) => {
    const latestCortex = useCortexStore.getState().cortex;
    const validation = validateAction(
      suggestion.actionType,
      suggestion.targetId,
      latestCortex,
    );
    if (!validation.ok) {
      showRejectionToast(validation.reason);
      return;
    }

    switch (suggestion.actionType) {
      case 'optimize_process':
        if (suggestion.targetId) {
          handleOptimizeProcess(suggestion.targetId);
        }
        return;
      case 'clean_storage':
        handleCleanStorage(
          suggestion.targetId ? [suggestion.targetId] : undefined,
        );
        return;
      case 'organize_desktop':
        handleOrganizeDesktop();
        return;
      case 'disable_startup':
        if (suggestion.targetId) {
          handleDisableStartup(suggestion.targetId);
        }
        return;
      case 'optimize_all':
        handleOptimizeAll();
        return;
      default: {
        const _exhaustive: never = suggestion.actionType;
        showRejectionToast(`Unrecognized action: ${String(_exhaustive)}`);
        return;
      }
    }
  };

  const handleInvestigatePc = (options?: InvestigationOptions) => {
    const latestCortex = useCortexStore.getState().cortex;
    runInvestigation(latestCortex, options);
    setActiveSection('investigation');
    setMobileNavOpen(false);
  };

  const handleExecuteInvestigationAction = (action: InvestigationOneClickAction) => {
    const latestCortex = useCortexStore.getState().cortex;
    const validation = validateInvestigationAction(action, latestCortex);
    if (!validation.ok) {
      showRejectionToast(validation.reason);
      return;
    }

    switch (action.actionType) {
      case 'optimize_process':
        if (action.targetId) {
          handleOptimizeProcess(action.targetId);
        }
        if (action.incidentId) {
          handleResolveIncident(action.incidentId);
        }
        break;
      case 'clean_storage':
        handleCleanStorage(action.targetId ? [action.targetId] : undefined);
        break;
      case 'disable_startup':
        if (action.targetId) {
          handleDisableStartup(action.targetId);
        }
        break;
      case 'resolve_incident':
        if (action.incidentId) {
          handleResolveIncident(action.incidentId);
        }
        break;
      case 'optimize_all':
        handleOptimizeAll();
        break;
      default: {
        const _exhaustive: never = action.actionType;
        showRejectionToast(`Unrecognized action: ${String(_exhaustive)}`);
        return;
      }
    }
    markActionExecuted(action.id);
    const updatedCortex = useCortexStore.getState().cortex;
    refreshInvestigationFromCortex(updatedCortex);
  };

  const handleInvestigationChildAction = (
    processId: string,
    childId: string,
    action: 'suspend' | 'kill' | 'optimize',
  ) => {
    handleChildNodeAction(processId, childId, action);
    const updatedCortex = useCortexStore.getState().cortex;
    refreshInvestigationFromCortex(updatedCortex);
  };

  const handleJumpToDvrFromInvestigation = (frameIndex: number) => {
    setDvrFrame(frameIndex);
    setActiveSection('performance');
    setMobileNavOpen(false);
  };

  const handleResetDemo = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    dirtyRef.current = false;
    skipNextPersistRef.current = true;
    resetBaseline();
    useInvestigationStore.getState().clearInvestigation();
    try {
      window.localStorage.removeItem(STORAGE_KEY_V5);
      window.localStorage.removeItem(LEGACY_STORAGE_KEY_V4);
    } catch {
      // Ignore storage error
    }
  };

  const renderSidebarContent = (isMobileDrawer = false) => (
    <div className="flex flex-col h-full justify-between p-4 pb-14">
      <div>
        <div className="px-2 py-2 mb-6 flex items-center justify-between gap-2">
          <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
            CortexOS
          </span>
          <div className="flex items-center gap-2">
            <span className="font-mono tabular-nums text-xs text-slate-400">
              {health.score}/100
            </span>
            {isMobileDrawer && (
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06]"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <nav aria-label="Primary Mission Control Navigation" className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#4F8CFF]/15 text-white border border-[#4F8CFF]/35'
                    : 'text-slate-400 hover:text-white hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active ? 'text-[#4F8CFF]' : 'text-slate-400'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'alerts-reports' && openAlertCount > 0 && (
                  <span className="font-mono tabular-nums text-[11px] text-[#FFB74D]">
                    {openAlertCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="pt-4 border-t border-white/[0.07] space-y-2">
        <button
          type="button"
          onClick={toggleStreaming}
          className="w-full flex items-center justify-between px-3 py-2 text-xs text-slate-300 bg-white/[0.03] hover:bg-white/[0.07] rounded-lg transition-colors"
        >
          <span className="flex items-center gap-2">
            {streaming ? (
              <Pause className="w-3.5 h-3.5 text-[#00E676]" aria-hidden="true" />
            ) : (
              <Play className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
            )}
            <span>{streaming ? 'Telemetry Live' : 'Telemetry Paused'}</span>
          </span>
          <span className="font-mono text-[11px] text-slate-400">
            {streaming ? '1.8s' : 'Hold'}
          </span>
        </button>

        <button
          type="button"
          onClick={handleResetDemo}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-slate-400 hover:text-white hover:bg-white/[0.04] rounded-lg transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Reset Baseline</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0B1020] text-[#F8FAFC] flex">
      {/* Subtle atmospheric background mesh */}
      <div
        className="pointer-events-none fixed inset-0 overflow-hidden"
        aria-hidden="true"
      >
        <div className="absolute -top-48 left-1/4 w-[640px] h-[420px] rounded-full bg-[#4F8CFF]/[0.07] blur-3xl" />
        <div className="absolute bottom-0 right-1/5 w-[520px] h-[360px] rounded-full bg-[#00E676]/[0.035] blur-3xl" />
      </div>

      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-white/[0.08] bg-[#0B1020]/90 backdrop-blur-xl sticky top-0 h-screen z-20">
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-[#0B1020] border-r border-white/10 h-full z-50">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="relative z-10 flex-1 min-w-0 flex flex-col">
        {/* Clean Top Bar Contract */}
        <header className="sticky top-0 z-20 h-16 px-4 sm:px-6 lg:px-8 border-b border-white/[0.08] bg-[#0B1020]/80 backdrop-blur-xl flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.06]"
            >
              <Menu className="w-5 h-5" />
            </button>

            <h1 className="font-display text-base sm:text-lg font-semibold text-white truncate">
              <span className="text-slate-400 font-normal">Mission Control / </span>
              {activeNavItem.label}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <SimulationBadge />
            <button
              type="button"
              onClick={() => setHudOpen((o) => !o)}
              aria-pressed={hudOpen}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                hudOpen
                  ? 'bg-[#4F8CFF] border-[#4F8CFF] text-white'
                  : 'bg-white/[0.05] hover:bg-white/[0.1] border-white/10 text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" aria-hidden="true" />
              {hudOpen ? 'Hide HUD' : 'HUD Overlay'}
            </button>
          </div>
        </header>

        {/* Active View Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeSection}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              {activeSection === 'command-center' && (
                <CommandCenterView
                  state={state}
                  streaming={streaming}
                  onOptimizeAll={handleOptimizeAll}
                  onOptimizeProcess={handleOptimizeProcess}
                  onCleanStorage={() => handleCleanStorage()}
                  onResolveIncident={handleResolveIncident}
                  onChangeGoal={handleChangeGoal}
                  onNavigate={handleNavigate}
                  onInvestigate={handleInvestigatePc}
                />
              )}

              {activeSection === 'investigation' && (
                <InvestigationView
                  state={state}
                  onRunInvestigation={(source) =>
                    handleInvestigatePc({ triggerSource: source ?? 'Investigation View' })
                  }
                  onExecuteOneClickAction={handleExecuteInvestigationAction}
                  onChildNodeAction={handleInvestigationChildAction}
                  onJumpToDvrFrame={handleJumpToDvrFromInvestigation}
                  onNavigate={handleNavigate}
                />
              )}

              {activeSection === 'performance' && <PerformanceView state={state} />}

              {activeSection === 'processes' && (
                <ProcessesView
                  state={state}
                  onOptimizeProcess={handleOptimizeProcess}
                  onChildNodeAction={handleChildNodeAction}
                />
              )}

              {activeSection === 'storage' && (
                <StorageView
                  state={state}
                  onToggleCandidate={handleToggleCleanupCandidate}
                  onCleanSelected={handleCleanStorage}
                />
              )}

              {activeSection === 'desktop-ai' && (
                <DesktopAiView
                  state={state}
                  onOrganizeDesktop={handleOrganizeDesktop}
                />
              )}

              {activeSection === 'startup-rules' && (
                <StartupRulesView
                  state={state}
                  onToggleStartup={handleToggleStartup}
                  onToggleRule={handleToggleRule}
                  onTriggerRule={handleTriggerRule}
                  onAddRule={handleAddRule}
                  onApplyDecision={handleApplyDecision}
                />
              )}

              {activeSection === 'copilot' && (
                <CopilotView
                  state={state}
                  onExecuteSuggestion={handleExecuteSuggestion}
                  onInvestigate={() =>
                    handleInvestigatePc({ triggerSource: 'AI Copilot' })
                  }
                />
              )}

              {activeSection === 'alerts-reports' && (
                <AlertsReportsView
                  state={state}
                  onDismissAlert={handleDismissAlert}
                  onOptimizeAll={handleOptimizeAll}
                  onCleanStorage={() => handleCleanStorage()}
                  onOrganizeDesktop={handleOrganizeDesktop}
                  onResolveIncident={handleResolveIncident}
                  onInvestigate={(focusIncidentId) =>
                    handleInvestigatePc({
                      triggerSource: 'Incident Center',
                      focusIncidentId,
                    })
                  }
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* VisionOS / Afterburner Floating HUD Overlay */}
      <AnimatePresence>
        {hudOpen && (
          <FloatingHudOverlay
            metrics={state.metrics}
            open={hudOpen}
            onClose={() => setHudOpen(false)}
          />
        )}
      </AnimatePresence>

      {/* Fail-closed Action Rejection Toast */}
      {actionToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="action-rejection-toast"
          className="fixed bottom-4 right-4 z-50 max-w-sm rounded-xl bg-[#121A2F]/95 border border-[#FF5252]/40 px-4 py-3 shadow-xl flex items-start gap-2.5 text-xs text-red-100"
        >
          <AlertTriangle
            className="w-4 h-4 text-[#FF5252] shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <span>{actionToast}</span>
        </div>
      )}
    </div>
  );
}
