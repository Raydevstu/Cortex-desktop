'use client';

import { useState } from 'react';
import { Bell, CheckCircle2, Download, FileText, Microscope } from 'lucide-react';
import type { CortexState } from '@/lib/cortex-types';
import {
  computeBootTimeSummary,
  computeDiskPct,
  computeHealthBreakdown,
  computeRamPct,
  computeReclaimableStorageGb,
} from '@/lib/cortex-engine';

interface AlertsReportsViewProps {
  state: CortexState;
  onDismissAlert: (alertId: string) => void;
  onOptimizeAll: () => void;
  onCleanStorage: () => void;
  onOrganizeDesktop: () => void;
  onResolveIncident: (incidentId: string) => void;
  onInvestigate: (focusIncidentId?: string) => void;
}

export function AlertsReportsView({
  state,
  onDismissAlert,
  onOptimizeAll,
  onCleanStorage,
  onOrganizeDesktop,
  onResolveIncident,
  onInvestigate,
}: AlertsReportsViewProps) {
  const [reportGeneratedAt, setReportGeneratedAt] = useState<string | null>(null);

  const health = computeHealthBreakdown(state);
  const ramPct = computeRamPct(state.metrics);
  const diskPct = computeDiskPct(state.metrics);
  const boot = computeBootTimeSummary(state);
  const reclaimableGb = computeReclaimableStorageGb(state);

  const handleDownloadReport = () => {
    const payload = {
      generatedAt: new Date().toISOString(),
      activeGoal: state.activeGoal,
      systemHealth: health,
      metrics: state.metrics,
      ramPct,
      diskPct,
      bootTimeSeconds: boot.currentBootSec,
      reclaimableStorageGb: reclaimableGb,
      activeAlerts: state.alerts.filter((a) => !a.resolved),
      incidents: state.incidents,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `cortexos-report-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setReportGeneratedAt(new Date().toLocaleTimeString([], { hour12: false }));
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-display font-semibold text-white">
            Alerts &amp; AI Incident Center
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Structured incident post-mortems, root-cause diagnostics, and exportable
            telemetry reports
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadReport}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          Export Performance Report
        </button>
      </section>

      {reportGeneratedAt && (
        <div className="rounded-xl bg-[#00E676]/10 border border-[#00E676]/30 px-4 py-2.5 text-xs text-[#00E676]">
          Performance snapshot exported at {reportGeneratedAt} · Health {health.score}/100 ·
          RAM {ramPct}% · Disk {diskPct}%
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Alert Center */}
        <section
          aria-label="Notification Center"
          className="lg:col-span-5 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#FFB74D]" aria-hidden="true" />
            <h3 className="text-base font-display font-semibold text-white">
              Notification Center
            </h3>
          </div>

          <div className="divide-y divide-white/[0.07]">
            {state.alerts.map((alert) => (
              <div key={alert.id} className="py-3.5 first:pt-0 last:pb-0 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-xs font-medium ${
                      alert.resolved
                        ? 'text-[#00E676]'
                        : alert.severity === 'High'
                          ? 'text-[#FF5252]'
                          : 'text-[#FFB74D]'
                    }`}
                  >
                    {alert.resolved ? 'Resolved' : `${alert.severity} Priority`}
                  </span>
                  <span className="font-mono text-xs text-slate-500">
                    {alert.timestamp}
                  </span>
                </div>
                <div className="text-sm font-medium text-white">{alert.title}</div>
                <p className="text-xs text-slate-400">{alert.detail}</p>

                {!alert.resolved && (
                  <div className="flex items-center gap-2 pt-1">
                    {alert.suggestedAction && (
                      <button
                        type="button"
                        onClick={() => {
                          const t = alert.suggestedAction!.type;
                          if (t === 'clean_storage') onCleanStorage();
                          else if (t === 'organize_desktop') onOrganizeDesktop();
                          else onOptimizeAll();
                        }}
                        className="px-3 py-1 text-xs font-medium text-white bg-[#4F8CFF]/20 hover:bg-[#4F8CFF]/35 border border-[#4F8CFF]/40 rounded-md transition-colors whitespace-nowrap"
                      >
                        {alert.suggestedAction.label}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDismissAlert(alert.id)}
                      className="px-2.5 py-1 text-xs text-slate-400 hover:text-white rounded-md hover:bg-white/[0.05] transition-colors"
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Datadog-style AI Incident Center */}
        <section
          aria-label="AI Incident Center"
          data-testid="ai-incident-center"
          className="lg:col-span-7 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
              <h3 className="text-base font-display font-semibold text-white">
                AI Incident Center
              </h3>
              <span className="font-mono tabular-nums text-xs text-slate-400">
                · {state.incidents.filter((i) => i.status === 'Monitoring').length} active
              </span>
            </div>
            <button
              type="button"
              onClick={() =>
                onInvestigate(
                  state.incidents.find((i) => i.status === 'Monitoring')?.id ??
                    state.incidents[0]?.id,
                )
              }
              data-testid="investigate-pc-alerts-incident-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#4F8CFF]/20 hover:bg-[#4F8CFF]/30 border border-[#4F8CFF]/40 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Microscope className="w-3.5 h-3.5 text-[#4F8CFF]" aria-hidden="true" />
              Investigate My PC
            </button>
          </div>

          <div className="space-y-3">
            {state.incidents.map((inc) => (
              <article
                key={inc.id}
                className="rounded-xl bg-[#0B1020]/70 border border-white/[0.08] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                    <span className="font-semibold text-[#4F8CFF]">
                      {inc.incidentCode}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400">Detected: {inc.timestamp}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span
                      className={
                        inc.severity === 'High' ? 'text-[#FF5252]' : 'text-[#FFB74D]'
                      }
                    >
                      Severity: {inc.severity}
                    </span>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-mono font-medium ${
                      inc.status === 'Resolved' ? 'text-[#00E676]' : 'text-[#FFB74D]'
                    }`}
                  >
                    {inc.status === 'Resolved' && (
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {inc.status}
                  </span>
                </div>

                <div>
                  <div className="text-sm font-semibold text-white">{inc.title}</div>
                  <div className="text-xs text-slate-300 mt-1">
                    Root Cause: <span className="text-white">{inc.rootCause}</span>
                  </div>
                  <div className="text-xs font-mono text-slate-400 mt-1">
                    Affected Processes:{' '}
                    <span className="text-slate-200">{inc.affectedProcesses.join(', ')}</span>
                  </div>
                </div>

                <div className="pt-2.5 border-t border-white/[0.07] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-400">
                    <span>Impact: {inc.impactSummary}</span>
                    <span>Duration: {inc.duration}</span>
                    <span
                      className={
                        inc.autoResolved ? 'text-[#00E676]' : 'text-[#FFB74D]'
                      }
                    >
                      Auto Resolved: {inc.autoResolved ? 'YES' : 'NO'}
                    </span>
                  </div>

                  {inc.status === 'Monitoring' && (
                    <button
                      type="button"
                      onClick={() => onResolveIncident(inc.id)}
                      className="px-3 py-1 text-xs font-sans font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      Resolve Incident
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
