import type {
  AutomationRule,
  CortexState,
  DigitalTwinStatusSummary,
  GoalMode,
  HealthFactor,
  ProcessEntry,
  ProcessRiskEvaluation,
  ProcessRiskTier,
  RootCauseInsightReport,
  SystemDecisionItem,
  SystemMetrics,
  TelemetryPoint,
  TimeRange,
  TimelineIncidentWindow,
  TimelineMarkerCategory,
  TimelineSnapshot,
  TwinComparisonDelta,
  WhatChangedSummary,
} from './cortex-types';
import { isIncidentConditionCleared } from './incident-engine';

let uidCounter = 0;

function nextUid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${Date.now()}-${uidCounter}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function buildSeries(
  labels: string[],
  baseCpu: number,
  baseRam: number,
  baseGpu: number,
  baseDisk: number,
  baseNet: number,
  variance: number,
): TelemetryPoint[] {
  return labels.map((label, idx) => {
    const wave = Math.sin(idx * 0.85) * variance + Math.cos(idx * 0.4) * (variance * 0.45);
    return {
      label,
      cpu: Math.round(clamp(baseCpu + wave, 8, 96)),
      ram: Math.round(clamp(baseRam + wave * 0.45, 22, 95)),
      gpu: Math.round(clamp(baseGpu + wave * 0.8, 6, 94)),
      disk: Math.round(clamp(baseDisk + (idx / labels.length) * 1.8, 15, 98)),
      networkMbps: Math.round(clamp(baseNet + wave * 1.4, 4, 240)),
    };
  });
}

export const LIVE_TWIN_RING_CAPACITY = 60;

export interface TwinArchiveStats {
  count: number;
  oldestIso?: string;
  newestIso?: string;
}

export const SSR_SEED_ANCHOR_MS = Date.UTC(2026, 11, 16, 22, 0, 0);

export interface ClockFormatOptions {
  locale?: string;
  timeZone?: string;
}

function formatClockTimeLabel(ms: number, opts?: ClockFormatOptions): string {
  return new Date(ms).toLocaleTimeString(opts?.locale ?? [], {
    hour: 'numeric',
    minute: '2-digit',
    ...(opts?.timeZone ? { timeZone: opts.timeZone } : {}),
  });
}

function formatClockOffset(ms: number, opts?: ClockFormatOptions): string {
  return new Date(ms).toLocaleTimeString(opts?.locale ?? [], {
    hour12: false,
    ...(opts?.timeZone ? { timeZone: opts.timeZone } : {}),
  });
}

