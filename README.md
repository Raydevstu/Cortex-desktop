# CortexOS Mission Control

> **Status: Sprints 0–6 implemented — REAL eyes, REAL hands, REAL browser, REAL task brain.**  
> Telemetry is real (systeminformation/ps, SSE). The execution bridge is real: `fs.*` / `process.kill` / `startup.disable` / `browser.*` actions perform actual OS side effects with verify-against-the-OS postconditions, trash-first reversible deletes, a T0–T4 approval matrix, a hash-chained audit log, and a kill switch. The Jarvis agent (`/api/agent`) plans multi-step tasks with Gemini, parks on tier-2 steps for human approval, enforces budgets, and compensates failures via reverse-order undos. Elevated Windows operations go through a single-use UAC helper with HMAC-verified whitelist RPC (needs on-device Windows verification). GUI-vision automation is capability-probed and honestly refused in headless sessions. The header badge states the telemetry origin: `LIVE OS DATA` vs `SIMULATED DATA`.

CortexOS Mission Control is a Next.js App Router app for an AI-assisted desktop observability and optimization console. It pairs a live telemetry core (`core/`) with deterministic simulation engines (`lib/cortex-engine.ts`, `lib/investigation-engine.ts`), a browser-persisted Digital Twin timeline (`stores/cortexStore.ts`), a Timeline DVR player, interactive process dependency graphs, and an optional Gemini-backed Copilot diagnostic endpoint (`app/api/copilot/route.ts`).

## Live telemetry (Sprint 0)

- **`/api/live/status`** — JSON health probe of the Cortex core (pid, platform, tick count, measured-vs-unavailable sensor coverage).
- **`/api/live/stream`** — SSE stream of `LiveTelemetryPatch` frames every 2s (override with `CORTEX_TICK_MS`).
- **Coverage honesty**: metrics without a portable sensor are reported as `0` and listed in `coverage.unavailable` — never fabricated. Process reclaim estimates are `0` until the execution bridge exists.
- **Electron shell**: `bun run desktop` compiles `electron/` and opens the desktop wrapper (spawns the dev server or the standalone build, then loads the UI in a hardened window).
- **Mode**: the renderer tries live first; if the stream fails it falls back to the simulated source (persisted in `cortex.telemetryMode.v1`). Set that localStorage key to `simulated` to force demo mode.

### Real execution bridge (Sprints 2–6)

In live mode the UI's Optimize / kill-child / Disable-startup buttons dispatch **REAL OS actions**:

- **Actions registry** (`core/exec/`): 13 actions — `fs.listDir`/`fs.readFileHead` (T0), `fs.trash`/`fs.restore`/`fs.mkdir`/`fs.move` (T1, trash-first + undo), `fs.emptyTrash` (T2, the ONLY hard delete, TTL-expired staging only), `process.kill` (T2, SIGTERM→SIGKILL), `startup.disable` (T2, XDG rename / systemd disable), `browser.navigate`/`snapshot`/`click`/`type` (T0–T2, Playwright persistent profile).
- **Every action satisfies the RealAction contract**: precondition against live state → dry-run plan → approval gate → real execute → **verify against the real OS** (file gone, pid dead, DOM state). A failed verify marks the run failed even when execute returned ok.
- **Policy**: hard denylist (system roots, `~/.ssh` and friends, Cortex data dir, OS-critical pids, own process tree), T0–T4 approval matrix (T2 requires an explicit approval token, single-use, 5-min TTL), kill switch, idempotency keys with replay.
- **Audit**: append-only JSONL event log with a SHA-256 hash chain; `GET /api/audit` recomputes the chain and reports tampering.
- **Agent** (`/api/agent`): Gemini planner proposes registry actions only; the durable runner checkpoints every transition, pauses on T2 for approval, replans once on failure, compensates verified steps in reverse order, and enforces wall-clock + step budgets.
- **Watch rules** (`/api/watch`): sustained-window threshold rules over real telemetry; firings record alerts and suggestions — never auto-execute.
- **APIs**: `POST /api/actions` (plan/execute), `POST /api/actions/undo`, `GET /api/approvals`, `GET /api/audit`, `GET/POST /api/agent`, `GET/POST /api/watch`, `GET /api/live/twin`.
- **Security**: dev server binds 127.0.0.1; set `CORTEX_API_TOKEN` to require a bearer token (constant-time compare) on **every mutating route** — all five POST endpoints return 401 without it and 429 over the per-IP token bucket (6 burst / 6 per minute per client, reusing the copilot-guard limiter). GET telemetry/status routes stay public read-only.

