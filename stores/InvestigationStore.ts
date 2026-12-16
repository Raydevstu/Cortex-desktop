import { create } from 'zustand';
import type { CortexState, InvestigationReport } from '@/lib/cortex-types';
import {
  investigateSystem,
  type InvestigationOptions,
} from '@/lib/investigation-engine';

export interface InvestigationStoreState {
  report: InvestigationReport | null;
  selectedFindingId: string | null;
  isInvestigating: boolean;
  lastTriggerSource: string;
  lastOptions: InvestigationOptions;
  executedActionIds: string[];
  history: InvestigationReport[];

  runInvestigation: (
    cortexState: CortexState,
    options?: InvestigationOptions,
  ) => InvestigationReport;
  refreshFromCortex: (cortexState: CortexState) => InvestigationReport | null;
  selectFinding: (findingId: string) => void;
  markActionExecuted: (actionId: string) => void;
  clearInvestigation: () => void;
}

export const useInvestigationStore = create<InvestigationStoreState>((set, get) => ({
  report: null,
  selectedFindingId: null,
  isInvestigating: false,
  lastTriggerSource: 'Command Center',
  lastOptions: {},
  executedActionIds: [],
  history: [],

  runInvestigation: (cortexState, options = {}) => {
    const generated = investigateSystem(cortexState, options);
    set((state) => ({
      report: generated,
      selectedFindingId: generated.primaryFindingId,
      isInvestigating: false,
      lastTriggerSource: options.triggerSource ?? 'Command Center',
      lastOptions: options,
      history: [generated, ...state.history].slice(0, 6),
    }));
    return generated;
  },

  refreshFromCortex: (cortexState) => {
    const { report, lastOptions, selectedFindingId } = get();
    if (!report) return null;

    const refreshed = investigateSystem(cortexState, {
      ...lastOptions,
      triggerSource: lastOptions.triggerSource ?? report.triggerSource,
    });

    const stillExists =
      selectedFindingId &&
      refreshed.findings.some((f) => f.id === selectedFindingId);

    set({
      report: refreshed,
      selectedFindingId: stillExists ? selectedFindingId : refreshed.primaryFindingId,
    });
    return refreshed;
  },

  selectFinding: (findingId) => set({ selectedFindingId: findingId }),

  markActionExecuted: (actionId) =>
    set((state) => ({
      executedActionIds: state.executedActionIds.includes(actionId)
        ? state.executedActionIds
        : [...state.executedActionIds, actionId],
    })),

  clearInvestigation: () =>
    set({
      report: null,
      selectedFindingId: null,
      isInvestigating: false,
      executedActionIds: [],
    }),
}));
