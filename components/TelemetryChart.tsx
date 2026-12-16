'use client';

import { useState } from 'react';
import type { TelemetryPoint } from '@/lib/cortex-types';

interface SeriesConfig {
  key: 'cpu' | 'ram' | 'gpu' | 'disk' | 'networkMbps';
  label: string;
  color: string;
  unit: string;
}

interface TelemetryChartProps {
  data: TelemetryPoint[];
  series: SeriesConfig[];
  height?: number;
  maxValue?: number;
  ariaLabel?: string;
}

export function TelemetryChart({
  data,
  series,
  height = 210,
  maxValue = 100,
  ariaLabel = 'System performance telemetry chart',
}: TelemetryChartProps) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <div
        className="flex items-center justify-center border border-white/[0.08] rounded-xl bg-[#0B1020]/50 text-sm text-slate-400"
        style={{ height }}
      >
        No telemetry samples recorded for this window.
      </div>
    );
  }

  const width = 680;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const getX = (idx: number) =>
    data.length === 1
      ? padLeft + innerW / 2
      : padLeft + (idx / (data.length - 1)) * innerW;

  const getY = (val: number) => {
    const ratio = Math.min(1, Math.max(0, val / maxValue));
    return padTop + innerH - ratio * innerH;
  };

  const buildPath = (key: SeriesConfig['key']) =>
    data
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${getX(idx).toFixed(1)} ${getY(pt[key]).toFixed(1)}`)
      .join(' ');

  const buildAreaPath = (key: SeriesConfig['key']) => {
    const line = buildPath(key);
    const lastX = getX(data.length - 1).toFixed(1);
    const firstX = getX(0).toFixed(1);
    const baseY = (padTop + innerH).toFixed(1);
    return `${line} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`;
  };

  const activeIndex = hoverIndex !== null && data[hoverIndex] ? hoverIndex : data.length - 1;
  const activePoint = data[activeIndex];

  return (
    <div className="w-full select-none">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
          {series.map((s) => (
            <div key={s.key} className="flex items-center gap-2">
              <span
                className="inline-block w-2.5 h-0.5 rounded-full"
                style={{ backgroundColor: s.color }}
                aria-hidden="true"
              />
              <span className="text-slate-400">{s.label}</span>
              <span className="font-mono tabular-nums font-medium text-white">
                {activePoint[s.key]}
                {s.unit}
              </span>
            </div>
          ))}
        </div>
        <span className="font-mono tabular-nums text-xs text-slate-400">
          Sample: {activePoint.label}
        </span>
      </div>

      <div className="relative w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto block"
          role="img"
          aria-label={ariaLabel}
          onMouseLeave={() => setHoverIndex(null)}
        >
          <defs>
            {series.map((s) => (
              <linearGradient
                key={`grad-${s.key}`}
                id={`grad-${s.key}-${height}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={s.color} stopOpacity="0.22" />
                <stop offset="100%" stopColor={s.color} stopOpacity="0.0" />
              </linearGradient>
            ))}
          </defs>

          {[0, 25, 50, 75, 100].map((tick) => {
            const y = getY((tick / 100) * maxValue);
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="rgba(148, 163, 184, 0.1)"
                  strokeDasharray="3 4"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  {Math.round((tick / 100) * maxValue)}
                </text>
              </g>
            );
          })}

          {series.map((s, idx) => (
            <g key={s.key}>
              {idx === 0 && (
                <path
                  d={buildAreaPath(s.key)}
                  fill={`url(#grad-${s.key}-${height})`}
                />
              )}
              <path
                d={buildPath(s.key)}
                fill="none"
                stroke={s.color}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          ))}

          {/* Active hover guide line */}
          <line
            x1={getX(activeIndex)}
            y1={padTop}
            x2={getX(activeIndex)}
            y2={padTop + innerH}
            stroke="rgba(148, 163, 184, 0.25)"
            strokeWidth="1"
          />

          {series.map((s) => (
            <circle
              key={`dot-${s.key}`}
              cx={getX(activeIndex)}
              cy={getY(activePoint[s.key])}
              r="3.5"
              fill={s.color}
              stroke="#0B1020"
              strokeWidth="1.5"
            />
          ))}

          {/* X axis labels */}
          {data.map((pt, idx) => (
            <text
              key={`${pt.label}-${idx}`}
              x={getX(idx)}
              y={height - 6}
              textAnchor="middle"
              className="fill-slate-400 text-[10px] font-mono tabular-nums"
            >
              {pt.label}
            </text>
          ))}

          {/* Interactive column hit zones */}
          {data.map((pt, idx) => {
            const stepW = innerW / Math.max(1, data.length - 1);
            const x = Math.max(padLeft, getX(idx) - stepW / 2);
            return (
              <rect
                key={`hit-${pt.label}-${idx}`}
                x={x}
                y={padTop}
                width={stepW}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHoverIndex(idx)}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

interface MiniSparklineProps {
  values: number[];
  color: string;
  max?: number;
}

export function MiniSparkline({ values, color, max = 100 }: MiniSparklineProps) {
  if (values.length < 2) return null;
  const w = 110;
  const h = 32;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - Math.min(1, Math.max(0, v / max)) * (h - 6) - 3;
      return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-24 h-8 shrink-0" aria-hidden="true">
      <path
        d={pts}
        fill="none"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
