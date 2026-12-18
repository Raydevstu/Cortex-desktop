'use client';

import { useEffect, useRef } from 'react';
import { useCortexStore } from '@/stores/cortexStore';
import { liveTelemetrySource, setActiveTelemetrySource } from '@/lib/telemetry-source';
import type { LiveTelemetryPatch, LiveTwinSummary } from '@/lib/live-telemetry-types';

const MODE_STORAGE_KEY = 'cortex.telemetryMode.v1';
const TWIN_POLL_MS = 60_000;

/**
 * Connects the renderer to the Cortex core's live telemetry SSE stream.
 *
 * - On mount: activates the live source and opens the EventSource.
 * - Each 'patch' event feeds LiveTelemetrySource and drives a store tick,
 *   so twin capture + incident detection run on REAL data. The client
 *   never generates telemetry in live mode.
 * - On stream failure before any patch: falls back to the simulated source
 *   instead of freezing the dashboard, and records the mode.
 * - The user can force simulated mode via localStorage
 *   (cortex.telemetryMode.v1 = 'simulated').
 */
export function useLiveTelemetry(): void {
  const setTelemetryKind = useCortexStore((s) => s.setTelemetryKind);
  const failureCountRef = useRef(0);

  useEffect(() => {
    let forcedMode: string | null = null;
    try {
      forcedMode = window.localStorage.getItem(MODE_STORAGE_KEY);
    } catch {
      forcedMode = null;
    }
    if (forcedMode === 'simulated') {
      setActiveTelemetrySource('simulated');
      setTelemetryKind('simulated');
      return;
    }

    setActiveTelemetrySource('live');
    setTelemetryKind('live');

    const source = new EventSource('/api/live/stream');
    let everConnected = false;

    // Sprint 1: pull the real twin (startup items, OS events, what-changed)
    // while the telemetry stream flows. Failures are non-fatal — telemetry
    // keeps streaming either way.
    const refreshTwin = async (): Promise<void> => {
      try {
        const response = await fetch('/api/live/twin', { cache: 'no-store' });
        if (!response.ok) return;
        const twin = (await response.json()) as LiveTwinSummary;
        if (twin && twin.schemaVersion === 1) {
          useCortexStore.getState().applyLiveTwin(twin);
        }
      } catch {
        // Twin summary unavailable this cycle; next poll retries.
      }
    };
    void refreshTwin();
    const twinTimer = setInterval(() => {
      void refreshTwin();
    }, TWIN_POLL_MS);

    source.addEventListener('patch', (event) => {
      try {
        const patch = JSON.parse((event as MessageEvent<string>).data) as LiveTelemetryPatch;
        if (!patch || typeof patch.tick !== 'number' || !patch.metrics) return;
        liveTelemetrySource.applyPatch(patch);
        everConnected = true;
        failureCountRef.current = 0;
        useCortexStore.getState().tickTelemetry();
      } catch {
        // Malformed patch — skip this frame rather than corrupting state.
      }
    });

    source.onerror = () => {
      if (everConnected) {
        // Transient drop — EventSource auto-reconnects.
        failureCountRef.current += 1;
        return;
      }
      // The core never produced a patch (route missing or failing):
      // fall back to simulation instead of showing a frozen dashboard.
      failureCountRef.current += 1;
      if (failureCountRef.current >= 3) {
        source.close();
        setActiveTelemetrySource('simulated');
        setTelemetryKind('simulated');
        try {
          window.localStorage.setItem(MODE_STORAGE_KEY, 'simulated');
        } catch {
          // Best-effort persistence.
        }
      }
    };

    return () => {
      clearInterval(twinTimer);
      source.close();
      setActiveTelemetrySource('simulated');
      useCortexStore.getState().setTelemetryKind('simulated');
    };
  }, [setTelemetryKind]);
}
