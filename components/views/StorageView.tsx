'use client';

import { useState } from 'react';
import { CheckCircle2, CopyMinus, HardDrive, Sparkles, Trash2 } from 'lucide-react';
import type { CortexState } from '@/lib/cortex-types';
import { computeDiskPct, computeReclaimableStorageGb } from '@/lib/cortex-engine';

interface StorageViewProps {
  state: CortexState;
  onToggleCandidate: (candidateId: string) => void;
  onCleanSelected: (candidateIds?: string[]) => void;
}

export function StorageView({
  state,
  onToggleCandidate,
  onCleanSelected,
}: StorageViewProps) {
  const [commandInput, setCommandInput] = useState('');
  const [commandFeedback, setCommandFeedback] = useState<string | null>(null);

  const diskPct = computeDiskPct(state.metrics);
  const totalUsed = state.storageNodes.reduce((sum, n) => sum + n.sizeGb, 0);
  const reclaimableGb = computeReclaimableStorageGb(state);

  const selectedGb = state.cleanupCandidates
    .filter((c) => c.selected && !c.cleaned)
    .reduce((sum, c) => sum + c.sizeGb, 0);

  const unresolvedDuplicates = state.duplicates.filter((d) => !d.resolved);

  const handleQuickExecute = (e: React.FormEvent) => {
    e.preventDefault();
    const q = commandInput.trim().toLowerCase();
    if (!q) return;

    if (q.includes('5') || q.includes('free') || q.includes('clean') || q.includes('space')) {
      const targetIds = state.cleanupCandidates
        .filter((c) => !c.cleaned)
        .slice(0, 2)
        .map((c) => c.id);
      if (targetIds.length > 0) {
        onCleanSelected(targetIds);
        setCommandFeedback('Executed targeted cache & temporary file cleanup.');
      } else {
        setCommandFeedback('All staged cleanup candidates have already been cleared.');
      }
      setCommandInput('');
    } else {
      onCleanSelected();
      setCommandFeedback('Executed full smart storage cleanup across selected categories.');
      setCommandInput('');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Natural Language Quick Command */}
      <section className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#4F8CFF]/15 border border-[#4F8CFF]/30 flex items-center justify-center shrink-0">
              <HardDrive className="w-5 h-5 text-[#4F8CFF]" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-display font-semibold text-white">
                Storage Intelligence · C:\
              </h2>
              <p className="text-xs font-mono tabular-nums text-slate-400">
                {state.metrics.diskUsedGb} GB used of {state.metrics.diskTotalGb} GB ({diskPct}%) ·{' '}
                {reclaimableGb} GB reclaimable
              </p>
            </div>
          </div>

          <form onSubmit={handleQuickExecute} className="flex items-center gap-2 w-full lg:w-auto">
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              placeholder='Try: "Free 5GB disk space"'
              aria-label="Storage natural language cleanup command"
              className="flex-1 lg:w-64 px-3 py-2 text-xs bg-[#0B1020]/80 border border-white/10 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#4F8CFF]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              Run Task
            </button>
          </form>
        </div>

        {commandFeedback && (
          <p className="mt-3 text-xs text-[#00E676]">{commandFeedback}</p>
        )}
      </section>

      {/* Proportional Treemap Visualization */}
      <section
        aria-label="Drive C Storage Treemap"
        className="rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 space-y-4"
      >
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-base font-display font-semibold text-white">
            Directory Footprint Treemap
          </h3>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            Analyzed {Math.round(totalUsed)} GB across 6 volumes
          </span>
        </div>

        {/* Proportional segmented treemap grid */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          {state.storageNodes.map((node) => {
            const pct = Math.round((node.sizeGb / Math.max(1, totalUsed)) * 100);
            const spanClass =
              pct >= 30
                ? 'md:col-span-5'
                : pct >= 18
                  ? 'md:col-span-4'
                  : pct >= 10
                    ? 'md:col-span-3'
                    : 'md:col-span-2';
            return (
              <div
                key={node.id}
                className={`${spanClass} rounded-xl border border-white/10 p-3.5 flex flex-col justify-between min-h-[96px]`}
                style={{
                  backgroundColor: `${node.color}18`,
                  borderColor: `${node.color}40`,
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-medium text-white leading-tight">
                    {node.name}
                  </span>
                  <span className="font-mono tabular-nums text-xs text-slate-300 shrink-0">
                    {pct}%
                  </span>
                </div>
                <div className="mt-3">
                  <div className="font-mono tabular-nums text-lg font-semibold text-white">
                    {node.sizeGb} GB
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 truncate">
                    {node.path}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Split: Smart Cleanup + Duplicate Detector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section
          aria-label="Smart Cleanup Candidates"
          className="lg:col-span-7 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-4 mb-4">
              <h3 className="text-base font-display font-semibold text-white">
                Smart Cleanup
              </h3>
              <span className="font-mono tabular-nums text-sm font-semibold text-[#00E676]">
                {reclaimableGb} GB Recoverable
              </span>
            </div>

            <div className="divide-y divide-white/[0.07]">
              {state.cleanupCandidates.map((item) => (
                <label
                  key={item.id}
                  className="py-3.5 first:pt-0 last:pb-0 flex items-center justify-between gap-4 cursor-pointer"
                >
                  <span className="flex items-start gap-3 min-w-0">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      disabled={item.cleaned}
                      onChange={() => onToggleCandidate(item.id)}
                      className="mt-1 rounded border-white/20 bg-[#0B1020] accent-[#4F8CFF]"
                    />
                    <span className="block min-w-0">
                      <span className="text-sm font-medium text-white flex items-center gap-2">
                        <span className={item.cleaned ? 'line-through text-slate-500' : ''}>
                          {item.label}
                        </span>
                        {item.cleaned && (
                          <span className="text-xs text-[#00E676]">Cleared</span>
                        )}
                      </span>
                      <span className="block text-xs text-slate-400 mt-0.5">{item.detail}</span>
                    </span>
                  </span>
                  <span className="font-mono tabular-nums text-sm font-medium text-white shrink-0">
                    {item.cleaned ? '0.0 GB' : `${item.sizeGb} GB`}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-white/[0.07] flex items-center justify-between gap-4">
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              Selected: {selectedGb.toFixed(1)} GB
            </span>
            <button
              type="button"
              onClick={() => onCleanSelected()}
              disabled={reclaimableGb === 0}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              {reclaimableGb > 0 ? 'Clean Now' : 'Storage Clean'}
            </button>
          </div>
        </section>

        <section
          aria-label="Duplicate Files Detected"
          className="lg:col-span-5 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6"
        >
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2">
              <CopyMinus className="w-4 h-4 text-[#FFB74D]" aria-hidden="true" />
              <h3 className="text-base font-display font-semibold text-white">
                Duplicate Files
              </h3>
            </div>
            <span className="font-mono tabular-nums text-xs text-slate-400">
              {unresolvedDuplicates.length} detected
            </span>
          </div>

          {unresolvedDuplicates.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <CheckCircle2 className="w-7 h-7 text-[#00E676] mx-auto" aria-hidden="true" />
              <p className="text-sm text-white font-medium">Zero duplicate clutter</p>
              <p className="text-xs text-slate-400">
                All redundant file copies have been merged or purged.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.07]">
              {state.duplicates.map((dup) => (
                <div
                  key={dup.id}
                  className="py-3.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">
                      {dup.duplicateName}
                    </div>
                    <div className="text-xs text-slate-400 truncate">
                      Matches {dup.originalName} · {dup.location}
                    </div>
                  </div>
                  <span className="font-mono tabular-nums text-xs text-[#FFB74D] shrink-0">
                    {dup.resolved ? 'Purged' : `${dup.sizeMb} MB`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
