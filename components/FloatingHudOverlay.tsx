'use client';

import { useState } from 'react';
import { motion } from 'motion/react';
import { Layers, Pin, SlidersHorizontal, X } from 'lucide-react';
import type { HudMode, SystemMetrics } from '@/lib/cortex-types';
import { computeRamPct } from '@/lib/cortex-engine';

interface FloatingHudOverlayProps {
  metrics: SystemMetrics;
  open: boolean;
  onClose: () => void;
}

const HUD_MODES: HudMode[] = ['Minimal', 'Compact', 'Detailed', 'Streamer'];

export function FloatingHudOverlay({
  metrics,
  open,
  onClose,
}: FloatingHudOverlayProps) {
  const [mode, setMode] = useState<HudMode>('Compact');
  const [opacity, setOpacity] = useState<number>(88);
  const [pinned, setPinned] = useState<boolean>(true);
  const [showControls, setShowControls] = useState<boolean>(false);

  if (!open) return null;

  const ramPct = computeRamPct(metrics);

  return (
    <motion.aside
      drag
      dragMomentum={false}
      initial={{ opacity: 0, y: 12, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 10, scale: 0.97 }}
      transition={{ duration: 0.18 }}
      aria-label="Floating Gaming and Productivity HUD"
      style={{ backgroundColor: `rgba(11, 16, 32, ${opacity / 100})` }}
      className="fixed bottom-5 right-5 z-50 w-72 sm:w-80 rounded-2xl border border-white/15 backdrop-blur-xl shadow-2xl p-4 text-slate-100 cursor-grab active:cursor-grabbing"
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
          <span className="text-xs font-semibold tracking-wide text-white whitespace-nowrap">
            Cortex HUD · {mode}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPinned((p) => !p)}
            aria-label={pinned ? 'Unpin HUD from top' : 'Pin HUD always on top'}
            aria-pressed={pinned}
            className={`p-1.5 rounded-md transition-colors ${
              pinned
                ? 'text-[#4F8CFF] bg-[#4F8CFF]/15'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Pin className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowControls((s) => !s)}
            aria-label="Configure HUD mode and opacity"
            aria-expanded={showControls}
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Floating HUD"
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {showControls && (
        <div className="py-3 border-b border-white/10 space-y-3">
          <div className="grid grid-cols-4 gap-1 bg-white/[0.04] p-1 rounded-lg">
            {HUD_MODES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`py-1 px-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === m
                    ? 'bg-[#4F8CFF] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <label className="flex items-center justify-between gap-3 text-xs text-slate-300">
            <span className="whitespace-nowrap">Opacity</span>
            <input
              type="range"
              min={45}
              max={98}
              value={opacity}
              onChange={(e) => setOpacity(Number(e.target.value))}
              aria-label="HUD glass opacity"
              className="w-32 accent-[#4F8CFF]"
            />
            <span className="font-mono tabular-nums w-9 text-right text-slate-400">
              {opacity}%
            </span>
          </label>
        </div>
      )}

      <div className="pt-3 space-y-2 font-mono tabular-nums text-xs">
        <div className="flex items-center justify-between">
          <span className="text-slate-400">FPS</span>
          <span className="text-sm font-semibold text-[#00E676]">
            {metrics.fps}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-slate-400">CPU</span>
          <span className="text-white">
            {metrics.cpuPct}%
            {mode !== 'Minimal' && (
              <span className="text-slate-400"> · {metrics.cpuTempC}°C</span>
            )}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-slate-400">GPU</span>
          <span className="text-white">
            {metrics.gpuPct}%
            {mode !== 'Minimal' && (
              <span className="text-slate-400"> · {metrics.gpuTempC}°C</span>
            )}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-slate-400">RAM</span>
          <span className={ramPct > 78 ? 'text-[#FFB74D]' : 'text-white'}>
            {ramPct}% · {metrics.ramUsedGb} GB
          </span>
        </div>

        {(mode === 'Detailed' || mode === 'Streamer') && (
          <>
            <div className="flex items-center justify-between pt-1 border-t border-white/[0.06]">
              <span className="text-slate-400">VRAM</span>
              <span className="text-white">
                {metrics.gpuVramUsedGb} / {metrics.gpuVramTotalGb} GB
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">NET</span>
              <span className="text-white">
                {metrics.networkDownMbps} Mbps ↓ · {metrics.networkUpMbps} ↑
              </span>
            </div>
          </>
        )}

        {mode === 'Streamer' && (
          <div className="flex items-center justify-between pt-1 border-t border-white/[0.06] text-[11px] text-slate-400">
            <span>Frame Pacing</span>
            <span className="text-[#00E676]">6.9 ms · Locked</span>
          </div>
        )}
      </div>
    </motion.aside>
  );
}