function formatDurationSpan(spanMs: number): string {
  if (!Number.isFinite(spanMs) || spanMs <= 0) return '< 1m span';
  const totalMinutes = Math.round(spanMs / 60_000);
  if (totalMinutes < 1) return '< 1m span';
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h span`;
  if (hours > 0) return `${hours}h ${mins}m span`;
  return `${mins}m span`;
}

export function createInitialCortexState(
  now: number = Date.now(),
  formatOpts?: ClockFormatOptions,
): CortexState {
  const baselineMs = now - 4 * 60 * 60 * 1000;
  const frameMs = [
    baselineMs,
    baselineMs + 75 * 60_000,
    baselineMs + 82 * 60_000,
    baselineMs + 90 * 60_000,
    baselineMs + 95 * 60_000,
    baselineMs + 104 * 60_000,
    baselineMs + 112 * 60_000,
    baselineMs + 120 * 60_000,
  ] as const;
  const frameLabels = frameMs.map((ms) => formatClockTimeLabel(ms, formatOpts));
  const frameIsos = frameMs.map((ms) => new Date(ms).toISOString());

  const initialMetrics: SystemMetrics = {
    cpuPct: 42,
    cpuTempC: 58,
    cpuFreqGhz: 4.65,
    cpuPowerWatts: 48,
    ramTotalGb: 32,
    ramUsedGb: 21.8,
    ramCachedGb: 4.4,
    gpuPct: 25,
    gpuVramUsedGb: 3.4,
    gpuVramTotalGb: 12,
    gpuTempC: 52,
    fps: 144,
    diskTotalGb: 1000,
    diskUsedGb: 720,
    diskReadMbps: 340,
    diskWriteMbps: 128,
    ssdHealthPct: 97,
    networkDownMbps: 80,
    networkUpMbps: 18,
  };

  const ramPct = Math.round((initialMetrics.ramUsedGb / initialMetrics.ramTotalGb) * 100);
  const diskPct = Math.round((initialMetrics.diskUsedGb / initialMetrics.diskTotalGb) * 100);

  return {
    activeGoal: 'Balanced',
    metrics: initialMetrics,
    timeSeries: {
      '1m': buildSeries(
        ['-55s', '-45s', '-35s', '-25s', '-15s', '-10s', '-5s', 'Now'],
        initialMetrics.cpuPct,
        ramPct,
        initialMetrics.gpuPct,
        diskPct,
        initialMetrics.networkDownMbps,
        6,
      ),
      '15m': buildSeries(
        ['-15m', '-12m', '-10m', '-8m', '-6m', '-4m', '-2m', 'Now'],
        44,
        ramPct - 2,
        28,
        diskPct,
        74,
        9,
      ),
      '1h': buildSeries(
        ['-60m', '-50m', '-40m', '-30m', '-20m', '-10m', '-5m', 'Now'],
        47,
        ramPct - 4,
        31,
        diskPct,
        68,
        12,
      ),
      '24h': buildSeries(
        ['00:00', '04:00', '08:00', '12:00', '16:00', '18:00', '20:00', 'Now'],
        38,
        ramPct - 6,
        29,
        diskPct - 1,
        55,
        16,
      ),
      '7d': buildSeries(
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Today'],
        40,
        ramPct - 5,
        33,
        diskPct - 3,
        62,
        14,
      ),
    },
    processes: [
      {
        id: 'chrome',
        name: 'Google Chrome',
        executable: 'chrome.exe',
        ramGb: 2.8,
        cpuPct: 9,
        diskIoMbps: 42,
        networkMbps: 34,
        startupEffectSec: 4,
        energyImpact: 'High',
        childrenCount: 23,
        children: [
          {
            id: 'c1',
            name: 'Renderer 1 · Figma Workspace',
            ramMb: 600,
            cpuPct: 4.2,
            role: 'Active WebGL Canvas',
            risk: 'Moderate',
            status: 'running',
          },
          {
            id: 'c2',
            name: 'Renderer 2 · 17 Idle Tabs',
            ramMb: 1120,
            cpuPct: 2.8,
            role: 'Suspended Candidate',
            risk: 'Critical',
            status: 'running',
          },
          {
            id: 'c3',
            name: 'GPU Process',
            ramMb: 640,
            cpuPct: 1.3,
            role: 'Compositor',
            risk: 'Moderate',
            status: 'running',
          },
          {
            id: 'c4',
            name: 'Extensions Worker (12 Active)',
            ramMb: 440,
            cpuPct: 0.7,
            role: 'Background Script',
            risk: 'Safe',
            status: 'running',
          },
        ],
        aiCause: '22 tabs open · 7 sleeping tabs disabled · 12 extensions active',
        impact: 'High',
        recommendation: 'Suspend inactive tabs',
        estimatedSavingsGb: 1.4,
        estimatedCpuReliefPct: 5,
        isLeakSuspected: false,
        memoryTrendGb: [1.9, 2.2, 2.5, 2.8],
        optimized: false,
      },
      {
        id: 'vscode',
        name: 'Visual Studio Code',
        executable: 'Code.exe',
        ramGb: 4.1,
        cpuPct: 6,
        diskIoMbps: 64,
        networkMbps: 6,
        startupEffectSec: 2,
        energyImpact: 'High',
        childrenCount: 11,
        children: [
          {
            id: 'v1',
            name: 'Extension Host (TypeScript LS)',
            ramMb: 2450,
            cpuPct: 4.1,
            role: 'Memory Leak Trend',
            risk: 'Critical',
            status: 'running',
          },
          {
            id: 'v2',
            name: 'Electron Main Window',
            ramMb: 980,
            cpuPct: 1.2,
            role: 'UI Process',
            risk: 'Moderate',
            status: 'running',
          },
          {
            id: 'v3',
            name: 'PTY Host Terminal',
            ramMb: 670,
            cpuPct: 0.7,
            role: 'Shell Worker',
            risk: 'Safe',
            status: 'running',
          },
        ],
        aiCause: 'Extension Host climbing continuously (2.0 GB → 4.1 GB in 90 min)',
        impact: 'High',
        recommendation: 'Restart extension host & prune stale TS server',
        estimatedSavingsGb: 2.1,
        estimatedCpuReliefPct: 4,
        isLeakSuspected: true,
        memoryTrendGb: [2.0, 2.7, 3.4, 4.1],
        optimized: false,
      },
      {
        id: 'teams',
        name: 'Microsoft Teams',
        executable: 'ms-teams.exe',
        ramGb: 1.6,
        cpuPct: 4,
        diskIoMbps: 18,
        networkMbps: 12,
        startupEffectSec: 8,
        energyImpact: 'Medium',
        childrenCount: 9,
        children: [
          {
            id: 't1',
            name: 'Background WebView2 Renderer',
            ramMb: 920,
            cpuPct: 2.4,
            role: 'Idle Renderer',
            risk: 'Critical',
            status: 'running',
          },
          {
            id: 't2',
            name: 'Media Telemetry Service',
            ramMb: 680,
            cpuPct: 1.6,
            role: 'Background',
            risk: 'Safe',
            status: 'running',
          },
        ],
        aiCause: 'Background WebView2 renderer idle with cached media buffers',
        impact: 'Moderate',
        recommendation: 'Close Teams background renderer',
        estimatedSavingsGb: 0.9,
        estimatedCpuReliefPct: 3,
        isLeakSuspected: false,
        memoryTrendGb: [1.2, 1.4, 1.5, 1.6],
        optimized: false,
      },
      {
        id: 'discord',
        name: 'Discord',
        executable: 'Discord.exe',
        ramGb: 0.8,
        cpuPct: 3,
        diskIoMbps: 8,
        networkMbps: 9,
        startupEffectSec: 6,
        energyImpact: 'Medium',
        childrenCount: 6,
        children: [
          {
            id: 'd1',
            name: 'Overlay & Hardware Renderer',
            ramMb: 510,
            cpuPct: 2.1,
            role: 'GPU Overlay',
            risk: 'Moderate',
            status: 'running',
          },
          {
            id: 'd2',
            name: 'Voice Engine',
            ramMb: 290,
            cpuPct: 0.9,
            role: 'Audio',
            risk: 'Safe',
            status: 'running',
          },
        ],
        aiCause: 'Hardware acceleration and overlay hook active outside games',
        impact: 'Moderate',
        recommendation: 'Throttle background overlay renderer',
        estimatedSavingsGb: 0.4,
        estimatedCpuReliefPct: 2,
        isLeakSuspected: false,
        memoryTrendGb: [0.7, 0.75, 0.8, 0.8],
        optimized: false,
      },
      {
        id: 'search',
        name: 'Windows Search Indexer',
        executable: 'SearchIndexer.exe',
        ramGb: 0.3,
        cpuPct: 14,
        diskIoMbps: 145,
        networkMbps: 0,
        startupEffectSec: 3,
        energyImpact: 'High',
        childrenCount: 2,
        children: [
          {
            id: 's1',
            name: 'Protocol Host',
            ramMb: 210,
            cpuPct: 11.4,
            role: 'Disk Crawl',
            risk: 'Critical',
            status: 'running',
          },
          {
            id: 's2',
            name: 'Filter Daemon',
            ramMb: 90,
            cpuPct: 2.6,
            role: 'Parser',
            risk: 'Safe',
            status: 'running',
          },
        ],
        aiCause: 'CPU & disk spikes indexing newly downloaded archive and node_modules folders',
        impact: 'Moderate',
        recommendation: 'Pause indexer & exclude build folders',
        estimatedSavingsGb: 0.1,
        estimatedCpuReliefPct: 11,
        isLeakSuspected: false,
        memoryTrendGb: [0.25, 0.28, 0.3, 0.3],
        optimized: false,
      },
    ],
    storageNodes: [
      { id: 'st-videos', name: 'Videos & Captures', path: 'C:\\Users\\Shaan\\Videos', sizeGb: 248, color: '#4F8CFF', category: 'media' },
      { id: 'st-system', name: 'Windows & Programs', path: 'C:\\Program Files', sizeGb: 214, color: '#64748B', category: 'system' },
      { id: 'st-downloads', name: 'Downloads', path: 'C:\\Users\\Shaan\\Downloads', sizeGb: 132, color: '#818CF8', category: 'downloads' },
      { id: 'st-projects', name: 'Projects & Repos', path: 'C:\\Projects', sizeGb: 84, color: '#00E676', category: 'projects' },
      { id: 'st-cache', name: 'App & Browser Cache', path: 'C:\\Users\\Shaan\\AppData\\Local', sizeGb: 27, color: '#FFB74D', category: 'cache' },
      { id: 'st-temp', name: 'Temp & Crash Dumps', path: 'C:\\Windows\\Temp', sizeGb: 15, color: '#FF5252', category: 'temp' },
    ],
    cleanupCandidates: [
      {
        id: 'cl-cache',
        label: 'Browser & Shader Cache',
        category: 'Cache',
        path: 'C:\\Users\\Shaan\\AppData\\Local\\Cache',
        sizeGb: 8.4,
        selected: true,
        cleaned: false,
        detail: 'Stale Chromium GPU shaders and expired media cache',
        decisionConfidencePct: 95,
      },
      {
        id: 'cl-temp',
        label: 'Windows Temporary Files',
        category: 'Temp Files',
        path: 'C:\\Windows\\Temp',
        sizeGb: 5.2,
        selected: true,
        cleaned: false,
        detail: 'Installer leftovers and orphaned session buffers',
        decisionConfidencePct: 92,
      },
      {
        id: 'cl-dumps',
        label: 'Crash Dumps & Old Logs',
        category: 'Logs & Dumps',
        path: 'C:\\ProgramData\\CrashDumps',
        sizeGb: 2.8,
        selected: true,
        cleaned: false,
        detail: 'Diagnostic memory dumps older than 30 days',
        decisionConfidencePct: 89,
      },
      {
        id: 'cl-recycle',
        label: 'Recycle Bin & Archive Trash',
        category: 'Recycle Bin',
        path: 'C:\\$Recycle.Bin',
        sizeGb: 1.8,
        selected: true,
        cleaned: false,
        detail: 'Deleted build artifacts and installers',
        decisionConfidencePct: 84,
      },
    ],
    duplicates: [
      {
        id: 'dup-1',
        originalName: 'screenshot.png',
        duplicateName: 'screenshot(1).png',
        location: 'C:\\Users\\Shaan\\Desktop',
        sizeMb: 14.2,
        resolved: false,
      },
      {
        id: 'dup-2',
        originalName: 'architecture_brief.pdf',
        duplicateName: 'architecture_brief_final.pdf',
        location: 'C:\\Users\\Shaan\\Downloads',
        sizeMb: 42.8,
        resolved: false,
      },
      {
        id: 'dup-3',
        originalName: 'demo_capture.mp4',
        duplicateName: 'demo_capture-copy.mp4',
        location: 'C:\\Users\\Shaan\\Videos',
        sizeMb: 640.0,
        resolved: false,
      },
    ],
    desktopOrganized: false,
    desktopBuckets: [
      {
        id: 'b-screenshots',
        name: 'Screenshots',
        targetPath: '/Desktop/Screenshots',
        fileCount: 204,
        sizeGb: 2.9,
        sampleFiles: ['screenshot(1).png', 'hud_frame_04.png', 'error_trace.png'],
      },
      {
        id: 'b-documents',
        name: 'Work & Documents',
        targetPath: '/Desktop/Work',
        fileCount: 82,
        sizeGb: 0.8,
        sampleFiles: ['Q4_roadmap.pdf', 'investor_deck_v3.pptx', 'contract_signed.pdf'],
      },
      {
        id: 'b-videos',
        name: 'Media & Videos',
        targetPath: '/Desktop/Media',
        fileCount: 31,
        sizeGb: 3.4,
        sampleFiles: ['product_walkthrough.mp4', 'render_clip_09.mov'],
      },
      {
        id: 'b-projects',
        name: 'Projects & Code',
        targetPath: '/Desktop/Projects',
        fileCount: 17,
        sizeGb: 2.1,
        sampleFiles: ['cortex-prototype.zip', 'rust-sysinfo-notes.md'],
      },
    ],
    startupApps: [
      {
        id: 'su-steam',
        name: 'Steam Client Bootstrapper',
        publisher: 'Valve Corp.',
        impact: 'High',
        bootDelaySec: 18,
        enabled: true,
        recommendation: 'Disable Steam startup — launch on demand to save 18s boot time',
        decisionConfidencePct: 94,
      },
      {
        id: 'su-adobe',
        name: 'Adobe Creative Cloud Updater',
        publisher: 'Adobe Inc.',
        impact: 'High',
        bootDelaySec: 11,
        enabled: true,
        recommendation: 'Switch updater to weekly scheduled background task',
        decisionConfidencePct: 91,
      },
      {
        id: 'su-teams',
        name: 'Microsoft Teams',
        publisher: 'Microsoft Corp.',
        impact: 'Moderate',
        bootDelaySec: 8,
        enabled: true,
        recommendation: 'Delay launch by 60s after desktop ready',
        decisionConfidencePct: 86,
      },
      {
        id: 'su-discord',
        name: 'Discord',
        publisher: 'Discord Inc.',
        impact: 'Moderate',
        bootDelaySec: 6,
        enabled: true,
        recommendation: 'Optional manual start saves 6s and 500MB RAM',
        decisionConfidencePct: 82,
      },
      {
        id: 'su-spotify',
        name: 'Spotify',
        publisher: 'Spotify AB',
        impact: 'Low',
        bootDelaySec: 4,
        enabled: false,
        recommendation: 'Disabled — minimal boot overhead',
        decisionConfidencePct: 96,
      },
    ],
    automationRules: [
      {
        id: 'rule-ram',
        name: 'Auto-Suspend Idle Browser Tabs',
        triggerMetric: 'ram',
        conditionText: 'When RAM exceeds 90%',
        thresholdValue: 90,
        actionText: 'Suspend Chrome tabs older than 3 hours',
        actionType: 'optimize_ram',
        enabled: true,
        triggerCount: 4,
        lastTriggered: 'Today · 14:12',
      },
      {
        id: 'rule-disk',
        name: 'Low Disk Safety Guard',
        triggerMetric: 'disk',
        conditionText: 'When free disk drops below 10 GB',
        thresholdValue: 95,
        actionText: 'Stage temp cleanup and notify operator',
        actionType: 'clean_temp',
        enabled: true,
        triggerCount: 1,
        lastTriggered: '2 days ago',
      },
      {
        id: 'rule-leak',
        name: 'Memory Leak Containment',
        triggerMetric: 'leak',
        conditionText: 'When any process leaks > 3.5 GB',
        thresholdValue: 3.5,
        actionText: 'Alert operator & isolate extension host',
        actionType: 'isolate_leak',
        enabled: true,
        triggerCount: 2,
        lastTriggered: 'Today · 15:04',
      },
    ],
    alerts: [
      {
        id: 'al-chrome',
        title: 'Chrome using high memory (2.8 GB)',
        detail: '22 open tabs with sleeping tabs disabled; 1.4 GB recoverable immediately.',
        severity: 'High',
        timestamp: '2m ago',
        resolved: false,
        suggestedAction: {
          label: 'Optimize Chrome',
          type: 'optimize_process',
          targetId: 'chrome',
        },
      },
      {
        id: 'al-leak',
        title: 'Possible memory leak in VS Code',
        detail: 'Extension Host climbed from 2.0 GB to 4.1 GB over 90 minutes.',
        severity: 'High',
        timestamp: '9m ago',
        resolved: false,
        suggestedAction: {
          label: 'Restart Host',
          type: 'optimize_process',
          targetId: 'vscode',
        },
      },
      {
        id: 'al-desktop',
        title: 'Desktop clutter detected (334 unorganized files)',
        detail: '204 screenshots and 82 documents scattered across Desktop; 9.2 GB groupable.',
        severity: 'Moderate',
        timestamp: '24m ago',
        resolved: false,
        suggestedAction: {
          label: 'Organize Desktop',
          type: 'organize_desktop',
        },
      },
      {
        id: 'al-cache',
        title: '18.2 GB cache & temp files available for cleanup',
        detail: 'Browser shaders, Windows Temp, and crash dumps can be safely cleared.',
        severity: 'Moderate',
        timestamp: '41m ago',
        resolved: false,
        suggestedAction: {
          label: 'Clean Storage',
          type: 'clean_storage',
        },
      },
    ],
    incidents: [
      {
        id: 'inc-193',
        key: 'memory_leak:Code.exe',
        incidentCode: 'INCIDENT #193',
        title: 'IDE Extension Host steady heap growth',
        rootCause: 'TypeScript language server retaining closed workspace ASTs',
        impactSummary: 'RAM climbed +2.1 GB over 90 minutes',
        severity: 'High',
        duration: 'Ongoing',
        timestamp: frameLabels[4],
        startTime: frameLabels[4],
        detectedIso: frameIsos[4],
        lastSeenIso: frameIsos[7],
        breachStreak: 3,
        clearStreak: 0,
        affectedProcesses: ['Code.exe', 'chrome.exe'],
        frameId: 'tl-5',
        autoResolved: false,
        status: 'Monitoring',
      },
      {
        id: 'inc-191',
        key: 'process_memory:chrome.exe',
        incidentCode: 'INCIDENT #191',
        title: 'Browser renderer memory spike on WebGL canvas',
        rootCause: '22 un-suspended tabs in Google Chrome & SearchIndexer disk crawl',
        impactSummary: 'Memory pressure +2.8 GB · GPU compositor elevated',
        severity: 'Moderate',
        duration: '22 minutes',
        timestamp: frameLabels[6],
        startTime: frameLabels[6],
        detectedIso: frameIsos[6],
        lastSeenIso: frameIsos[7],
        breachStreak: 3,
        clearStreak: 0,
        affectedProcesses: ['chrome.exe', 'SearchIndexer.exe'],
        frameId: 'tl-7',
        autoResolved: false,
        status: 'Monitoring',
      },
      {
        id: 'inc-192',
        key: 'cpu:TiWorker.exe',
        incidentCode: 'INCIDENT #192',
        title: 'Sustained CPU saturation (87%) & I/O contention',
        rootCause: 'Windows Search Indexer + Windows Update servicing',
        impactSummary: 'CPU spike 87% · Frame pacing drop (-32 FPS)',
        severity: 'High',
        duration: '14 minutes',
        timestamp: frameLabels[1],
        startTime: frameLabels[1],
        detectedIso: frameIsos[1],
        lastSeenIso: frameIsos[2],
        breachStreak: 3,
        clearStreak: 3,
        affectedProcesses: ['TiWorker.exe', 'SearchIndexer.exe', 'chrome.exe'],
        frameId: 'tl-2',
        autoResolved: true,
        status: 'Resolved',
      },
    ],
    activityLog: [
      {
        id: 'act-1',
        timestamp: formatClockOffset(frameMs[7] - 41 * 60_000, formatOpts),
        actor: 'Cortex AI',
        provenance: 'demo' as const,
        summary: 'Detected Chrome tab overload & VS Code heap growth',
        outcome: 'Staged 4.8 GB recovery plan',
      },
      {
        id: 'act-2',
        timestamp: formatClockOffset(frameMs[0] + 14 * 60_000, formatOpts),
        actor: 'Rule Engine',
        provenance: 'demo' as const,
        summary: 'Throttled SearchIndexer during active Figma session',
        outcome: 'Saved 11% CPU',
      },
      {
        id: 'act-3',
        timestamp: formatClockOffset(frameMs[0] - 58 * 60_000, formatOpts),
        actor: 'Cortex AI',
        provenance: 'demo' as const,
        summary: 'Completed daily SSD SMART & driver integrity scan',
        outcome: 'SSD Health 97% · Nominal',
      },
    ],
    timelineSnapshots: [
      {
        id: 'tl-1',
        timeLabel: frameLabels[0],
        timestampIso: frameIsos[0],
        cpu: 24,
        ram: 52,
        ramUsedGb: 16.6,
        gpu: 19,
        diskPct: 71,
        networkMbps: 34,
        fps: 158,
        cpuTempC: 50,
        activeProcessCount: 112,
        topProcessName: 'Visual Studio Code',
        topProcessRamGb: 1.9,
        healthScore: 95,
        note: 'Nominal productivity baseline after Figma, Chrome, and VS Code workspace launch',
        cause: 'Workspace Cold Launch',
        impactDuration: 'Baseline',
        affectedApps: ['Chrome (1.2 GB)', 'VS Code (1.9 GB)'],
        markers: ['app_launch'],
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-1',
            label: 'Launched Visual Studio Code + Chrome',
            detail: 'Cold workspace boot completed in 3.2s on balanced scheduler',
            category: 'app_launch',
            severity: 'Low',
            timestampOffset: formatClockOffset(frameMs[0] + 4_000, formatOpts),
            processName: 'Code.exe',
          },
          {
            id: 'ev-2',
            label: 'Figma Hardware Canvas Initialized',
            detail: 'WebGL compositor allocated 410 MB VRAM',
            category: 'app_launch',
            severity: 'Low',
            timestampOffset: formatClockOffset(frameMs[0] + 78_000, formatOpts),
            processName: 'chrome.exe',
          },
        ],
      },
      {
        id: 'tl-2',
        timeLabel: frameLabels[1],
        timestampIso: frameIsos[1],
        cpu: 87,
        ram: 71,
        ramUsedGb: 22.7,
        gpu: 44,
        diskPct: 72,
        networkMbps: 142,
        fps: 112,
        cpuTempC: 79,
        activeProcessCount: 138,
        topProcessName: 'Windows Update Worker',
        topProcessRamGb: 2.9,
        healthScore: 68,
        note: 'CPU jumped from 24% to 87% during Windows Cumulative Update + Defender full scan',
        cause: 'Windows Update & Defender Scan',
        impactDuration: '14 mins',
        affectedApps: ['TiWorker.exe', 'SearchIndexer.exe', 'Chrome'],
        markers: ['cpu_spike', 'system_update'],
        incidentCode: 'INCIDENT #192',
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-3',
            label: 'Windows Update KB5046633 Servicing',
            detail: 'TiWorker.exe spawned 6 decompression worker threads',
            category: 'system_update',
            severity: 'High',
            timestampOffset: formatClockOffset(frameMs[1] + 2_000, formatOpts),
            processName: 'TiWorker.exe',
          },
          {
            id: 'ev-4',
            label: 'CPU Spike 87% Sustained',
            detail: 'Package temp hit 79°C; FPS dipped -32 frames',
            category: 'cpu_spike',
            severity: 'High',
            timestampOffset: formatClockOffset(frameMs[1] + 39_000, formatOpts),
            processName: 'SearchIndexer.exe',
          },
          {
            id: 'ev-5',
            label: 'Defender Real-Time Scan Burst',
            detail: 'Disk read queue reached 480 MB/s across C:\\Windows',
            category: 'system_update',
            severity: 'Moderate',
            timestampOffset: formatClockOffset(frameMs[1] + 72_000, formatOpts),
            processName: 'MsMpEng.exe',
          },
        ],
      },
      {
        id: 'tl-3',
        timeLabel: frameLabels[2],
        timestampIso: frameIsos[2],
        cpu: 74,
        ram: 69,
        ramUsedGb: 22.1,
        gpu: 36,
        diskPct: 72,
        networkMbps: 96,
        fps: 124,
        cpuTempC: 72,
        activeProcessCount: 131,
        topProcessName: 'SearchIndexer.exe',
        topProcessRamGb: 2.5,
        healthScore: 73,
        note: 'Update verification winding down; SearchIndexer re-crawling updated system binaries',
        cause: 'Post-Update Binary Indexing',
        impactDuration: '7 mins',
        affectedApps: ['SearchIndexer.exe', 'TiWorker.exe'],
        markers: ['system_update', 'cpu_spike'],
        incidentCode: 'INCIDENT #192',
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-6',
            label: 'Windows Update Package Verified',
            detail: 'Servicing stack released 4 worker threads; auto-mitigation active',
            category: 'system_update',
            severity: 'Moderate',
            timestampOffset: formatClockOffset(frameMs[2] + 10_000, formatOpts),
            processName: 'TiWorker.exe',
          },
          {
            id: 'ev-7',
            label: 'Indexer CPU Contention (74%)',
            detail: 'Search protocol host scanning newly patched assemblies',
            category: 'cpu_spike',
            severity: 'Moderate',
            timestampOffset: formatClockOffset(frameMs[2] + 48_000, formatOpts),
            processName: 'SearchIndexer.exe',
          },
        ],
      },
      {
        id: 'tl-4',
        timeLabel: frameLabels[3],
        timestampIso: frameIsos[3],
        cpu: 38,
        ram: 61,
        ramUsedGb: 19.4,
        gpu: 23,
        diskPct: 72,
        networkMbps: 54,
        fps: 149,
        cpuTempC: 56,
        activeProcessCount: 124,
        topProcessName: 'Microsoft Teams',
        topProcessRamGb: 1.6,
        healthScore: 86,
        note: 'Incident #192 auto-resolved; operator launched Teams & Discord communication stack',
        cause: 'Comms Stack Launch',
        impactDuration: '5 mins',
        affectedApps: ['ms-teams.exe (1.6 GB)', 'Discord.exe (0.8 GB)'],
        markers: ['app_launch'],
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-8',
            label: 'Launched Microsoft Teams & Discord',
            detail: 'WebView2 background renderer and voice hook attached',
            category: 'app_launch',
            severity: 'Moderate',
            timestampOffset: formatClockOffset(frameMs[3] + 11_000, formatOpts),
            processName: 'ms-teams.exe',
          },
        ],
      },
      {
        id: 'tl-5',
        timeLabel: frameLabels[4],
        timestampIso: frameIsos[4],
        cpu: 49,
        ram: 66,
        ramUsedGb: 21.1,
        gpu: 29,
        diskPct: 72,
        networkMbps: 62,
        fps: 141,
        cpuTempC: 61,
        activeProcessCount: 127,
        topProcessName: 'Visual Studio Code',
        topProcessRamGb: 3.4,
        healthScore: 79,
        note: 'VS Code Extension Host heap crossed 3.4 GB without garbage collection release',
        cause: 'TypeScript LS Heap Retention',
        impactDuration: '20 mins',
        affectedApps: ['VS Code (3.4 GB)', 'Chrome (2.5 GB)'],
        markers: ['memory_leak'],
        incidentCode: 'INCIDENT #193',
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-9',
            label: 'VS Code Heap Leak Onset (+1.5 GB)',
            detail: 'TypeScript language server retaining closed AST snapshots',
            category: 'memory_leak',
            severity: 'High',
            timestampOffset: formatClockOffset(frameMs[4] + 24_000, formatOpts),
            processName: 'Code.exe',
          },
        ],
      },
      {
        id: 'tl-6',
        timeLabel: frameLabels[5],
        timestampIso: frameIsos[5],
        cpu: 53,
        ram: 72,
        ramUsedGb: 22.9,
        gpu: 31,
        diskPct: 72,
        networkMbps: 68,
        fps: 136,
        cpuTempC: 63,
        activeProcessCount: 129,
        topProcessName: 'Visual Studio Code',
        topProcessRamGb: 4.1,
        healthScore: 74,
        note: 'Memory leak trend flagged at 4.1 GB in VS Code Extension Host (+2.1 GB / 90m)',
        cause: 'Extension Host Memory Leak',
        impactDuration: 'Ongoing',
        affectedApps: ['VS Code (4.1 GB)', 'Chrome (2.6 GB)'],
        markers: ['memory_leak'],
        incidentCode: 'INCIDENT #193',
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-10',
            label: 'Memory Leak Threshold Breached (4.1 GB)',
            detail: 'Cortex Leak Containment rule triggered advisory isolation',
            category: 'memory_leak',
            severity: 'High',
            timestampOffset: formatClockOffset(frameMs[5] + 5_000, formatOpts),
            processName: 'Code.exe',
          },
        ],
      },
      {
        id: 'tl-7',
        timeLabel: frameLabels[6],
        timestampIso: frameIsos[6],
        cpu: 61,
        ram: 70,
        ramUsedGb: 22.3,
        gpu: 34,
        diskPct: 72,
        networkMbps: 88,
        fps: 132,
        cpuTempC: 66,
        activeProcessCount: 132,
        topProcessName: 'Google Chrome',
        topProcessRamGb: 2.8,
        healthScore: 72,
        note: 'Chrome opened 22 WebGL/dashboard tabs while SearchIndexer spiked disk crawl',
        cause: 'Chrome WebGL Tabs + SearchIndexer Burst',
        impactDuration: '12 mins',
        affectedApps: ['Chrome (2.8 GB)', 'SearchIndexer.exe'],
        markers: ['cpu_spike', 'memory_leak'],
        incidentCode: 'INCIDENT #191',
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-11',
            label: 'Chrome Tab Overload (22 Active Tabs)',
            detail: 'Sleeping tabs disabled; 17 idle renderers holding 1.12 GB',
            category: 'memory_leak',
            severity: 'High',
            timestampOffset: formatClockOffset(frameMs[6] + 19_000, formatOpts),
            processName: 'chrome.exe',
          },
          {
            id: 'ev-12',
            label: 'SearchIndexer Crawl Spike (145 MB/s)',
            detail: 'Protocol host indexing newly cloned build directory',
            category: 'cpu_spike',
            severity: 'Moderate',
            timestampOffset: formatClockOffset(frameMs[6] + 44_000, formatOpts),
            processName: 'SearchIndexer.exe',
          },
        ],
      },
      {
        id: 'tl-8',
        timeLabel: frameLabels[7],
        timestampIso: frameIsos[7],
        cpu: 42,
        ram: 68,
        ramUsedGb: 21.8,
        gpu: 25,
        diskPct: 72,
        networkMbps: 80,
        fps: 144,
        cpuTempC: 58,
        activeProcessCount: 128,
        topProcessName: 'Visual Studio Code',
        topProcessRamGb: 4.1,
        healthScore: 76,
        note: 'Current Digital Twin: 22 Chrome tabs + VS Code leak + 18.9 GB reclaimable storage',
        cause: 'Chrome Tabs + VS Code Extension Host',
        impactDuration: 'Active',
        affectedApps: ['Chrome (2.8 GB)', 'VS Code (4.1 GB)'],
        markers: ['memory_leak'],
        incidentCode: 'INCIDENT #191',
        source: 'simulated',
        correlatedEvents: [
          {
            id: 'ev-13',
            label: '22 Chrome Tabs Active (2.8 GB)',
            detail: '1.4 GB recoverable immediately via tab suspension',
            category: 'memory_leak',
            severity: 'High',
            timestampOffset: formatClockOffset(frameMs[7] + 2_000, formatOpts),
            processName: 'chrome.exe',
          },
          {
            id: 'ev-14',
            label: 'VS Code Leak Flagged (4.1 GB)',
            detail: 'Extension Host predicted to drive RAM to 95% in 48 min',
            category: 'memory_leak',
            severity: 'High',
            timestampOffset: formatClockOffset(frameMs[7] + 10_000, formatOpts),
            processName: 'Code.exe',
          },
        ],
      },
    ],
    lastCaptureTs: null,
    detection: {},
  };
}

export function computeDiskPct(metrics: SystemMetrics): number {
  return Math.round((metrics.diskUsedGb / metrics.diskTotalGb) * 100);
}

export function computeRamPct(metrics: SystemMetrics): number {
  return Math.round((metrics.ramUsedGb / metrics.ramTotalGb) * 100);
}

/**
 * AI Process Risk Scoring Engine:
 * Impact Score = weighted combination of RAM, CPU, Disk I/O, Network, and Startup Effect
 */
export function evaluateProcessRisk(proc: ProcessEntry): ProcessRiskEvaluation {
  const ramPts = Math.min(38, Math.round((proc.ramGb / 4.2) * 38));
  const cpuPts = Math.min(25, Math.round((proc.cpuPct / 12) * 25));
  const diskPts = Math.min(18, Math.round((proc.diskIoMbps / 140) * 18));
  const netPts = Math.min(10, Math.round((proc.networkMbps / 35) * 10));
  const startupPts = Math.min(12, Math.round((proc.startupEffectSec / 10) * 12));

  const leakBonus = proc.isLeakSuspected && !proc.optimized ? 18 : 0;
  const rawScore = clamp(ramPts + cpuPts + diskPts + netPts + startupPts + leakBonus, 8, 99);
  const score = proc.optimized ? Math.min(34, Math.round(rawScore * 0.45)) : rawScore;

  const tier: ProcessRiskTier =
    score >= 70 ? 'Critical' : score >= 42 ? 'Moderate' : 'Safe';

  return {
    score,
    tier,
    energy: proc.optimized ? 'Low' : proc.energyImpact,
    breakdown: {
      ramPts,
      cpuPts,
      diskPts,
      netPts,
      startupPts,
    },
  };
}

export function compareTwinSnapshots(
  before: TimelineSnapshot,
  after: TimelineSnapshot,
): TwinComparisonDelta {
  const cpuDelta = after.cpu - before.cpu;
  const ramDeltaPct = after.ram - before.ram;
  const ramDeltaGb = round1(after.ramUsedGb - before.ramUsedGb);
  const gpuDelta = after.gpu - before.gpu;
  const healthDelta = after.healthScore - before.healthScore;

  const parts: string[] = [];
  if (cpuDelta !== 0) parts.push(`CPU ${cpuDelta > 0 ? '+' : ''}${cpuDelta}%`);
  if (ramDeltaGb !== 0) parts.push(`RAM ${ramDeltaGb > 0 ? '+' : ''}${ramDeltaGb} GB`);
  if (healthDelta !== 0) parts.push(`Health ${healthDelta > 0 ? '+' : ''}${healthDelta} pts`);

  return {
    cpuDelta,
    ramDeltaPct,
    ramDeltaGb,
    gpuDelta,
    healthDelta,
    summary: parts.length > 0 ? parts.join(' · ') : 'No state drift between snapshots',
  };
}

export function computePredictedDiskDays(state: CortexState): {
  currentPct: number;
  predictedPct: number;
  daysUntilThreshold: number;
} {
  const currentPct = computeDiskPct(state.metrics);
  const remainingTo95 = Math.max(2, 95 - currentPct);
  const uncleanedCount = state.cleanupCandidates.filter((c) => !c.cleaned).length;
  const dailyGrowth = 0.35 + uncleanedCount * 0.18 + (state.desktopOrganized ? 0 : 0.12);
  const daysUntilThreshold = Math.max(5, Math.round(remainingTo95 / dailyGrowth));
  return {
    currentPct,
    predictedPct: Math.min(99, currentPct + Math.round(dailyGrowth * 21)),
    daysUntilThreshold,
  };
}

export function computeRamForecast(state: CortexState): {
  currentRamPct: number;
  minutesTo95Pct: number | null;
  forecastText: string;
} {
  const currentRamPct = computeRamPct(state.metrics);
  const activeLeaks = state.processes.filter((p) => p.isLeakSuspected && !p.optimized);
  if (activeLeaks.length === 0) {
    return {
      currentRamPct,
      minutesTo95Pct: null,
      forecastText: 'Stable memory envelope · No exhaustion predicted',
    };
  }
  const headroomGb = Math.max(0.5, state.metrics.ramTotalGb * 0.95 - state.metrics.ramUsedGb);
  // Leak climbs ~0.18 GB per minute across active leak + idle tabs
  const leakRateGbPerMin = 0.18;
  const minutesTo95Pct = Math.max(12, Math.round(headroomGb / leakRateGbPerMin));
  return {
    currentRamPct,
    minutesTo95Pct,
    forecastText: `RAM likely to hit 95% in ${minutesTo95Pct} minutes`,
  };
}

export function computeCommandInsightSummary(state: CortexState): {
  degradationPct: number;
  rootCause: string;
  potentialRecoveryGb: number;
  isDegraded: boolean;
} {
  const baseline = state.timelineSnapshots[0];
  const health = computeHealthBreakdown(state);
  const degradationPct = baseline
    ? Math.max(0, Math.round(((baseline.healthScore - health.score) / baseline.healthScore) * 100))
    : 0;

  const offenders = state.processes
    .filter((p) => !p.optimized && (p.impact === 'High' || p.isLeakSuspected))
    .slice(0, 2);

  const potentialRecoveryGb = round1(
    state.processes
      .filter((p) => !p.optimized && (p.impact === 'High' || p.isLeakSuspected))
      .reduce((sum, p) => sum + p.estimatedSavingsGb, 0),
  );

  return {
    degradationPct,
    rootCause:
      offenders.length > 0
        ? offenders.map((o) => o.name.replace('Google ', '').replace('Visual Studio ', 'VS ')).join(' + ')
        : 'Nominal background workload',
    potentialRecoveryGb,
    isDegraded: offenders.length > 0 && degradationPct > 5,
  };
}

export function computeSystemDecisions(state: CortexState): SystemDecisionItem[] {
  const decisions: SystemDecisionItem[] = [];

  const steam = state.startupApps.find((a) => a.id === 'su-steam');
  if (steam) {
    decisions.push({
      id: 'dec-steam',
      question: `Should I disable ${steam.name} at startup?`,
      recommendation: steam.enabled ? 'Approve' : 'Review',
      confidencePct: steam.decisionConfidencePct,
      rationale: 'Launched infrequently; delays Windows desktop readiness by 18 seconds.',
      expectedGain: '-18s boot time',
      actionType: 'disable_startup',
      targetId: steam.id,
      applied: !steam.enabled,
    });
  }

  const cache = state.cleanupCandidates.find((c) => c.id === 'cl-cache');
  if (cache) {
    decisions.push({
      id: 'dec-cache',
      question: `Can I safely delete ${cache.label}?`,
      recommendation: !cache.cleaned ? 'Approve' : 'Review',
      confidencePct: cache.decisionConfidencePct,
      rationale: 'Stale Chromium shaders rebuild automatically without losing tabs or logins.',
      expectedGain: `+${cache.sizeGb} GB free`,
      actionType: 'clean_candidate',
      targetId: cache.id,
      applied: cache.cleaned,
    });
  }

  const vscode = state.processes.find((p) => p.id === 'vscode');
  if (vscode) {
    decisions.push({
      id: 'dec-vscode',
      question: 'Should Cortex restart the VS Code Extension Host?',
      recommendation: !vscode.optimized ? 'Approve' : 'Review',
      confidencePct: 91,
      rationale: 'Heap climbed steadily (+2.1 GB in 90 min); unsaved editor buffers remain intact.',
      expectedGain: '+2.1 GB RAM',
      actionType: 'optimize_process',
      targetId: vscode.id,
      applied: vscode.optimized,
    });
  }

  return decisions;
}

export function computeHealthBreakdown(state: CortexState): {
  score: number;
  statusLabel: 'Healthy' | 'Attention' | 'Critical';
  explanation: string;
  factors: HealthFactor[];
} {
  const ramPct = computeRamPct(state.metrics);
  const diskPct = computeDiskPct(state.metrics);
  const bootDelay = state.startupApps
    .filter((app) => app.enabled)
    .reduce((sum, app) => sum + app.bootDelaySec, 0);
  const activeLeaks = state.processes.filter((p) => p.isLeakSuspected && !p.optimized).length;
  const highImpactProcs = state.processes.filter(
    (p) => !p.optimized && (p.impact === 'High' || p.isLeakSuspected),
  ).length;
  const openIncidents = state.incidents.filter((i) => i.status === 'Monitoring').length;

  const memoryScore = Math.round(clamp(100 - Math.max(0, ramPct - 45) * 1.15, 40, 100));
  const startupScore = Math.round(clamp(100 - bootDelay * 0.9, 45, 100));
  const storageScore = Math.round(
    clamp(100 - Math.max(0, diskPct - 55) * 1.15 - (state.desktopOrganized ? 0 : 6), 45, 100),
  );
  const driverScore = Math.round(
    clamp(
      state.metrics.ssdHealthPct -
        Math.max(0, state.metrics.gpuTempC - 68) * 1.4 -
        Math.max(0, state.metrics.cpuTempC - 72) * 1.2,
      55,
      99,
    ),
  );
  const instabilityScore = Math.round(
    clamp(98 - activeLeaks * 22 - highImpactProcs * 7 - openIncidents * 5, 42, 99),
  );

  const totalScore = Math.round(
    memoryScore * 0.3 +
      startupScore * 0.15 +
      storageScore * 0.15 +
      driverScore * 0.15 +
      instabilityScore * 0.25,
  );

  const statusLabel: 'Healthy' | 'Attention' | 'Critical' =
    totalScore >= 85 ? 'Healthy' : totalScore >= 68 ? 'Attention' : 'Critical';

  const factors: HealthFactor[] = [
    {
      id: 'hf-memory',
      label: 'Memory pressure',
      score: memoryScore,
      weightPct: 30,
      penaltyPts: Math.round(((100 - memoryScore) * 30) / 100),
      status: memoryScore >= 82 ? 'Healthy' : memoryScore >= 65 ? 'Attention' : 'Critical',
      detail: `${round1(state.metrics.ramUsedGb)} / ${state.metrics.ramTotalGb} GB (${ramPct}%)`,
    },
    {
      id: 'hf-startup',
      label: 'Startup overhead',
      score: startupScore,
      weightPct: 15,
      penaltyPts: Math.round(((100 - startupScore) * 15) / 100),
      status: bootDelay <= 20 ? 'Healthy' : 'Attention',
      detail: `${bootDelay}s added boot delay`,
    },
    {
      id: 'hf-storage',
      label: 'Storage health',
      score: storageScore,
      weightPct: 15,
      penaltyPts: Math.round(((100 - storageScore) * 15) / 100),
      status: diskPct <= 68 && state.desktopOrganized ? 'Healthy' : 'Attention',
      detail: `${diskPct}% used · ${computeReclaimableStorageGb(state)} GB reclaimable`,
    },
    {
      id: 'hf-driver',
      label: 'Driver health',
      score: driverScore,
      weightPct: 15,
      penaltyPts: Math.round(((100 - driverScore) * 15) / 100),
      status: driverScore >= 88 ? 'Healthy' : 'Attention',
      detail: `${state.metrics.ssdHealthPct}% SMART · GPU ${state.metrics.gpuTempC}°C`,
    },
    {
      id: 'hf-instability',
      label: 'Application instability',
      score: instabilityScore,
      weightPct: 25,
      penaltyPts: Math.round(((100 - instabilityScore) * 25) / 100),
      status:
        instabilityScore >= 85
          ? 'Healthy'
          : instabilityScore >= 68
            ? 'Attention'
            : 'Critical',
      detail:
        activeLeaks === 0 && openIncidents === 0
          ? 'All app heaps nominal'
          : `${activeLeaks} leak trend · ${openIncidents} active incidents`,
    },
  ];

  const totalPenalty = 100 - totalScore;
  const explanation =
    totalPenalty <= 4
      ? `${totalScore}/100 nominal across all 5 weighted telemetry pillars`
      : `${totalScore}/100 (-${totalPenalty} pts from baseline across 5 weighted factors)`;

  return { score: totalScore, statusLabel, explanation, factors };
}

export function computeReclaimableStorageGb(state: CortexState): number {
  const candidateSum = state.cleanupCandidates
    .filter((c) => !c.cleaned)
    .reduce((sum, c) => sum + c.sizeGb, 0);
  const dupSum = state.duplicates
    .filter((d) => !d.resolved)
    .reduce((sum, d) => sum + d.sizeMb / 1024, 0);
  return round1(candidateSum + dupSum);
}

export function computeBootTimeSummary(state: CortexState): {
  currentBootSec: number;
  potentialSavingsSec: number;
  enabledCount: number;
} {
  const baseFirmwareSec = 9;
  const enabledDelay = state.startupApps
    .filter((a) => a.enabled)
    .reduce((sum, a) => sum + a.bootDelaySec, 0);
  const potentialSavingsSec = state.startupApps
    .filter((a) => a.enabled && (a.impact === 'High' || a.impact === 'Moderate'))
    .reduce((sum, a) => sum + a.bootDelaySec, 0);

  return {
    currentBootSec: baseFirmwareSec + enabledDelay,
    potentialSavingsSec,
    enabledCount: state.startupApps.filter((a) => a.enabled).length,
  };
}

function buildTwinSnapshot(
  state: CortexState,
  note: string,
  cause: string,
  nowMs: number,
  impactDuration: string,
): TimelineSnapshot {
  const health = computeHealthBreakdown(state);
  const ramPct = computeRamPct(state.metrics);
  const diskPct = computeDiskPct(state.metrics);
  const nowDate = new Date(nowMs);
  const baseLabel = nowDate.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
  const timeLabel = state.timelineSnapshots.some((s) => s.timeLabel === baseLabel)
    ? `${baseLabel} · #${state.timelineSnapshots.length + 1}`
    : baseLabel;

  const sortedByRam = [...state.processes].sort((a, b) => b.ramGb - a.ramGb);
  const topProc = sortedByRam[0];
  const hasLeak = state.processes.some((p) => p.isLeakSuspected && !p.optimized);
  const markers: TimelineMarkerCategory[] = [];
  if (state.metrics.cpuPct >= 70) markers.push('cpu_spike');
  if (hasLeak) markers.push('memory_leak');
  if (cause.toLowerCase().includes('goal')) markers.push('system_update');
  if (markers.length === 0) markers.push('app_launch');

  return {
    id: nextUid('tl'),
    timeLabel,
    timestampIso: nowDate.toISOString(),
    cpu: state.metrics.cpuPct,
    ram: ramPct,
    ramUsedGb: state.metrics.ramUsedGb,
    gpu: state.metrics.gpuPct,
    diskPct,
    networkMbps: state.metrics.networkDownMbps,
    fps: state.metrics.fps,
    cpuTempC: state.metrics.cpuTempC,
    activeProcessCount: 120 + state.processes.reduce((sum, p) => sum + (p.optimized ? 1 : 4), 0),
    topProcessName: topProc?.name ?? 'System',
    topProcessRamGb: topProc?.ramGb ?? 0.4,
    healthScore: health.score,
    note,
    cause,
    impactDuration,
    affectedApps: state.processes
      .filter((p) => !p.optimized)
      .slice(0, 2)
      .map((p) => `${p.name} (${p.ramGb} GB)`),
    markers,
    source: 'simulated',
    correlatedEvents: [
      {
        id: nextUid('ev'),
        label: `Goal Policy: ${state.activeGoal}`,
        detail: `Health ${health.score}/100 · RAM ${state.metrics.ramUsedGb} GB`,
        category: markers[0],
        severity: health.score >= 85 ? 'Low' : 'Moderate',
        timestampOffset: nowDate.toLocaleTimeString([], { hour12: false }),
      },
      {
        id: nextUid('ev'),
        label: note,
        detail: cause,
        category: markers[0],
        severity: 'Low',
        timestampOffset: nowDate.toLocaleTimeString([], { hour12: false }),
        processName: topProc?.executable,
      },
    ],
  };
}

