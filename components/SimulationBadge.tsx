'use client';

export function SimulationBadge() {
  return (
    <span
      data-testid="simulation-badge"
      title="All telemetry is generated locally for demo purposes. No real system data is collected."
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FFB74D]/15 border border-[#FFB74D]/40 text-[#FFB74D] text-[11px] font-mono font-semibold tracking-wider uppercase whitespace-nowrap shrink-0 cursor-help"
    >
      <span
        className="w-1.5 h-1.5 rounded-full bg-[#FFB74D]"
        aria-hidden="true"
      />
      SIMULATED DATA
    </span>
  );
}