### Cloud deployment profile (Sprint 8)

Public/hosted deployments (ZCode Sites) run with `CORTEX_PROFILE=cloud`:

- **T2+ execution is hard-disabled**: `executeAction()` refuses every risk tier ≥ 2 action — approval tokens cannot unlock it, T3/T4 do not exist — while `planOnly` dry-runs keep working so the protocol stays demonstrable. `GET /api/actions` reports `cloudProfile` so clients can state this honestly.
- **`CORTEX_API_TOKEN` is set**: mutating routes need `Authorization: Bearer <token>`; read-only telemetry stays public.
- **Provenance badges**: every panel carries a `MEASURED | ESTIMATED | DEMO` chip. In live mode the demo engine's seed incidents are hidden, forecast stays DEMO-labeled, and the activity log shows only real bridge outcomes, honest refusals and live detections — **no fabricated "action executed" entries, ever**.
- **Linux process listing** reads `/proc` directly (`core/telemetry/proc-collector.ts`): processCount, stat/statm memory and utime+stime CPU deltas work on slim runtimes without `ps` (the cause of the old `processCount = 0`).
- **`GEMINI_API_KEY` stays unset** on the public demo: the copilot route answers an honest 503 `NOT_CONFIGURED`.

### Verification discipline

`bun test` (143 tests) asserts **OS-level side effects** — files really created/trashed/restored on disk, spawned pids really dead, real browser DOM state, socket HMAC round-trips, audit-chain tamper detection, the cloud-profile T2 refusal, the /proc process collector, and the mutation-guard token/rate-limit behavior. See `IMPLEMENTATION-STATUS.md` for what is verified where, and what still needs a real Windows/desktop session.

## Architecture Summary

- **UI & Views (`app/`, `components/`)**: Next.js 15 App Router shell (`CortexMissionControl.tsx`) with nine workspaces (Command Center, Investigate PC, Timeline DVR, Processes, Storage, Desktop AI, Startup & Rules, AI Copilot, Alerts & Reports) and an origin badge that switches between `LIVE OS DATA` and `SIMULATED DATA`.
- **Telemetry Seam (`lib/telemetry-source.ts`)**: `TelemetrySource` interface with two implementations — `SimulatedTelemetrySource` (`tickLiveTelemetry`) and `LiveTelemetrySource` (projects SSE patches from the Cortex core; active source is switchable at runtime).
- **Live Core (`core/`)**: in-process Cortex core (systeminformation collector, globalThis-singleton) exposing `/api/live/status` and `/api/live/stream`. Tier-0 read-only.
- **Desktop Shell (`electron/`)**: Electron wrapper that boots the dev or standalone server and loads the UI in a hardened window (`bun run desktop`).
- **State & Hardened Persistence (`stores/`, `lib/persistence.ts`)**: Zustand stores with strict Zod-validated schema-versioned (`schemaVersion: 1`) `localStorage` envelopes, one-time v4→v5 migration, debounced writes, and fail-safe baseline fallback.
- **Action Safety (`lib/action-allowlist.ts`)**: Fail-closed allowlist validating both Copilot suggestions and Investigation one-click actions against live state before execution.
- **Copilot API (`app/api/copilot/route.ts`, `lib/copilot-guard.ts`)**: Server-side Gemini Interactions API proxy with input bounds, per-IP token-bucket rate limiting, 20s timeout enforcement, generic client errors, and suggestion sanitization.

## Scripts

Run with [Bun](https://bun.sh):

```bash
bun install
bun run dev        # Start Next.js dev server on 127.0.0.1:3000 (loopback-only by design)
bun run desktop    # Launch the Electron shell (compiles electron/, spawns the server if needed)
bun run typecheck  # Run TypeScript compiler check (tsc --noEmit)
bun run lint       # Run ESLint across the repository
bun test           # Run unit tests in lib/*.test.ts + core/**/*.test.ts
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
