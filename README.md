# CortexOS Mission Control

> **Status: SIMULATED PROTOTYPE**  
> All system telemetry, process trees, storage metrics, startup delays, incidents, and Digital Twin timeline snapshots in this web application are **generated locally for demo purposes**. No real OS telemetry is collected and no real system processes or files are modified.

CortexOS Mission Control is a Next.js App Router prototype of an AI-assisted desktop observability and optimization console. It pairs deterministic simulation engines (`lib/cortex-engine.ts`, `lib/investigation-engine.ts`) with a browser-persisted Digital Twin timeline (`stores/cortexStore.ts`), a Timeline DVR player, interactive process dependency graphs, and an optional Gemini-backed Copilot diagnostic endpoint (`app/api/copilot/route.ts`).

## Architecture Summary

- **UI & Views (`app/`, `components/`)**: Next.js 15 App Router shell (`CortexMissionControl.tsx`) with nine workspaces (Command Center, Investigate PC, Timeline DVR, Processes, Storage, Desktop AI, Startup & Rules, AI Copilot, Alerts & Reports) and a persistent `SIMULATED DATA` badge.
- **Telemetry Seam (`lib/telemetry-source.ts`)**: `TelemetrySource` interface currently backed by `SimulatedTelemetrySource` (`tickLiveTelemetry`).
- **State & Hardened Persistence (`stores/`, `lib/persistence.ts`)**: Zustand stores with strict Zod-validated schema-versioned (`schemaVersion: 1`) `localStorage` envelopes, one-time v4→v5 migration, debounced writes, and fail-safe baseline fallback.
- **Action Safety (`lib/action-allowlist.ts`)**: Fail-closed allowlist validating both Copilot suggestions and Investigation one-click actions against live state before execution.
- **Copilot API (`app/api/copilot/route.ts`, `lib/copilot-guard.ts`)**: Server-side Gemini Interactions API proxy with input bounds, per-IP token-bucket rate limiting, 20s timeout enforcement, generic client errors, and suggestion sanitization.

## Scripts

Run with [Bun](https://bun.sh):

```bash
bun install
bun run dev        # Start Next.js dev server on 0.0.0.0:3000
bun run typecheck  # Run TypeScript compiler check (tsc --noEmit)
bun run lint       # Run ESLint across the repository
bun test           # Run unit tests in lib/*.test.ts
bun run build      # Build production Next.js bundle
bun run gate       # Full CI gate: typecheck + lint + test + build
```

## `GEMINI_API_KEY` Setup

The AI Copilot tab calls `/api/copilot`, which requires a server-side Gemini API key:

1. Copy `.env.example` to `.env.local` (or configure `GEMINI_API_KEY` in your hosting environment secrets):
   ```bash
   cp .env.example .env.local
   ```
2. Set `GEMINI_API_KEY=your_api_key_here` in `.env.local`. Never expose this key with `NEXT_PUBLIC_`.
3. If `GEMINI_API_KEY` is unset, `/api/copilot` returns `503 NOT_CONFIGURED` while the rest of the simulated Mission Control UI remains functional.
