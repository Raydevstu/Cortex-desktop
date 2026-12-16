import type { TimelineMarkerCategory, TimelineSnapshot } from './cortex-types';

export interface RetentionTier {
  maxAgeMs: number;
  bucketMs: number;
}

export const DEFAULT_CAPTURE_INTERVAL_MS = 30_000;

export const DEFAULT_RETENTION_TIERS: RetentionTier[] = [
  { maxAgeMs: 24 * 60 * 60 * 1000, bucketMs: 30 * 1000 }, // 30s raw kept 24h
  { maxAgeMs: 30 * 24 * 60 * 60 * 1000, bucketMs: 5 * 60 * 1000 }, // 5m kept 30d
  { maxAgeMs: 365 * 24 * 60 * 60 * 1000, bucketMs: 60 * 60 * 1000 }, // 1h kept 365d
];

const MARKER_SEVERITY_WEIGHT: Record<TimelineMarkerCategory, number> = {
  memory_leak: 3,
  cpu_spike: 3,
  system_update: 2,
  app_launch: 1,
};

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function scoreSnapshotSeverity(snap: TimelineSnapshot): number {
  let maxWeight = 0;
  let totalWeight = 0;
  for (const marker of snap.markers) {
    const weight = MARKER_SEVERITY_WEIGHT[marker] ?? 0;
    if (weight > maxWeight) maxWeight = weight;
    totalWeight += weight;
  }
  const incidentBonus = snap.incidentCode ? 100 : 0;
  return incidentBonus + maxWeight * 20 + totalWeight;
}

export function captureDue(
  lastCaptureTs: number | null,
  now: number,
  intervalMs: number,
): boolean {
  if (lastCaptureTs === null || !Number.isFinite(lastCaptureTs)) {
    return true;
  }
  if (!Number.isFinite(now) || !Number.isFinite(intervalMs)) {
    return false;
  }
  return now - lastCaptureTs >= intervalMs;
}

export function downsample(
  snapshots: TimelineSnapshot[],
  bucketMs: number,
): TimelineSnapshot[] {
  if (snapshots.length <= 1) {
    return [...snapshots];
  }

  if (!Number.isFinite(bucketMs) || bucketMs <= 0) {
    return [...snapshots].sort(
      (a, b) => parseTimestampMs(a.timestampIso) - parseTimestampMs(b.timestampIso),
    );
  }

  const buckets = new Map<
    number,
    { snap: TimelineSnapshot; ts: number; score: number }
  >();

  for (const snap of snapshots) {
    const ts = parseTimestampMs(snap.timestampIso);
    if (Number.isNaN(ts)) continue;

    const bucketKey = Math.floor(ts / bucketMs);
    const score = scoreSnapshotSeverity(snap);
    const current = buckets.get(bucketKey);

    if (
      !current ||
      score > current.score ||
      (score === current.score && ts >= current.ts)
    ) {
      buckets.set(bucketKey, { snap, ts, score });
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.ts - b.ts)
    .map((entry) => entry.snap);
}

export function pruneByRetention(
  snapshots: TimelineSnapshot[],
  now: number,
  tiers: RetentionTier[],
): TimelineSnapshot[] {
  if (snapshots.length === 0 || tiers.length === 0) {
    return [];
  }

  const sortedTiers = [...tiers].sort((a, b) => a.maxAgeMs - b.maxAgeMs);
  const maxHorizonMs = sortedTiers[sortedTiers.length - 1].maxAgeMs;
  const tierBuckets: TimelineSnapshot[][] = sortedTiers.map(() => []);

  for (const snap of snapshots) {
    const ts = parseTimestampMs(snap.timestampIso);
    if (Number.isNaN(ts)) continue;

    const ageMs = now - ts;
    if (ageMs > maxHorizonMs) {
      continue;
    }

    const tierIdx = sortedTiers.findIndex((tier) => ageMs <= tier.maxAgeMs);
    if (tierIdx >= 0) {
      tierBuckets[tierIdx].push(snap);
    }
  }

  const retainedById = new Map<string, TimelineSnapshot>();
  for (let i = 0; i < sortedTiers.length; i += 1) {
    const bucketed = downsample(tierBuckets[i], sortedTiers[i].bucketMs);
    for (const snap of bucketed) {
      retainedById.set(snap.id, snap);
    }
  }

  return Array.from(retainedById.values()).sort(
    (a, b) => parseTimestampMs(a.timestampIso) - parseTimestampMs(b.timestampIso),
  );
}
