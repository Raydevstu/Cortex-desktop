import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { TimelineSnapshot } from './cortex-types';
import type { TwinArchiveStats } from './cortex-engine';
import { pruneByRetention, type RetentionTier } from './twin-retention';

export const DEFAULT_ARCHIVE_CAPACITY = 20_000;
const IDB_NAME = 'cortexos-twin';
const IDB_VERSION = 1;
const IDB_STORE = 'snapshots';
const IDB_TS_INDEX = 'by_ts';

export type { TwinArchiveStats };

export interface TwinArchive {
  append(s: TimelineSnapshot): Promise<void>;
  appendMany(s: TimelineSnapshot[]): Promise<void>;
  latestN(n: number): Promise<TimelineSnapshot[]>;
  range(fromIso: string, toIso: string): Promise<TimelineSnapshot[]>;
  count(): Promise<number>;
  stats(): Promise<TwinArchiveStats>;
  prune(now: number, tiers: RetentionTier[]): Promise<number>;
}

function compareByTimestamp(a: TimelineSnapshot, b: TimelineSnapshot): number {
  const diff = Date.parse(a.timestampIso) - Date.parse(b.timestampIso);
  if (diff !== 0) return diff;
  return a.id.localeCompare(b.id);
}

function toUtcIso(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : iso;
}

export class InMemoryTwinArchive implements TwinArchive {
  private readonly byId = new Map<string, TimelineSnapshot>();
  private ordered: TimelineSnapshot[] = [];
  private readonly maxFrames: number;

  constructor(maxFrames = DEFAULT_ARCHIVE_CAPACITY) {
    this.maxFrames = Math.max(1, maxFrames);
  }

  private rebuildOrderAndCap(): void {
    this.ordered = Array.from(this.byId.values()).sort(compareByTimestamp);
    if (this.ordered.length > this.maxFrames) {
      const overflow = this.ordered.length - this.maxFrames;
      const evicted = this.ordered.slice(0, overflow);
      for (const item of evicted) {
        this.byId.delete(item.id);
      }
      this.ordered = this.ordered.slice(overflow);
    }
  }

  async append(s: TimelineSnapshot): Promise<void> {
    this.byId.set(s.id, s);
    this.rebuildOrderAndCap();
  }

  async appendMany(items: TimelineSnapshot[]): Promise<void> {
    if (items.length === 0) return;
    for (const item of items) {
      this.byId.set(item.id, item);
    }
    this.rebuildOrderAndCap();
  }

  async latestN(n: number): Promise<TimelineSnapshot[]> {
    if (n <= 0) return [];
    return this.ordered.slice(-n);
  }

  async range(fromIso: string, toIso: string): Promise<TimelineSnapshot[]> {
    const fromMs = Date.parse(fromIso);
    const toMs = Date.parse(toIso);
    if (Number.isNaN(fromMs) || Number.isNaN(toMs) || fromMs > toMs) {
      return [];
    }
    return this.ordered.filter((snap) => {
      const ts = Date.parse(snap.timestampIso);
      return ts >= fromMs && ts <= toMs;
    });
  }

  async count(): Promise<number> {
    return this.ordered.length;
  }

  async stats(): Promise<TwinArchiveStats> {
    const count = this.ordered.length;
    if (count === 0) return { count: 0 };
    return {
      count,
      oldestIso: this.ordered[0].timestampIso,
      newestIso: this.ordered[count - 1].timestampIso,
    };
  }

  async prune(now: number, tiers: RetentionTier[]): Promise<number> {
    const beforeCount = this.ordered.length;
    if (beforeCount === 0) return 0;

    const retained = pruneByRetention(this.ordered, now, tiers);
    this.byId.clear();
    for (const snap of retained) {
      this.byId.set(snap.id, snap);
    }
    this.rebuildOrderAndCap();
    return beforeCount - this.ordered.length;
  }
}

interface TwinArchiveSchema extends DBSchema {
  snapshots: {
    key: string;
    value: TimelineSnapshot;
    indexes: {
      by_ts: string;
    };
  };
}

export class IndexedDbTwinArchive implements TwinArchive {
  private dbPromise: Promise<IDBPDatabase<TwinArchiveSchema>> | null = null;
  private readonly fallback: InMemoryTwinArchive;
  private readonly maxFrames: number;

  constructor(maxFrames = DEFAULT_ARCHIVE_CAPACITY) {
    this.maxFrames = Math.max(1, maxFrames);
    this.fallback = new InMemoryTwinArchive(this.maxFrames);
  }