function appendTwinSnapshot(state: CortexState, note: string, cause: string): TimelineSnapshot[] {
  const nextSnap = buildTwinSnapshot(state, note, cause, Date.now(), 'Live Snapshot');
  return [...state.timelineSnapshots.slice(-(LIVE_TWIN_RING_CAPACITY - 1)), nextSnap];
}

export function captureTwinSnapshot(
  state: CortexState,
  now: number = Date.now(),
): CortexState {
  const ramPct = computeRamPct(state.metrics);
  const note = `Periodic twin capture · CPU ${state.metrics.cpuPct}% · RAM ${ramPct}%`;
  const nextSnap = buildTwinSnapshot(
    state,
    note,
    'Periodic telemetry capture',
    now,
    'Periodic Capture',
  );
  return {
    ...state,
    timelineSnapshots: [
      ...state.timelineSnapshots.slice(-(LIVE_TWIN_RING_CAPACITY - 1)),
      nextSnap,
    ],
    lastCaptureTs: now,
  };
}

export function tickLiveTelemetry(state: CortexState, stepSeed: number): CortexState {
  const deltaCpu = Math.round(Math.sin(stepSeed * 0.9) * 3 + Math.cos(stepSeed * 0.4) * 2);
  const deltaGpu = Math.round(Math.cos(stepSeed * 0.7) * 3);
  const deltaNet = Math.round(Math.sin(stepSeed * 1.1) * 8);
  const deltaRam = round1(Math.sin(stepSeed * 0.5) * 0.2);

  const activeProcessCpuBase = state.processes.reduce(
    (sum, p) => sum + (p.optimized ? Math.max(1, Math.round(p.cpuPct * 0.4)) : p.cpuPct),
    0,
  );
  const goalCpuCap = state.activeGoal === 'Maximize Battery' ? 0.82 : 1;
  const nextCpu = clamp(Math.round((activeProcessCpuBase + 8 + deltaCpu) * goalCpuCap), 10, 95);
  const nextRamUsed = round1(clamp(state.metrics.ramUsedGb + deltaRam, 6.5, state.metrics.ramTotalGb - 1));
  const nextGpu = clamp(state.metrics.gpuPct + deltaGpu, 10, 92);
  const nextNetDown = clamp(state.metrics.networkDownMbps + deltaNet, 12, 220);

  const nextMetrics: SystemMetrics = {
    ...state.metrics,
    cpuPct: nextCpu,
    cpuTempC: clamp(Math.round(44 + nextCpu * 0.34), 42, 86),
    cpuPowerWatts:
      state.activeGoal === 'Maximize Battery'
        ? clamp(Math.round(18 + nextCpu * 0.35), 14, 42)
        : clamp(Math.round(24 + nextCpu * 0.55), 22, 78),
    ramUsedGb: nextRamUsed,
    gpuPct: nextGpu,
    gpuTempC: clamp(Math.round(42 + nextGpu * 0.3), 40, 82),
    fps:
      state.activeGoal === 'Gaming Mode'
        ? clamp(Math.round(172 - nextCpu * 0.15), 110, 180)
        : clamp(Math.round(156 - nextCpu * 0.25), 75, 165),
    networkDownMbps: nextNetDown,
  };

  const ramPct = computeRamPct(nextMetrics);
  const diskPct = computeDiskPct(nextMetrics);
  const nextPoint: TelemetryPoint = {
    label: 'Now',
    cpu: nextCpu,
    ram: ramPct,
    gpu: nextGpu,
    disk: diskPct,
    networkMbps: nextNetDown,
  };

  const updated1m = [...state.timeSeries['1m'].slice(1), nextPoint].map((pt, idx, arr) => ({
    ...pt,
    label: idx === arr.length - 1 ? 'Now' : `-${(arr.length - 1 - idx) * 5}s`,
  }));

  return {
    ...state,
    metrics: nextMetrics,
    timeSeries: {
      ...state.timeSeries,
      '1m': updated1m,
    },
  };
}

