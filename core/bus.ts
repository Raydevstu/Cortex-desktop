import { EventEmitter } from 'node:events';
import type { LiveTelemetryPatch } from '@/lib/cortex-types';

export interface CortexBusEvents {
  patch: (patch: LiveTelemetryPatch) => void;
  telemetryError: (error: Error) => void;
}

/**
 * Minimal typed in-process event bus for the Cortex core. All core modules
 * (telemetry today; exec, watch, agent later) publish through this bus —
 * a modular monolith, no message broker required at tier 0.
 */
export class CortexBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  on<K extends keyof CortexBusEvents>(event: K, listener: CortexBusEvents[K]): this {
    this.emitter.on(event, listener);
    return this;
  }

  off<K extends keyof CortexBusEvents>(event: K, listener: CortexBusEvents[K]): this {
    this.emitter.off(event, listener);
    return this;
  }

  emitPatch(patch: LiveTelemetryPatch): void {
    this.emitter.emit('patch', patch);
  }

  emitTelemetryError(error: Error): void {
    this.emitter.emit('telemetryError', error);
  }
}
