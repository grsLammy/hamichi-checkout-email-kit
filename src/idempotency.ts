/**
 * Claim-then-complete idempotency, the same pattern the Webhook Kit uses
 * (`is_processing_or_processed` / `mark_as_processing` / `mark_as_processed`).
 *
 * The in-memory store below works for ONE process only. If you run two or more
 * instances (or serverless), use a shared store: see examples/postgres-store.ts.
 */

export type ClaimResult = "claimed" | "duplicate" | "in_progress";

export interface IdempotencyStore {
  /**
   * Atomically claim `key`. Must be safe under concurrency across instances.
   * - "claimed": you own it until `leaseMs` passes. Do the work, then call complete().
   * - "duplicate": already completed. Skip it and answer 2xx.
   * - "in_progress": someone else holds a live lease. Answer non-2xx so the sender retries later.
   * An expired lease (a crashed worker) can be claimed again.
   */
  claim(key: string, leaseMs: number): Promise<ClaimResult>;
  /** Mark `key` as done. Later claims return "duplicate". */
  complete(key: string): Promise<void>;
  /** Give up a claim after a failure so the retry can process it. */
  release(key: string): Promise<void>;
}

export interface MemoryIdempotencyOptions {
  /** Clock in milliseconds. Injectable for tests. */
  now?: () => number;
  /** Upper bound on remembered keys. Oldest completed keys are dropped first. Default 100000. */
  maxEntries?: number;
}

type Entry = { state: "processing"; until: number } | { state: "done" };

/** Single-process store. Fine for tests, a single VM, or a local script. Not for multiple instances. */
export function createMemoryIdempotencyStore(options: MemoryIdempotencyOptions = {}): IdempotencyStore {
  const now = options.now ?? (() => Date.now());
  const maxEntries = options.maxEntries ?? 100_000;
  const entries = new Map<string, Entry>();

  function evictIfNeeded(): void {
    if (entries.size <= maxEntries) return;
    for (const [key, entry] of entries) {
      if (entries.size <= maxEntries) break;
      if (entry.state === "done") entries.delete(key);
    }
  }

  return {
    async claim(key, leaseMs) {
      const entry = entries.get(key);
      if (entry?.state === "done") return "duplicate";
      if (entry?.state === "processing" && entry.until > now()) return "in_progress";
      entries.delete(key);
      entries.set(key, { state: "processing", until: now() + leaseMs });
      evictIfNeeded();
      return "claimed";
    },
    async complete(key) {
      entries.delete(key);
      entries.set(key, { state: "done" });
      evictIfNeeded();
    },
    async release(key) {
      if (entries.get(key)?.state === "processing") entries.delete(key);
    },
  };
}

/** One receipt per Checkout Session, not per Event. */
export function receiptClaimKey(sessionId: string): string {
  return `checkout-email:receipt:${sessionId}`;
}