export function applyGoalMode(state: CortexState, goal: GoalMode): CortexState {
  if (state.activeGoal === goal) return state;

  let nextState: CortexState = {
    ...state,
    activeGoal: goal,
  };

  if (goal === 'Gaming Mode') {
    nextState = optimizeProcessById(nextState, 'search', { skipSnapshot: true });
    nextState = optimizeProcessById(nextState, 'teams', { skipSnapshot: true });
    nextState = {
      ...nextState,
      metrics: {
        ...nextState.metrics,
        fps: Math.min(180, nextState.metrics.fps + 18),
      },
    };
  } else if (goal === 'Maximize Battery') {
    nextState = optimizeProcessById(nextState, 'chrome', { skipSnapshot: true });
    nextState = optimizeProcessById(nextState, 'discord', { skipSnapshot: true });
    nextState = {
      ...nextState,
      metrics: {
        ...nextState.metrics,
        cpuPowerWatts: Math.max(16, Math.round(nextState.metrics.cpuPowerWatts * 0.62)),
        gpuPct: Math.max(10, Math.round(nextState.metrics.gpuPct * 0.7)),
      },
    };
  } else if (goal === 'Deep Focus') {
    nextState = optimizeProcessById(nextState, 'teams', { skipSnapshot: true });
    nextState = optimizeProcessById(nextState, 'discord', { skipSnapshot: true });
    nextState = optimizeProcessById(nextState, 'search', { skipSnapshot: true });
  }

  const summary = `Activated ${goal} profile`;
  const twinList = appendTwinSnapshot(nextState, summary, `Goal Policy: ${goal}`);

  return {
    ...nextState,
    timelineSnapshots: twinList,
    activityLog: [
      {
        id: nextUid('act-goal'),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Cortex AI' as const,
        provenance: 'demo' as const,
        summary,
        outcome:
          goal === 'Gaming Mode'
            ? 'Paused indexer & background renderers (+18 FPS)'
            : goal === 'Maximize Battery'
              ? 'Capped background wattage & suspended idle tabs'
              : goal === 'Deep Focus'
                ? 'Silenced background chat/indexer overhead'
                : 'Restored balanced adaptive scheduler',
      },
      ...nextState.activityLog,
    ].slice(0, 12),
  };
}

