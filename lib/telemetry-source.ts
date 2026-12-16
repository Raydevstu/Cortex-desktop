import type { CortexState } from './cortex-types';
import { tickLiveTelemetry } from './cortex-engine';

export interface TelemetrySource {
  readonly kind: 'simulated' | 'live';
  readonly label: string;
  tick(state: CortexState, step: number): CortexState;
}

export class SimulatedTelemetrySource implements TelemetrySource {
  readonly kind = 'simulated' as const;
  readonly label = 'Simulated demo telemetry';

  tick(state: CortexState, step: number): CortexState {
    return tickLiveTelemetry(state, step);
  }
}

export const activeTelemetrySource: TelemetrySource = new SimulatedTelemetrySource();