  private async getDb(): Promise<IDBPDatabase<TwinArchiveSchema> | null> {
    if (typeof indexedDB === 'undefined') {
      return null;
    }
    if (!this.dbPromise) {
      this.dbPromise = openDB<TwinArchiveSchema>(IDB_NAME, IDB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            const store = db.createObjectStore(IDB_STORE, { keyPath: 'id' });
            store.createIndex(IDB_TS_INDEX, 'timestampIso', { unique: false });
          }
        },
      });
    }
    try {
      return await this.dbPromise;
    } catch {
      return null;
    }
  }

  private async enforceCapacity(
    db: IDBPDatabase<TwinArchiveSchema>,
  ): Promise<void> {
    const total = await db.count(IDB_STORE);
    if (total <= this.maxFrames) return;

    let overflow = total - this.maxFrames;
    const tx = db.transaction(IDB_STORE, 'readwrite');
    let cursor = await tx.store.index(IDB_TS_INDEX).openCursor();
    while (cursor && overflow > 0) {
      await cursor.delete();
      overflow -= 1;
      cursor = await cursor.continue();
    }
    await tx.done;
  }

  async append(s: TimelineSnapshot): Promise<void> {
    const db = await this.getDb();
    if (!db) {
      return this.fallback.append(s);
    }
    await db.put(IDB_STORE, s);
    await this.enforceCapacity(db);
  }

  async appendMany(items: TimelineSnapshot[]): Promise<void> {
    if (items.length === 0) return;
    const db = await this.getDb();
    if (!db) {
      return this.fallback.appendMany(items);
    }
    const tx = db.transaction(IDB_STORE, 'readwrite');
    for (const item of items) {
      await tx.store.put(item);
    }
    await tx.done;
    await this.enforceCapacity(db);
  }

  async latestN(n: number): Promise<TimelineSnapshot[]> {
    if (n <= 0) return [];
    const db = await this.getDb();
    if (!db) {
      return this.fallback.latestN(n);
    }
    const tx = db.transaction(IDB_STORE, 'readonly');
    const results: TimelineSnapshot[] = [];
    let cursor = await tx.store.index(IDB_TS_INDEX).openCursor(null, 'prev');
    while (cursor && results.length < n) {
      results.push(cursor.value);
      cursor = await cursor.continue();
    }
    await tx.done;
    return results.reverse();
  }

  async range(fromIso: string, toIso: string): Promise<TimelineSnapshot[]> {
    const db = await this.getDb();
    if (!db) {
      return this.fallback.range(fromIso, toIso);
    }
    const fromUtc = toUtcIso(fromIso);
    const toUtc = toUtcIso(toIso);
    if (fromUtc > toUtc) return [];
    return db.getAllFromIndex(
      IDB_STORE,
      IDB_TS_INDEX,
      IDBKeyRange.bound(fromUtc, toUtc),
    );
  }

  async count(): Promise<number> {
    const db = await this.getDb();
    if (!db) {
      return this.fallback.count();
    }
    return db.count(IDB_STORE);
  }

  async stats(): Promise<TwinArchiveStats> {
    const db = await this.getDb();
    if (!db) {
      return this.fallback.stats();
    }
    const count = await db.count(IDB_STORE);
    if (count === 0) return { count: 0 };
    const tx = db.transaction(IDB_STORE, 'readonly');
    const idx = tx.store.index(IDB_TS_INDEX);
    const oldestCursor = await idx.openCursor(null, 'next');
    const newestCursor = await idx.openCursor(null, 'prev');
    await tx.done;
    return {
      count,
      oldestIso: oldestCursor?.value.timestampIso,
      newestIso: newestCursor?.value.timestampIso,
    };
  }

  async prune(now: number, tiers: RetentionTier[]): Promise<number> {
    const db = await this.getDb();
    if (!db) {
      return this.fallback.prune(now, tiers);
    }
    const all = await db.getAllFromIndex(IDB_STORE, IDB_TS_INDEX);
    if (all.length === 0) return 0;

    const retained = pruneByRetention(all, now, tiers);
    if (retained.length === all.length) return 0;

    const tx = db.transaction(IDB_STORE, 'readwrite');
    await tx.store.clear();
    for (const snap of retained) {
      await tx.store.put(snap);
    }
    await tx.done;
    return all.length - retained.length;
  }
}

export function createTwinArchive(): TwinArchive {
  if (typeof indexedDB !== 'undefined') {
    return new IndexedDbTwinArchive();
  }
  return new InMemoryTwinArchive();
}
