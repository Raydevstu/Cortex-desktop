'use client';

import { useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Cpu, PauseCircle, ShieldAlert, Trash2, Zap } from 'lucide-react';
import type { ProcessChild, ProcessEntry, ProcessRiskTier } from '@/lib/cortex-types';
import { evaluateProcessRisk } from '@/lib/cortex-engine';

interface ProcessNodeData extends Record<string, unknown> {
  title: string;
  subtitle: string;
  ramText: string;
  cpuText: string;
  risk: ProcessRiskTier;
  statusLabel: string;
  isParent: boolean;
  childId?: string;
}

const RISK_STYLES: Record<
  ProcessRiskTier,
  { border: string; bg: string; badge: string }
> = {
  Safe: {
    border: 'border-[#00E676]/50',
    bg: 'bg-[#0B1020]/95',
    badge: 'text-[#00E676]',
  },
  Moderate: {
    border: 'border-[#FFB74D]/60',
    bg: 'bg-[#0B1020]/95',
    badge: 'text-[#FFB74D]',
  },
  Critical: {
    border: 'border-[#FF5252]/75',
    bg: 'bg-[#1D1120]/95',
    badge: 'text-[#FF5252]',
  },
};

function CortexProcessNode({ data, selected }: NodeProps<Node<ProcessNodeData>>) {
  const style = RISK_STYLES[data.risk];
  return (
    <div
      className={`min-w-[200px] max-w-[225px] rounded-xl border px-3.5 py-2.5 shadow-lg transition-shadow ${
        style.border
      } ${style.bg} ${selected ? 'ring-2 ring-[#4F8CFF]' : ''}`}
    >
      {!data.isParent && (
        <Handle
          type="target"
          position={Position.Left}
          className="!w-2 !h-2 !bg-[#4F8CFF] !border-0"
        />
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-white truncate">
          {data.title}
        </span>
        <span className={`text-[10px] font-mono font-medium shrink-0 ${style.badge}`}>
          {data.risk}
        </span>
      </div>
      <div className="text-[11px] text-slate-400 truncate mt-0.5">
        {data.subtitle}
      </div>
      <div className="mt-2 pt-1.5 border-t border-white/[0.08] flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-200">
        <span>RAM: {data.ramText}</span>
        <span>CPU: {data.cpuText}</span>
      </div>
      {data.statusLabel !== 'running' && (
        <div className="mt-1 text-[10px] font-mono text-[#00E676]">
          Status: {data.statusLabel}
        </div>
      )}
      {data.isParent && (
        <Handle
          type="source"
          position={Position.Right}
          className="!w-2 !h-2 !bg-[#4F8CFF] !border-0"
        />
      )}
    </div>
  );
}

const nodeTypes = {
  cortexNode: CortexProcessNode,
};

interface ProcessDependencyGraphProps {
  process: ProcessEntry;
  onChildAction: (
    processId: string,
    childId: string,
    action: 'suspend' | 'kill' | 'optimize',
  ) => void;
}

export function ProcessDependencyGraph({
  process,
  onChildAction,
}: ProcessDependencyGraphProps) {
  const [selectedChildId, setSelectedChildId] = useState<string | null>(
    process.children[0]?.id ?? null,
  );

  const parentEval = evaluateProcessRisk(process);

  const { nodes, edges } = useMemo(() => {
    const childCount = process.children.length;
    const totalHeight = Math.max(1, childCount - 1) * 90;
    const parentY = totalHeight / 2;

    const rootNode: Node<ProcessNodeData> = {
      id: `parent-${process.id}`,
      type: 'cortexNode',
      position: { x: 20, y: parentY },
      data: {
        title: process.executable,
        subtitle: `Risk Score ${parentEval.score}/100 · ${process.childrenCount} threads`,
        ramText: `${process.ramGb} GB`,
        cpuText: `${process.cpuPct}%`,
        risk: parentEval.tier,
        statusLabel: 'running',
        isParent: true,
      },
    };

    const childNodes: Node<ProcessNodeData>[] = process.children.map((child, idx) => ({
      id: child.id,
      type: 'cortexNode',
      position: { x: 320, y: idx * 90 },
      data: {
        title: child.name,
        subtitle: child.role,
        ramText: `${child.ramMb} MB`,
        cpuText: `${child.cpuPct}%`,
        risk: child.risk,
        statusLabel: child.status,
        isParent: false,
        childId: child.id,
      },
    }));

    const graphEdges: Edge[] = process.children.map((child) => ({
      id: `edge-${process.id}-${child.id}`,
      source: `parent-${process.id}`,
      target: child.id,
      animated: child.status === 'running' && child.risk === 'Critical',
      style: {
        stroke:
          child.status !== 'running'
            ? '#334155'
            : child.risk === 'Critical'
              ? '#FF5252'
              : child.risk === 'Moderate'
                ? '#FFB74D'
                : '#00E676',
        strokeWidth: 1.75,
      },
    }));

    return { nodes: [rootNode, ...childNodes], edges: graphEdges };
  }, [process, parentEval.score, parentEval.tier]);

  const activeChild: ProcessChild | undefined =
    process.children.find((c) => c.id === selectedChildId) ?? process.children[0];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
          <h3 className="text-base font-display font-semibold text-white">
            Process Dependency Graph · {process.executable}
          </h3>
        </div>
        <div className="flex items-center gap-4 text-xs font-mono text-slate-400">
          <span className="text-[#00E676]">Safe</span>
          <span className="text-[#FFB74D]">Heavy</span>
          <span className="text-[#FF5252]">Critical</span>
        </div>
      </div>

      <div
        data-testid="process-dependency-flow"
        className="h-[380px] w-full rounded-xl border border-white/[0.08] bg-[#0B1020]/80 overflow-hidden"
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.14 }}
          onNodeClick={(_, node) => {
            if (node.data && typeof node.data.childId === 'string') {
              setSelectedChildId(node.data.childId);
            }
          }}
        >
          <Background color="rgba(148, 163, 184, 0.12)" gap={20} />
          <Controls showInteractive={false} className="!bg-[#121A2F] !border-white/10 !fill-white" />
        </ReactFlow>
      </div>

      {activeChild && (
        <div className="rounded-xl border border-white/[0.08] bg-[#0B1020]/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#4F8CFF] shrink-0" aria-hidden="true" />
              <span className="text-sm font-semibold text-white truncate">
                {activeChild.name}
              </span>
              <span className="font-mono text-xs text-slate-400">
                · {activeChild.status}
              </span>
            </div>
            <p className="text-xs font-mono tabular-nums text-slate-400 mt-1">
              {activeChild.role} · RAM: {activeChild.ramMb} MB · CPU: {activeChild.cpuPct}% ·
              Impact: {activeChild.risk}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={activeChild.status !== 'running'}
              onClick={() => onChildAction(process.id, activeChild.id, 'suspend')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap"
            >
              <PauseCircle className="w-3.5 h-3.5" aria-hidden="true" />
              Suspend
            </button>
            <button
              type="button"
              disabled={activeChild.status !== 'running'}
              onClick={() => onChildAction(process.id, activeChild.id, 'optimize')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap"
            >
              <Zap className="w-3.5 h-3.5" aria-hidden="true" />
              Optimize
            </button>
            <button
              type="button"
              disabled={activeChild.status === 'terminated'}
              onClick={() => onChildAction(process.id, activeChild.id, 'kill')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#FF5252] bg-[#FF5252]/10 hover:bg-[#FF5252]/20 border border-[#FF5252]/30 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              Kill
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
