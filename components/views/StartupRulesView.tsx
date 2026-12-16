'use client';

import { useState } from 'react';
import { CheckCircle2, Gauge, Play, Plus, ShieldCheck, Workflow } from 'lucide-react';
import type {
  AutomationRule,
  CortexState,
  SystemDecisionItem,
} from '@/lib/cortex-types';
import {
  computeBootTimeSummary,
  computeSystemDecisions,
} from '@/lib/cortex-engine';

interface StartupRulesViewProps {
  state: CortexState;
  onToggleStartup: (appId: string) => void;
  onToggleRule: (ruleId: string) => void;
  onTriggerRule: (ruleId: string) => void;
  onAddRule: (rule: Omit<AutomationRule, 'id' | 'triggerCount'>) => void;
  onApplyDecision: (decision: SystemDecisionItem) => void;
}

export function StartupRulesView({
  state,
  onToggleStartup,
  onToggleRule,
  onTriggerRule,
  onAddRule,
  onApplyDecision,
}: StartupRulesViewProps) {
  const [ruleName, setRuleName] = useState('');
  const [metric, setMetric] = useState<AutomationRule['triggerMetric']>('ram');
  const [threshold, setThreshold] = useState('85');
  const [actionType, setActionType] = useState<AutomationRule['actionType']>('optimize_ram');
  const [formError, setFormError] = useState<string | null>(null);

  const boot = computeBootTimeSummary(state);
  const decisions = computeSystemDecisions(state);

  const handleCreateRule = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = ruleName.trim();
    const parsedThreshold = Number(threshold);

    if (!trimmed) {
      setFormError('Enter a clear name for the automation rule.');
      return;
    }
    if (Number.isNaN(parsedThreshold) || parsedThreshold <= 0) {
      setFormError('Enter a valid positive threshold value.');
      return;
    }

    const conditionMap: Record<AutomationRule['triggerMetric'], string> = {
      ram: `When RAM exceeds ${parsedThreshold}%`,
      disk: `When disk usage exceeds ${parsedThreshold}%`,
      cpu: `When CPU stays above ${parsedThreshold}%`,
      leak: `When process heap exceeds ${parsedThreshold} GB`,
    };
    const actionMap: Record<AutomationRule['actionType'], string> = {
      optimize_ram: 'Suspend idle browser tabs and reclaim RAM',
      clean_temp: 'Clear Windows Temp and shader cache',
      isolate_leak: 'Restart leaking extension host',
      alert_user: 'Send Mission Control priority alert',
    };

    onAddRule({
      name: trimmed,
      triggerMetric: metric,
      conditionText: conditionMap[metric],
      thresholdValue: parsedThreshold,
      actionText: actionMap[actionType],
      actionType,
      enabled: true,
    });
    setRuleName('');
    setFormError(null);
  };

  return (
    <div className="space-y-6">
      {/* System Decision Engine */}
      <section
        aria-label="System Decision Engine"
        data-testid="system-decision-engine"
        className="rounded-2xl bg-[#121A2F]/85 border border-white/[0.09] p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-white/[0.07]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#00E676]/15 border border-[#00E676]/30 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-[#00E676]" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-display font-semibold text-white">
                System Decision Engine
              </h2>
              <p className="text-xs text-slate-400">
                Confidence-scored operator recommendations for startup items, cache deletion,
                and process recovery
              </p>
            </div>
          </div>
          <span className="font-mono tabular-nums text-xs text-slate-400">
            {decisions.filter((d) => !d.applied).length} pending decisions
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {decisions.map((decision) => (
            <article
              key={decision.id}
              className="rounded-xl bg-[#0B1020]/70 border border-white/[0.08] p-4 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                  <span
                    className={
                      decision.applied
                        ? 'text-[#00E676] font-medium'
                        : 'text-[#4F8CFF] font-medium'
                    }
                  >
                    Confidence: {decision.confidencePct}%
                  </span>
                  <span className="text-[#00E676]">{decision.expectedGain}</span>
                </div>
                <h3 className="text-sm font-semibold text-white leading-snug">
                  {decision.question}
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {decision.rationale}
                </p>
              </div>

              <div className="pt-3 border-t border-white/[0.07] flex items-center justify-between gap-2">
                <span className="text-xs font-mono text-slate-400">
                  Verdict:{' '}
                  <strong className="text-white">
                    {decision.applied ? 'Applied' : decision.recommendation}
                  </strong>
                </span>
                {decision.applied ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#00E676] whitespace-nowrap">
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Approved
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onApplyDecision(decision)}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Approve Decision
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Startup Optimizer */}
      <section className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/[0.07]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#4F8CFF]/15 border border-[#4F8CFF]/30 flex items-center justify-center shrink-0">
              <Gauge className="w-5 h-5 text-[#4F8CFF]" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-display font-semibold text-white">
                Windows Startup Optimizer
              </h2>
              <p className="text-xs text-slate-400">
                {boot.enabledCount} startup items enabled · Disable high-impact launchers to
                accelerate cold boot
              </p>
            </div>
          </div>

          <div className="flex items-center gap-6 font-mono tabular-nums shrink-0">
            <div>
              <div className="text-xs text-slate-400">Estimated Boot</div>
              <div
                data-testid="boot-time-value"
                className="text-xl font-semibold text-white"
              >
                {boot.currentBootSec}s
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400">Recoverable</div>
              <div className="text-xl font-semibold text-[#00E676]">
                -{boot.potentialSavingsSec}s
              </div>
            </div>
          </div>
        </div>

        <div className="divide-y divide-white/[0.07]">
          {state.startupApps.map((app) => (
            <div
              key={app.id}
              className="py-3.5 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-white">{app.name}</span>
                  <span className="text-xs text-slate-400">{app.publisher}</span>
                  <span
                    className={`text-xs font-medium ${
                      app.impact === 'High'
                        ? 'text-[#FF5252]'
                        : app.impact === 'Moderate'
                          ? 'text-[#FFB74D]'
                          : 'text-[#00E676]'
                    }`}
                  >
                    {app.impact} Impact
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">{app.recommendation}</p>
              </div>

              <div className="flex items-center gap-4 shrink-0">
                <span className="font-mono tabular-nums text-xs text-slate-300">
                  +{app.bootDelaySec}s boot
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={app.enabled}
                  aria-label={`Toggle startup launch for ${app.name}`}
                  onClick={() => onToggleStartup(app.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                    app.enabled
                      ? 'bg-[#4F8CFF]/20 border-[#4F8CFF]/40 text-white hover:bg-[#4F8CFF]/30'
                      : 'bg-white/[0.04] border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  {app.enabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* AI Workflow Automation Engine */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section
          aria-label="Automation Rules"
          className="xl:col-span-7 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Workflow className="w-4 h-4 text-[#00E676]" aria-hidden="true" />
              <h3 className="text-base font-display font-semibold text-white">
                Autonomous Workflow Rules
              </h3>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {state.automationRules.filter((r) => r.enabled).length} active
            </span>
          </div>

          <div className="divide-y divide-white/[0.07]">
            {state.automationRules.map((rule) => (
              <div key={rule.id} className="py-4 first:pt-0 last:pb-0 space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-white">{rule.name}</div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {rule.conditionText} → <span className="text-slate-200">{rule.actionText}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onTriggerRule(rule.id)}
                      aria-label={`Run rule ${rule.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-white/[0.06] hover:bg-white/[0.12] rounded-md transition-colors whitespace-nowrap"
                    >
                      <Play className="w-3 h-3" aria-hidden="true" />
                      Test Run
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      aria-label={`Toggle rule ${rule.name}`}
                      onClick={() => onToggleRule(rule.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        rule.enabled
                          ? 'bg-[#00E676]/15 text-[#00E676]'
                          : 'bg-white/[0.05] text-slate-400'
                      }`}
                    >
                      {rule.enabled ? 'Active' : 'Paused'}
                    </button>
                  </div>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500">
                  Executed {rule.triggerCount} times
                  {rule.lastTriggered ? ` · Last: ${rule.lastTriggered}` : ''}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section
          aria-label="Create Automation Rule"
          className="xl:col-span-5 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6"
        >
          <h3 className="text-base font-display font-semibold text-white mb-4">
            Create Automation Rule
          </h3>

          <form onSubmit={handleCreateRule} className="space-y-4">
            <div>
              <label
                htmlFor="rule-name"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Rule Name
              </label>
              <input
                id="rule-name"
                type="text"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="e.g. Guard Gaming FPS"
                className="w-full px-3 py-2 text-xs bg-[#0B1020]/80 border border-white/10 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#4F8CFF]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="rule-metric"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Trigger Metric
                </label>
                <select
                  id="rule-metric"
                  value={metric}
                  onChange={(e) =>
                    setMetric(e.target.value as AutomationRule['triggerMetric'])
                  }
                  className="w-full px-3 py-2 text-xs bg-[#0B1020] border border-white/10 rounded-lg text-white focus:outline-none focus:border-[#4F8CFF]"
                >
                  <option value="ram">RAM Usage (%)</option>
                  <option value="disk">Disk Used (%)</option>
                  <option value="cpu">CPU Load (%)</option>
                  <option value="leak">Heap Leak (GB)</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="rule-threshold"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Threshold
                </label>
                <input
                  id="rule-threshold"
                  type="number"
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#0B1020]/80 border border-white/10 rounded-lg text-white focus:outline-none focus:border-[#4F8CFF]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="rule-action"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Autonomous Action
              </label>
              <select
                id="rule-action"
                value={actionType}
                onChange={(e) =>
                  setActionType(e.target.value as AutomationRule['actionType'])
                }
                className="w-full px-3 py-2 text-xs bg-[#0B1020] border border-white/10 rounded-lg text-white focus:outline-none focus:border-[#4F8CFF]"
              >
                <option value="optimize_ram">Suspend Idle Browser Tabs</option>
                <option value="clean_temp">Clean Temporary &amp; Cache Files</option>
                <option value="isolate_leak">Restart Leaking Extension Host</option>
                <option value="alert_user">Notify Mission Control</option>
              </select>
            </div>

            {formError && <p className="text-xs text-[#FF5252]">{formError}</p>}

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add Automation Rule
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