export function updateProcessChildNode(
  state: CortexState,
  processId: string,
  childId: string,
  action: 'suspend' | 'kill' | 'optimize',
): CortexState {
  const proc = state.processes.find((p) => p.id === processId);
  if (!proc) return state;

  const child = proc.children.find((c) => c.id === childId);
  if (!child || child.status === 'terminated') return state;
  if (action === 'suspend' && child.status === 'suspended') return state;

  const savedMb =
    action === 'kill'
      ? child.ramMb
      : Math.round(child.ramMb * (action === 'suspend' ? 0.72 : 0.55));
  const savedGb = round1(savedMb / 1024);
  const savedCpu = Math.max(0, Math.round(child.cpuPct));

  const nextChildren = proc.children.map((c) => {
    if (c.id !== childId) return c;
    return {
      ...c,
      ramMb: action === 'kill' ? 0 : Math.max(40, c.ramMb - savedMb),
      cpuPct: action === 'kill' ? 0 : round1(c.cpuPct * 0.15),
      risk: 'Safe' as const,
      status: (action === 'kill' ? 'terminated' : 'suspended') as 'terminated' | 'suspended',
    };
  });

  const nextProcesses = state.processes.map((p) => {
    if (p.id !== processId) return p;
    const totalRemainingRam = round1(Math.max(0.2, p.ramGb - savedGb));
    const anyCriticalLeft = nextChildren.some(
      (c) => c.status === 'running' && c.risk === 'Critical',
    );
    return {
      ...p,
      ramGb: totalRemainingRam,
      cpuPct: Math.max(1, p.cpuPct - savedCpu),
      children: nextChildren,
      isLeakSuspected: anyCriticalLeft ? p.isLeakSuspected : false,
      optimized: !anyCriticalLeft,
    };
  });

  const nextMetrics: SystemMetrics = {
    ...state.metrics,
    ramUsedGb: round1(Math.max(5.5, state.metrics.ramUsedGb - savedGb)),
    cpuPct: Math.max(10, state.metrics.cpuPct - savedCpu),
  };

  return {
    ...state,
    metrics: nextMetrics,
    processes: nextProcesses,
    activityLog: [
      {
        id: nextUid(`act-${childId}`),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Operator' as const,
        provenance: 'demo' as const,
        summary: `${action === 'kill' ? 'Terminated' : action === 'suspend' ? 'Suspended' : 'Optimized'} ${child.name}`,
        outcome: `Reclaimed ${savedMb} MB RAM`,
      },
      ...state.activityLog,
    ].slice(0, 12),
  };
}

