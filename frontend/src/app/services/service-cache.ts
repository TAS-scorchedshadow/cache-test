import { signal, computed } from '@angular/core';

/** The three kinds of pending change the cache can represent. */
export type CacheEntry<T> =
  | { op: 'update'; diff: Partial<T>; expiresAt: Date | null }
  | { op: 'add'; record: T; expiresAt: Date | null }
  | { op: 'delete'; expiresAt: Date | null };

export type CacheType = {
  cache_entry_type: 'update' | 'add' | 'delete' | null;
};

/**
 * A generic, service-agnostic cache that tracks pending mutations as typed
 * entries keyed by record id.
 *
 * `applyToList` applies all three operation types in one pass:
 *  - 'update' entries are spread onto the matching record.
 *  - 'delete' entries cause the matching record to be filtered out.
 *  - 'add'    entries are appended for records not present in rawPeople.
 *
 * Entries are stored in an Angular signal so any `computed()` that calls
 * `applyToList` automatically re-evaluates whenever the cache changes.
 *
 * Each writer accepts an optional `timeoutMs`. When provided, the entry is
 * automatically cleared after that many milliseconds.
 *
 * Typical flow:
 *  1. User triggers a mutation (create / update / delete).
 *  2. Record the intent via `add`, `update`, or `remove`.
 *  3. Any `computed` that depends on `applyToList` re-runs automatically.
 *  4. Once the server confirms, call `clear(id)` to drop the entry.
 */
export class ServiceCache<T extends { id: string }> {
  private entries = signal<Record<string, CacheEntry<T>>>({});

  /** Read-only view of all current cache entries, reactive to every mutation. */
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
      [record.id]: { op: 'add', record, expiresAt },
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
      if (existing?.op === 'add') {
        return {
          ...current,
          [id]: { op: 'add', record: { ...existing.record, ...diff }, expiresAt },
        };
      }

      // Pending update — accumulate diffs.
      const prevDiff = existing?.op === 'update' ? existing.diff : {};
      return { ...current, [id]: { op: 'update', diff: { ...prevDiff, ...diff }, expiresAt } };
    });
  }

  /** Stage a deletion marker for an existing record (delete). */
  remove(id: string, timeoutSecs?: number): void {
    this.evictExpired();
    const expiresAt = timeoutSecs != null ? new Date(Date.now() + timeoutSecs * 1000) : null;
    this.entries.update((current) => ({
      ...current,
      [id]: { op: 'delete', expiresAt },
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

        if (entry.op === 'add') {
          // Keep if server hasn't acknowledged the new record yet.
          if (!serverById.has(id)) retained[id] = entry;
        } else if (entry.op === 'update') {
          const serverRecord = serverById.get(id);
          if (!serverRecord) {
            // Record gone from server entirely — keep entry as it may be re-added.
            retained[id] = entry;
          } else {
            // Keep if any diffed field still differs from the server value.
            const stillPending = (Object.keys(entry.diff) as (keyof T)[]).some(
              (key) => serverRecord[key] !== entry.diff[key],
            );
            if (stillPending) retained[id] = entry;
          }
        } else if (entry.op === 'delete') {
          // Keep if server still includes the record (deletion not yet processed).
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
        if (e && e.op === 'update' && live(e)) {
          return { ...r, ...e.diff, cache_entry_type: 'update' };
        }
        if (e && e.op === 'delete' && live(e)) {
          return { ...r, cache_entry_type: 'delete' };
        }
        return { ...r, cache_entry_type: null };
      });

    const existingIds = new Set(records.map((r) => r.id));
    const additions = Object.values(snapshot)
      .filter(
        (e): e is { op: 'add'; record: T; expiresAt: Date | null } =>
          e.op === 'add' &&
          live(e) &&
          !existingIds.has((e as { op: 'add'; record: T; expiresAt: Date | null }).record.id),
      )
      .map((e): T & CacheType => ({ ...e.record, cache_entry_type: 'add' }));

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
        (e): e is { op: 'add'; record: T; expiresAt: Date | null } =>
          e.op === 'add' &&
          live(e) &&
          !existingIds.has((e as { op: 'add'; record: T; expiresAt: Date | null }).record.id),
      )
      .map((e): T & CacheType => ({ ...e.record, cache_entry_type: 'add' }));

    return [...tagged, ...additions];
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
}
