'use client';

import { CheckCircle2, FolderKanban, FolderTree, Sparkles } from 'lucide-react';
import type { CortexState } from '@/lib/cortex-types';

interface DesktopAiViewProps {
  state: CortexState;
  onOrganizeDesktop: () => void;
}

export function DesktopAiView({ state, onOrganizeDesktop }: DesktopAiViewProps) {
  const totalFiles = state.desktopBuckets.reduce((sum, b) => sum + b.fileCount, 0);
  const totalSizeGb = state.desktopBuckets
    .reduce((sum, b) => sum + b.sizeGb, 0)
    .toFixed(1);

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg font-display font-semibold text-white">
              Desktop Organizer
            </h2>
            <span
              className={`text-xs font-medium px-2 py-0.5 rounded-md ${
                state.desktopOrganized
                  ? 'bg-[#00E676]/15 text-[#00E676]'
                  : 'bg-[#FFB74D]/15 text-[#FFB74D]'
              }`}
            >
              {state.desktopOrganized ? 'Organized' : 'Scan Complete'}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Scanned Desktop, Downloads &amp; Documents · {totalFiles} files grouped into 4
            semantic categories ({totalSizeGb} GB)
          </p>
        </div>

        <button
          type="button"
          onClick={onOrganizeDesktop}
          disabled={state.desktopOrganized}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          {state.desktopOrganized ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-[#00E676]" aria-hidden="true" />
              Desktop Organized
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" aria-hidden="true" />
              Organize Desktop
            </>
          )}
        </button>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Detected Category Breakdown */}
        <section
          aria-label="Desktop File Categories"
          className="lg:col-span-7 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderKanban className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
              <h3 className="text-base font-display font-semibold text-white">
                Detected File Clusters
              </h3>
            </div>
            <span className="font-mono tabular-nums text-xs text-slate-400">
              Potential Cleanup: {totalSizeGb} GB
            </span>
          </div>

          <div className="divide-y divide-white/[0.07]">
            {state.desktopBuckets.map((bucket) => (
              <div
                key={bucket.id}
                className="py-4 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-white">{bucket.name}</span>
                    <span className="font-mono text-xs text-[#4F8CFF]">
                      {bucket.targetPath}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 font-mono truncate mt-1">
                    {bucket.sampleFiles.join(' · ')}
                  </p>
                </div>

                <div className="text-right font-mono tabular-nums shrink-0">
                  <div className="text-sm font-semibold text-white">
                    {bucket.fileCount} files
                  </div>
                  <div className="text-xs text-slate-400">{bucket.sizeGb} GB</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Recommended Folder Architecture */}
        <section
          aria-label="Recommended Desktop Layout"
          className="lg:col-span-5 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center gap-2 mb-4">
              <FolderTree className="w-4 h-4 text-[#00E676]" aria-hidden="true" />
              <h3 className="text-base font-display font-semibold text-white">
                {state.desktopOrganized ? 'Active Desktop Layout' : 'Recommended Layout'}
              </h3>
            </div>

            <pre className="font-mono text-xs text-slate-300 bg-[#0B1020]/70 border border-white/[0.06] rounded-xl p-4 leading-relaxed overflow-x-auto">
{`/Desktop
 ├─ Work        (82 docs · 0.8 GB)
 ├─ Media       (31 videos · 3.4 GB)
 ├─ Screenshots (204 captures · 2.9 GB)
 ├─ Projects    (17 repos · 2.1 GB)
 └─ Archive     (auto-aged > 90 days)`}
            </pre>

            <p className="text-xs text-slate-400 mt-4 leading-relaxed">
              {state.desktopOrganized
                ? 'All 334 desktop files have been moved into their semantic directories and desktop duplicates have been consolidated.'
                : 'Executing Desktop Organization moves scattered files into structured directories without breaking project shortcuts.'}
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