export function optimizeProcessById(
  state: CortexState,
  processId: string,
  options?: { skipSnapshot?: boolean },
): CortexState {
  const target = state.processes.find((p) => p.id === processId);
  if (!target || target.optimized) return state;

  const savedRam = target.estimatedSavingsGb;
  const savedCpu = target.estimatedCpuReliefPct;

  const nextProcesses = state.processes.map((p) => {
    if (p.id !== processId) return p;
    return {
      ...p,
      ramGb: round1(Math.max(0.2, p.ramGb - savedRam)),
      cpuPct: Math.max(1, p.cpuPct - savedCpu),
      diskIoMbps: Math.max(4, Math.round(p.diskIoMbps * 0.35)),
      isLeakSuspected: false,
      optimized: true,
      impact: 'Low' as const,
      children: p.children.map((c) =>
        c.risk === 'Critical'
          ? {
              ...c,
              ramMb: Math.max(90, Math.round(c.ramMb * 0.3)),
              cpuPct: round1(c.cpuPct * 0.2),
              risk: 'Safe' as const,
              status: 'suspended' as const,
            }
          : c,
      ),
      memoryTrendGb: [...p.memoryTrendGb.slice(1), round1(Math.max(0.2, p.ramGb - savedRam))],
    };
  });

  const nextMetrics: SystemMetrics = {
    ...state.metrics,
    ramUsedGb: round1(Math.max(5.5, state.metrics.ramUsedGb - savedRam)),
    cpuPct: Math.max(10, state.metrics.cpuPct - savedCpu),
  };

  const nextAlerts = state.alerts.map((al) =>
    al.suggestedAction?.targetId === processId ? { ...al, resolved: true } : al,
  );

  const nextStateForEval: CortexState = {
    ...state,
    metrics: nextMetrics,
    processes: nextProcesses,
    alerts: nextAlerts,
  };

  const targetExec = target.executable.toLowerCase();
  const nextIncidents = state.incidents.map((inc) => {
    if (inc.status !== 'Monitoring') return inc;
    const affectsTarget = inc.affectedProcesses.some(
      (exec) => exec.toLowerCase() === targetExec,
    );
    if (!affectsTarget) return inc;
    return isIncidentConditionCleared(inc, nextStateForEval)
      ? {
          ...inc,
          status: 'Resolved' as const,
          autoResolved: true,
          lastSeenIso: new Date().toISOString(),
        }
      : inc;
  });

  const nextState: CortexState = {
    ...state,
    metrics: nextMetrics,
    processes: nextProcesses,
    alerts: nextAlerts,
    incidents: nextIncidents,
    activityLog: [
      {
        id: nextUid(`act-${processId}`),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Operator' as const,
        provenance: 'demo' as const,
        summary: `${target.recommendation} (${target.name})`,
        outcome: `Reclaimed ${savedRam} GB RAM · -${savedCpu}% CPU`,
      },
      ...state.activityLog,
    ].slice(0, 12),
  };

  if (options?.skipSnapshot) {
    return nextState;
  }

  return {
    ...nextState,
    timelineSnapshots: appendTwinSnapshot(
      nextState,
      `Optimized ${target.name} (-${savedRam} GB RAM)`,
      target.recommendation,
    ),
  };
}

