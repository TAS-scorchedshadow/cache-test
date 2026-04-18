import { signal, computed } from '@angular/core';

export enum CacheOp {
  Update = 'update',
  Add = 'add',
  Delete = 'delete',
}

/** The three kinds of pending change the cache can represent. */
export type CacheEntry<T> =
  | { op: CacheOp.Update; diff: Partial<T>; expiresAt: Date | null }
  | { op: CacheOp.Add; record: T; expiresAt: Date | null }
  | { op: CacheOp.Delete; expiresAt: Date | null };

export type CacheType = {
  cache_entry_type: CacheOp | null;
};

/**
 * A generic, service-agnostic cache that tracks pending mutations as typed
 * entries keyed by record id.
 *
 * Each entry is one of three operation types (see `CacheOp`):
 *  - `Add`    — a full record not yet acknowledged by the server.
 *  - `Update` — a partial diff to overlay onto an existing server record.
 *  - `Delete` — a marker indicating the record is pending removal.
 *
 * Entries are stored in an Angular signal in client service. Clients will create and own their own cache
 * We expose the following
 * 1. snapshot - Debugging for Cache
 * 2. applyToList() - Apply cache operations to a list
 * 3. tagList() - Same as above except
 *   - update entries aren't updated but instead have an update tag.
 *   - deleted entries aren't deleted but instead have an delete tag.
 *
 * Each writer accepts an optional `timeoutSecs`. Expiry is evaluated lazily
 * on read — expired entries are skipped in `applyToList`/`tagList` and
 * physically removed at the start of the next write via `evictExpired`.
 *
 * Special write behaviours:
 *  - `update` on a pending `Add` entry merges the diff into the staged
 *    record and keeps the entry as `Add` (so the record stays visible).
 *  - `invalidateFromResponse` compares the server payload against staged
 *    entries and evicts only those the server has already caught up with,
 *    leaving in-flight mutations untouched.
 *
 * Typical flow:
 * 1. User triggers an operation, update, add, delete
 * 2. Relevant service for operation holds a cache. Upon the call we write into the diff cache
 * 3. Since no response is returned from the backend at this point in time ALWAYS assume it succeeded
 *      -> In future we can use backend response to invalidate cache
 * 4. Upon next fetch call invalidate(). Invalidate the cache by seeing if the operation is in the returned data
 */
export class ServiceCache<T extends { id: string }> {
  private entries = signal<Record<string, CacheEntry<T>>>({});

  /** Read-only view of all current cache entries, reactive to every mutation. */
  // Mostly used for debugging
  readonly snapshot = computed(() =>
    Object.entries(this.entries()).map(([id, entry]) => ({ id, ...entry })),
  );

  // ── Writers ──────────────────────────────────────────────────────────────

  /** Stage a full new record (create). */
  add(record: T, timeoutSecs?: number): void {
    this.evictExpired();
    const expiresAt = timeoutSecs != null ? new Date(Date.now() + timeoutSecs * 1000) : null;
    this.entries.update((current) => ({
      ...current,
      [record.id]: { op: CacheOp.Add, record, expiresAt },
    }));
  }

  /** Stage a partial diff for an existing record (update).
   *
   * Special cases:
   *  - op:'add' entry: diff is merged into the staged record (Case 4).
   *  - op:'update' entry: diffs accumulate into a single merged diff.
   */
  update(id: string, diff: Partial<T>, timeoutSecs?: number): void {
    this.evictExpired();
    const expiresAt = timeoutSecs != null ? new Date(Date.now() + timeoutSecs * 1000) : null;
    this.entries.update((current) => {
      const existing = current[id];

      // Case 4: pending add — merge diff into the staged record, keep op:'add'.
      if (existing?.op === CacheOp.Add) {
        return {
          ...current,
          [id]: { op: CacheOp.Add, record: { ...existing.record, ...diff }, expiresAt },
        };
      }

      // Pending update — accumulate diffs.
      const prevDiff = existing?.op === CacheOp.Update ? existing.diff : {};
      return {
        ...current,
        [id]: { op: CacheOp.Update, diff: { ...prevDiff, ...diff }, expiresAt },
      };
    });
  }

  /** Stage a deletion marker for an existing record (delete). */
  remove(id: string, timeoutSecs?: number): void {
    this.evictExpired();
    const expiresAt = timeoutSecs != null ? new Date(Date.now() + timeoutSecs * 1000) : null;
    this.entries.update((current) => ({
      ...current,
      [id]: { op: CacheOp.Delete, expiresAt },
    }));
  }

  /** Drop the cached entry for a single id (call after server confirms). */
  clear(id: string): void {
    this.entries.update(({ [id]: _dropped, ...rest }) => rest);
  }

  /** Drop all cached entries. */
  clearAll(): void {
    this.entries.set({});
  }

  /**
   * Selectively invalidate cache entries based on what the server returned.
   *
   * An entry is evicted when the server response shows it is no longer needed:
   *  - 'add'    → server now includes a record with that id.
   *  - 'update' → server's record already has every diffed field at the same value.
   *  - 'delete' → server no longer includes a record with that id.
   *
   * Entries that are still ahead of the server (mutation in-flight or not yet
   * processed) are left untouched so the UI stays consistent.
   */
  invalidateFromResponse(serverRecords: T[]): void {
    const serverById = new Map(serverRecords.map((r) => [r.id, r]));

    this.entries.update((current) => {
      const retained: Record<string, CacheEntry<T>> = {};

      for (const [id, entry] of Object.entries(current)) {
        if (this.isExpired(entry)) continue; // already stale — drop it

        if (entry.op === CacheOp.Add) {
          if (!serverById.has(id)) retained[id] = entry;
        } else if (entry.op === CacheOp.Update) {
          const serverRecord = serverById.get(id);
          if (!serverRecord) {
            retained[id] = entry;
          } else {
            const stillPending = (Object.keys(entry.diff) as (keyof T)[]).some(
              (key) => !this.deepEqual(serverRecord[key], entry.diff[key]),
            );
            if (stillPending) retained[id] = entry;
          }
        } else if (entry.op === CacheOp.Delete) {
          if (serverById.has(id)) retained[id] = entry;
        }
      }

      return retained;
    });
  }