export function optimizeAllBottlenecks(state: CortexState): CortexState {
  let nextState = state;
  let optimizedCount = 0;
  for (const proc of state.processes) {
    if (!proc.optimized && (proc.impact === 'High' || proc.isLeakSuspected)) {
      nextState = optimizeProcessById(nextState, proc.id, { skipSnapshot: true });
      optimizedCount += 1;
    }
  }
  if (optimizedCount === 0) return nextState;
  return {
    ...nextState,
    timelineSnapshots: appendTwinSnapshot(
      nextState,
      `Optimized ${optimizedCount} bottleneck processes`,
      'Autonomous Bottleneck Sweep',
    ),
  };
}

export function cleanSelectedStorage(state: CortexState, candidateIds?: string[]): CortexState {
  const targetIds = candidateIds
    ? new Set(candidateIds)
    : new Set(state.cleanupCandidates.filter((c) => c.selected && !c.cleaned).map((c) => c.id));

  let freedGb = 0;
  const nextCandidates = state.cleanupCandidates.map((c) => {
    if (!c.cleaned && targetIds.has(c.id)) {
      freedGb += c.sizeGb;
      return { ...c, cleaned: true, selected: false };
    }
    return c;
  });

  let freedDupMb = 0;
  const nextDuplicates = state.duplicates.map((d) => {
    if (!d.resolved) {
      freedDupMb += d.sizeMb;
      return { ...d, resolved: true };
    }
    return d;
  });

  const totalFreedGb = round1(freedGb + freedDupMb / 1024);
  if (totalFreedGb <= 0) return state;

  const nextStorageNodes = state.storageNodes.map((node) => {
    if (node.category === 'cache') {
      return { ...node, sizeGb: Math.max(1.2, round1(node.sizeGb - freedGb * 0.55)) };
    }
    if (node.category === 'temp') {
      return { ...node, sizeGb: Math.max(0.5, round1(node.sizeGb - freedGb * 0.45)) };
    }
    return node;
  });

  const nextMetrics: SystemMetrics = {
    ...state.metrics,
    diskUsedGb: Math.max(120, Math.round(state.metrics.diskUsedGb - totalFreedGb)),
  };

  const nextAlerts = state.alerts.map((al) =>
    al.suggestedAction?.type === 'clean_storage' ? { ...al, resolved: true } : al,
  );

  return {
    ...state,
    metrics: nextMetrics,
    storageNodes: nextStorageNodes,
    cleanupCandidates: nextCandidates,
    duplicates: nextDuplicates,
    alerts: nextAlerts,
    activityLog: [
      {
        id: nextUid('act-storage'),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Cortex AI' as const,
        provenance: 'demo' as const,
        summary: 'Executed smart storage cleanup & duplicate purge',
        outcome: `Freed ${totalFreedGb} GB on C:\\`,
      },
      ...state.activityLog,
    ].slice(0, 12),
  };
}

export function organizeDesktopWorkspace(state: CortexState): CortexState {
  if (state.desktopOrganized) return state;

  const nextDuplicates = state.duplicates.map((d) =>
    d.location.includes('Desktop') ? { ...d, resolved: true } : d,
  );
  const nextAlerts = state.alerts.map((al) =>
    al.suggestedAction?.type === 'organize_desktop' ? { ...al, resolved: true } : al,
  );

  return {
    ...state,
    desktopOrganized: true,
    duplicates: nextDuplicates,
    alerts: nextAlerts,
    activityLog: [
      {
        id: nextUid('act-desktop'),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Cortex AI' as const,
        provenance: 'demo' as const,
        summary: 'Sorted 334 Desktop files into 4 structured folders',
        outcome: '9.2 GB categorized cleanly',
      },
      ...state.activityLog,
    ].slice(0, 12),
  };
}

export function toggleStartupApp(state: CortexState, appId: string): CortexState {
  const target = state.startupApps.find((a) => a.id === appId);
  if (!target) return state;

  const nextEnabled = !target.enabled;
  const nextStartupApps = state.startupApps.map((a) =>
    a.id === appId ? { ...a, enabled: nextEnabled } : a,
  );

  return {
    ...state,
    startupApps: nextStartupApps,
    activityLog: [
      {
        id: nextUid('act-su'),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Operator' as const,
        provenance: 'demo' as const,
        summary: `${nextEnabled ? 'Enabled' : 'Disabled'} ${target.name} at Windows startup`,
        outcome: nextEnabled ? `+${target.bootDelaySec}s boot delay` : `Saved ${target.bootDelaySec}s boot time`,
      },
      ...state.activityLog,
    ].slice(0, 12),
  };
}

export function disableStartupApp(state: CortexState, appId: string): CortexState {
  const target = state.startupApps.find((a) => a.id === appId);
  if (!target || !target.enabled) return state;

  const nextStartupApps = state.startupApps.map((a) =>
    a.id === appId ? { ...a, enabled: false } : a,
  );

  return {
    ...state,
    startupApps: nextStartupApps,
    activityLog: [
      {
        id: nextUid('act-su-disable'),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Operator' as const,
        provenance: 'demo' as const,
        summary: `Disabled ${target.name} at Windows startup`,
        outcome: `Saved ${target.bootDelaySec}s boot time`,
      },
      ...state.activityLog,
    ].slice(0, 12),
  };
}

export function triggerAutomationRule(state: CortexState, ruleId: string): CortexState {
  const rule = state.automationRules.find((r) => r.id === ruleId);
  if (!rule) return state;

  let updatedState = state;
  if (rule.actionType === 'optimize_ram') {
    updatedState = optimizeProcessById(updatedState, 'chrome');
  } else if (rule.actionType === 'clean_temp') {
    updatedState = cleanSelectedStorage(updatedState, ['cl-temp', 'cl-cache']);
  } else if (rule.actionType === 'isolate_leak') {
    updatedState = optimizeProcessById(updatedState, 'vscode');
  }

  const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const nextRules: AutomationRule[] = updatedState.automationRules.map((r) =>
    r.id === ruleId
      ? { ...r, triggerCount: r.triggerCount + 1, lastTriggered: `Today · ${nowStr}` }
      : r,
  );

  return {
    ...updatedState,
    automationRules: nextRules,
    activityLog: [
      {
        id: nextUid('act-rule'),
        timestamp: new Date().toLocaleTimeString([], { hour12: false }),
        actor: 'Rule Engine' as const,
        provenance: 'demo' as const,
        summary: `Triggered rule: ${rule.name}`,
        outcome: rule.actionText,
      },
      ...updatedState.activityLog,
    ].slice(0, 12),
  };
}

export function formatTimeSeriesForRange(
  state: CortexState,
  range: TimeRange,
): TelemetryPoint[] {
  return state.timeSeries[range];
}

export function deriveDvrIncidentWindows(state: CortexState): TimelineIncidentWindow[] {
  const keyedWindows: Array<{ firstIdx: number; window: TimelineIncidentWindow }> = [];
  const snapshots = state.timelineSnapshots;

  for (const incident of state.incidents) {
    const matching = snapshots
      .map((snap, idx) => ({ snap, idx }))
      .filter((item) => item.snap.incidentCode === incident.incidentCode);

    if (matching.length === 0) continue;

    const first = matching[0].snap;
    const last = matching[matching.length - 1].snap;
    keyedWindows.push({
      firstIdx: matching[0].idx,
      window: {
        id: `win-${incident.id}`,
        incidentCode: incident.incidentCode,
        title: incident.title,
        severity: incident.severity,
        startFrameId: first.id,
        endFrameId: last.id,
        startTimeLabel: first.timeLabel,
        endTimeLabel: last.timeLabel,
        rootCause: incident.rootCause,
        status: incident.status,
      },
    });
  }

  keyedWindows.sort((a, b) => a.firstIdx - b.firstIdx);
  return keyedWindows.map((item) => item.window);
}

export interface DvrChartPoint {
  frameIndex: number;
  id: string;
  timeLabel: string;
  cpu: number;
  ram: number;
  gpu: number;
  diskPct: number;
  healthScore: number;
  ramUsedGb: number;
  networkMbps: number;
  fps: number;
  hasCpuSpike: boolean;
  hasMemoryLeak: boolean;
  hasAppLaunch: boolean;
  hasSystemUpdate: boolean;
  incidentCode?: string;
}

export function buildDvrChartSeries(state: CortexState): DvrChartPoint[] {
  return state.timelineSnapshots.map((snap, idx) => ({
    frameIndex: idx,
    id: snap.id,
    timeLabel: snap.timeLabel,
    cpu: snap.cpu,
    ram: snap.ram,
    gpu: snap.gpu,
    diskPct: snap.diskPct,
    healthScore: snap.healthScore,
    ramUsedGb: snap.ramUsedGb,
    networkMbps: snap.networkMbps,
    fps: snap.fps,
    hasCpuSpike: snap.markers.includes('cpu_spike'),
    hasMemoryLeak: snap.markers.includes('memory_leak'),
    hasAppLaunch: snap.markers.includes('app_launch'),
    hasSystemUpdate: snap.markers.includes('system_update'),
    incidentCode: snap.incidentCode,
  }));
}