  // ── Readers ───────────────────────────────────────────────────────────────

  /** Return the raw cache entry for an id, or `undefined` if there is none (or expired). */
  get(id: string): CacheEntry<T> | undefined {
    const entry = this.entries()[id];
    return entry && !this.isExpired(entry) ? entry : undefined;
  }

  /**
   * Apply all staged entries to a list of records from the API.
   * Expired entries are skipped as if they were never set.
   *  - 'delete' records are filtered out.
   *  - 'update' diffs are spread onto their matching record.
   *  - 'add'    records whose id is not already in the list are appended.
   */
  applyToList(records: T[]): (T & CacheType)[] {
    const snapshot = this.entries();
    const now = Date.now();
    const live = (e: CacheEntry<T>) => e.expiresAt === null || e.expiresAt.getTime() > now;

    const updated = records
      .filter((r) => {
        const e = snapshot[r.id];
        return !(e && e.op === 'delete' && live(e));
      })
      .map((r): T & CacheType => {
        const e = snapshot[r.id];
        if (e && e.op === CacheOp.Update && live(e)) {
          return { ...r, ...e.diff, cache_entry_type: CacheOp.Update };
        }
        if (e && e.op === CacheOp.Delete && live(e)) {
          return { ...r, cache_entry_type: CacheOp.Delete };
        }
        return { ...r, cache_entry_type: null };
      });

    const existingIds = new Set(records.map((r) => r.id));
    const additions = Object.values(snapshot)
      .filter(
        (e): e is { op: CacheOp.Add; record: T; expiresAt: Date | null } =>
          e.op === CacheOp.Add &&
          live(e) &&
          !existingIds.has((e as { op: CacheOp.Add; record: T; expiresAt: Date | null }).record.id),
      )
      .map((e): T & CacheType => ({ ...e.record, cache_entry_type: CacheOp.Add }));

    return [...updated, ...additions];
  }

  /**
   * Like `applyToList` but without spreading diffs onto records.
   * Each record is returned with its confirmed server data unchanged —
   * only `cache_entry_type` is attached to indicate pending status.
   *
   * Use this when you want to show a pending indicator but keep displaying
   * the last confirmed values rather than optimistic data.
   *  - 'delete' records are kept in the list and tagged (not filtered out).
   *  - 'add'    records whose id is not in the list are still appended
   *             (their staged data is the only data available).
   *  - 'update' records are returned as-is with cache_entry_type:'update'.
   */
  tagList(records: T[]): (T & CacheType)[] {
    const snapshot = this.entries();
    const now = Date.now();
    const live = (e: CacheEntry<T>) => e.expiresAt === null || e.expiresAt.getTime() > now;

    const tagged = records.map((r): T & CacheType => {
      const e = snapshot[r.id];
      const op = e && live(e) ? e.op : null;
      return { ...r, cache_entry_type: op };
    });

    const existingIds = new Set(records.map((r) => r.id));
    const additions = Object.values(snapshot)
      .filter(
        (e): e is { op: CacheOp.Add; record: T; expiresAt: Date | null } =>
          e.op === CacheOp.Add &&
          live(e) &&
          !existingIds.has((e as { op: CacheOp.Add; record: T; expiresAt: Date | null }).record.id),
      )
      .map((e): T & CacheType => ({ ...e.record, cache_entry_type: CacheOp.Add }));

    return [...tagged, ...additions];
  }

  /** Single-record variant of `applyToList`. Spreads any pending diff onto the record,
   *  or returns `null` if the record has a pending delete. */
  apply(record: T): (T & CacheType) | null {
    const results = this.applyToList([record]);
    // applyToList filters out deletes, so an empty result means the record is pending deletion.
    return results[0] ?? null;
  }

  /** Single-record variant of `tagList`. Returns the record tagged with its pending op
   *  (server values are never changed). */
  tag(record: T): T & CacheType {
    return this.tagList([record])[0];
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /**
   * Remove all expired entries from the signal in one atomic update.
   * Called at the start of every operation so stale entries never
   * accumulate beyond the next mutation.
   */
  private evictExpired(): void {
    const now = Date.now();
    this.entries.update((current) => {
      const evicted = Object.entries(current).filter(
        ([, entry]) => entry.expiresAt === null || entry.expiresAt.getTime() > now,
      );
      // Return the same reference if nothing changed to avoid a signal emission.
      if (evicted.length === Object.keys(current).length) return current;
      return Object.fromEntries(evicted) as Record<string, CacheEntry<T>>;
    });
  }

  private isExpired(entry: CacheEntry<T>): boolean {
    return entry.expiresAt !== null && entry.expiresAt.getTime() <= Date.now();
  }

  private deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a == null || b == null) return false;
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    const keysA = Object.keys(a as object);
    const keysB = Object.keys(b as object);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) =>
      this.deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
}