export function filterSnapshotsByMarker(
  snapshots: TimelineSnapshot[],
  filter: TimelineMarkerCategory | 'all' | 'incident',
): number[] {
  if (filter === 'all') return snapshots.map((_, idx) => idx);
  if (filter === 'incident') {
    return snapshots
      .map((snap, idx) => (snap.incidentCode ? idx : -1))
      .filter((idx) => idx >= 0);
  }
  return snapshots
    .map((snap, idx) => (snap.markers.includes(filter) ? idx : -1))
    .filter((idx) => idx >= 0);
}

export function findIncidentFrameIndex(state: CortexState, incidentCode: string): number {
  const byCode = state.timelineSnapshots.findIndex(
    (s) => s.incidentCode === incidentCode,
  );
  if (byCode >= 0) return byCode;
  return Math.max(0, state.timelineSnapshots.length - 1);
}

export function resolveDvrFrameIndex(
  snapshots: TimelineSnapshot[],
  frameId: string,
  fallbackTimestampIso?: string | null,
): number {
  if (snapshots.length === 0) return 0;

  const exactIdx = snapshots.findIndex((s) => s.id === frameId);
  if (exactIdx >= 0) return exactIdx;

  if (fallbackTimestampIso) {
    const targetMs = Date.parse(fallbackTimestampIso);
    if (Number.isFinite(targetMs)) {
      let bestIdx = 0;
      let bestDiff = Number.POSITIVE_INFINITY;
      for (let i = 0; i < snapshots.length; i += 1) {
        const snapMs = Date.parse(snapshots[i].timestampIso);
        if (!Number.isFinite(snapMs)) continue;
        const diff = Math.abs(snapMs - targetMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }
      if (Number.isFinite(bestDiff)) {
        return bestIdx;
      }
    }
  }

  return Math.max(0, snapshots.length - 1);
}

export function computeWhatChangedSummary(state: CortexState): WhatChangedSummary {
  const baseline = state.timelineSnapshots[0];
  const health = computeHealthBreakdown(state);
  const baselineScore = baseline?.healthScore ?? health.score;
  const healthDeltaPts = health.score - baselineScore;

  const primaryIncident =
    state.incidents.find((i) => i.status === 'Monitoring') ?? state.incidents[0];

  const targetFrameIndex = primaryIncident
    ? findIncidentFrameIndex(state, primaryIncident.incidentCode)
    : Math.max(0, state.timelineSnapshots.length - 1);
  const targetSnap = state.timelineSnapshots[targetFrameIndex];

  return {
    healthDeltaPts,
    baselineScore,
    currentScore: health.score,
    baselineLabel: baseline?.timeLabel ?? 'Baseline',
    lastIncidentCode: primaryIncident?.incidentCode ?? 'NOMINAL',
    lastIncidentTitle: primaryIncident?.title ?? 'No active incident',
    lastIncidentSeverity: primaryIncident?.severity ?? 'Low',
    lastIncidentTime: primaryIncident?.startTime ?? targetSnap?.timeLabel ?? 'Now',
    lastIncidentStatus: primaryIncident?.status ?? 'Resolved',
    rootCauseSummary:
      primaryIncident?.rootCause ??
      'All monitored subsystems operating within nominal baseline.',
    targetFrameIndex,
    targetTimeLabel: targetSnap?.timeLabel ?? primaryIncident?.startTime ?? 'Now',
  };
}

export function computeRootCauseInsightReport(state: CortexState): RootCauseInsightReport {
  const activeLeaks = state.processes.filter((p) => p.isLeakSuspected && !p.optimized);
  const highImpactProcs = state.processes.filter(
    (p) => !p.optimized && (p.impact === 'High' || p.isLeakSuspected),
  );
  const reclaimableStorageGb = computeReclaimableStorageGb(state);
  const potentialRecoveryGb = round1(
    highImpactProcs.reduce((sum, p) => sum + p.estimatedSavingsGb, 0),
  );
  const isDegraded = highImpactProcs.length > 0;

  const evidence = highImpactProcs.slice(0, 3).map((proc) => ({
    id: `ev-proc-${proc.id}`,
    component: proc.name,
    observation: proc.aiCause,
    impactNote: `${proc.ramGb} GB RAM · ${proc.cpuPct}% CPU`,
  }));

  if (evidence.length < 3 && reclaimableStorageGb > 0) {
    evidence.push({
      id: 'ev-storage-cache',
      component: 'Disk C: Cache & Temp',
      observation: 'Browser shaders, Windows Temp, and duplicate artifacts accumulating',
      impactNote: `${reclaimableStorageGb} GB reclaimable`,
    });
  }

  if (evidence.length === 0) {
    evidence.push({
      id: 'ev-nominal',
      component: 'All Subsystems',
      observation: 'Memory heap slope flat; CPU and disk queue within target baseline',
      impactNote: `${computeRamPct(state.metrics)}% RAM · ${state.metrics.cpuPct}% CPU`,
    });
  }

  const similarIncidents = state.incidents.slice(0, 3).map((inc) => ({
    id: inc.id,
    incidentCode: inc.incidentCode,
    title: inc.title,
    timestamp: inc.startTime,
    status: inc.status,
    frameIndex: findIncidentFrameIndex(state, inc.incidentCode),
  }));

  const recommendedActions: RootCauseInsightReport['recommendedActions'] = [];
  for (const proc of highImpactProcs.slice(0, 2)) {
    recommendedActions.push({
      id: `act-opt-${proc.id}`,
      label:
        proc.id === 'chrome'
          ? 'Suspend Chrome Tabs'
          : proc.id === 'vscode'
            ? 'Restart VS Code Host'
            : `Optimize ${proc.name}`,
      estimatedGain: `-${proc.estimatedSavingsGb} GB RAM`,
      actionType: 'optimize_process',
      targetId: proc.id,
    });
  }
  if (highImpactProcs.length > 1) {
    recommendedActions.push({
      id: 'act-opt-all',
      label: 'Optimize All Bottlenecks',
      estimatedGain: `-${potentialRecoveryGb} GB RAM`,
      actionType: 'optimize_all',
    });
  } else if (reclaimableStorageGb > 0) {
    recommendedActions.push({
      id: 'act-clean-disk',
      label: 'Reclaim Storage Cache',
      estimatedGain: `+${reclaimableStorageGb} GB free`,
      actionType: 'clean_storage',
    });
  }

  const confidencePct = isDegraded
    ? Math.min(96, 86 + activeLeaks.length * 4 + highImpactProcs.length * 2)
    : 98;

  return {
    isDegraded,
    confidencePct,
    headline: isDegraded
      ? `${highImpactProcs.map((p) => p.name.replace('Google ', '').replace('Visual Studio ', 'VS ')).join(' + ')} memory contention`
      : 'System stabilized within target envelope',
    summary: isDegraded
      ? 'Correlated heap growth and un-suspended background renderers are driving RAM pressure above baseline.'
      : 'No active leaks or high-impact resource bottlenecks detected across monitored processes.',
    potentialRecoveryGb,
    evidence,
    similarIncidents,
    recommendedActions,
  };
}

export function computeDigitalTwinStatus(
  state: CortexState,
  streaming: boolean,
  archiveStats?: TwinArchiveStats,
): DigitalTwinStatusSummary;
export function computeDigitalTwinStatus(
  state: CortexState,
  archiveStats?: TwinArchiveStats,
): DigitalTwinStatusSummary;
export function computeDigitalTwinStatus(
  state: CortexState,
  streamingOrArchiveStats: boolean | TwinArchiveStats = true,
  maybeArchiveStats?: TwinArchiveStats,
): DigitalTwinStatusSummary {
  const streaming =
    typeof streamingOrArchiveStats === 'boolean' ? streamingOrArchiveStats : true;
  const archiveStats =
    typeof streamingOrArchiveStats === 'boolean'
      ? maybeArchiveStats
      : streamingOrArchiveStats;

  const snapshots = state.timelineSnapshots;
  const first = snapshots[0];
  const last = snapshots[snapshots.length - 1];
  const activeIncidentCount = state.incidents.filter((i) => i.status === 'Monitoring').length;

  const candidateTimestamps = [
    ...snapshots.map((s) => Date.parse(s.timestampIso)),
    archiveStats?.oldestIso ? Date.parse(archiveStats.oldestIso) : Number.NaN,
    archiveStats?.newestIso ? Date.parse(archiveStats.newestIso) : Number.NaN,
  ].filter((ms) => Number.isFinite(ms));

  const minMs =
    candidateTimestamps.length > 0 ? Math.min(...candidateTimestamps) : Number.NaN;
  const maxMs =
    candidateTimestamps.length > 0 ? Math.max(...candidateTimestamps) : Number.NaN;
  const spanLabel =
    Number.isFinite(minMs) && Number.isFinite(maxMs)
      ? formatDurationSpan(maxMs - minMs)
      : '0 frames';

  const oldestCoverageLabel =
    archiveStats?.oldestIso &&
    Number.isFinite(Date.parse(archiveStats.oldestIso)) &&
    (!first || Date.parse(archiveStats.oldestIso) < Date.parse(first.timestampIso))
      ? formatClockTimeLabel(Date.parse(archiveStats.oldestIso))
      : first?.timeLabel;

  const newestCoverageLabel =
    archiveStats?.newestIso &&
    Number.isFinite(Date.parse(archiveStats.newestIso)) &&
    (!last || Date.parse(archiveStats.newestIso) > Date.parse(last.timestampIso))
      ? formatClockTimeLabel(Date.parse(archiveStats.newestIso))
      : last?.timeLabel;

  const retentionPeriod =
    archiveStats !== undefined
      ? `${spanLabel} · ${snapshots.length} ring · ${archiveStats.count} archived`
      : `${spanLabel} · ${snapshots.length} in ring`;

  return {
    snapshotCount: snapshots.length,
    maxRingCapacity: LIVE_TWIN_RING_CAPACITY,
    ...(archiveStats !== undefined ? { archiveCount: archiveStats.count } : {}),
    retentionPeriod,
    timelineCoverage:
      oldestCoverageLabel && newestCoverageLabel
        ? `${oldestCoverageLabel} → ${newestCoverageLabel}`
        : 'No frames',
    incidentCount: state.incidents.length,
    activeIncidentCount,
    dataFreshness: streaming ? 'Simulated · 1.8s tick' : 'Paused · snapshot held',
    dataSource: last?.source ?? 'simulated',
    latestTimeLabel: newestCoverageLabel ?? 'Now',
  };
}


