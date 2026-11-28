import { marketPhase, type InstrumentKey, type Quote } from '@dl/shared';
import type { Clock } from '../clock.ts';
import type { EventBus } from '../events.ts';
import type { MarketDataProvider } from './provider.ts';

// QuoteHub = fan-in / fan-out.
// N browser tabs watching RELIANCE cause exactly ONE upstream poll per cycle:
// every subscriber registers interest, the hub polls the union of interests
// in batches, diffs against its cache, and publishes only what changed.

const BATCH = 50;
const LIVE_INTERVAL_MS = 2_000;
const IDLE_INTERVAL_MS = 60_000;
const MAX_BACKOFF_MS = 60_000;

export class QuoteHub {
  private cache = new Map<InstrumentKey, Quote>();
  private fetchedAt = new Map<InstrumentKey, number>();
  private interest = new Map<InstrumentKey, number>();
  private extraInterest: () => InstrumentKey[] = () => [];
  private timer: NodeJS.Timeout | null = null;
  private failures = 0;
  private inflight = new Map<InstrumentKey, Promise<void>>();
  lastError: string | null = null;
  lastPollAt = 0;

  constructor(
    private provider: MarketDataProvider,
    private bus: EventBus,
    private clock: Clock,
  ) {}

  /** Keys the engine needs regardless of who is watching (open orders, GTTs, positions). */
  setEngineInterest(fn: () => InstrumentKey[]) {
    this.extraInterest = fn;
  }

  subscribe(keys: InstrumentKey[]) {
    const fresh: InstrumentKey[] = [];
    for (const k of keys) {
      const c = this.interest.get(k) ?? 0;
      this.interest.set(k, c + 1);
      if (c === 0 && !this.cache.has(k)) fresh.push(k);
    }
    if (fresh.length) void this.refresh(fresh).catch(() => {});
  }

  unsubscribe(keys: InstrumentKey[]) {
    for (const k of keys) {
      const c = (this.interest.get(k) ?? 0) - 1;
      if (c <= 0) this.interest.delete(k);
      else this.interest.set(k, c);
    }
  }

  peek(key: InstrumentKey): Quote | undefined {
    return this.cache.get(key);
  }

  peekMany(keys: InstrumentKey[]): Quote[] {
    return keys.map((k) => this.cache.get(k)).filter((q): q is Quote => !!q);
  }

  /** Get a quote no older than maxAgeMs, fetching if needed (de-duplicated). */
  async get(key: InstrumentKey, maxAgeMs = 5_000): Promise<Quote | undefined> {
    const at = this.fetchedAt.get(key) ?? 0;
    if (Date.now() - at > maxAgeMs) {
      try {
        await this.refresh([key]);
      } catch {
        /* serve stale if we have it */
      }
    }
    return this.cache.get(key);
  }

  async getMany(keys: InstrumentKey[], maxAgeMs = 5_000): Promise<Quote[]> {
    const stale = keys.filter((k) => Date.now() - (this.fetchedAt.get(k) ?? 0) > maxAgeMs);
    if (stale.length) {
      try {
        await this.refresh(stale);
      } catch {
        /* stale ok */
      }
    }
    return this.peekMany(keys);
  }

  /** Inject quotes directly (used by tests and by alternative push feeds). */
  ingest(quotes: Quote[]) {
    const changed: Quote[] = [];
    const now = Date.now();
    for (const q of quotes) {
      const prev = this.cache.get(q.key);
      this.fetchedAt.set(q.key, now);
      if (!prev || prev.ltp !== q.ltp || prev.volume !== q.volume || prev.high !== q.high || prev.low !== q.low) {
        this.cache.set(q.key, q);
        changed.push(q);
      }
    }
    if (changed.length) this.bus.emit('quotes', changed);
  }

  async refresh(keys: InstrumentKey[]): Promise<void> {
    const todo = [...new Set(keys)];
    const waits: Promise<void>[] = [];
    const need: InstrumentKey[] = [];
    for (const k of todo) {
      const p = this.inflight.get(k);
      if (p) waits.push(p);
      else need.push(k);
    }
    for (let i = 0; i < need.length; i += BATCH) {
      const chunk = need.slice(i, i + BATCH);
      const p = this.provider.getQuotes(chunk).then((qs) => this.ingest(qs));
      const guarded = p.finally(() => chunk.forEach((k) => this.inflight.delete(k)));
      chunk.forEach((k) => this.inflight.set(k, guarded));
      waits.push(guarded);
    }
    await Promise.all(waits);
  }

  start() {
    const loop = async () => {
      const phase = marketPhase(this.clock.now());
      const keys = [...new Set([...this.interest.keys(), ...this.extraInterest()])];
      try {
        if (keys.length) await this.refresh(keys);
        this.failures = 0;
        this.lastError = null;
        this.lastPollAt = Date.now();
      } catch (err) {
        this.failures++;
        this.lastError = (err as Error).message;
      }
      const base = phase === 'CLOSED' ? IDLE_INTERVAL_MS : LIVE_INTERVAL_MS;
      // Exponential backoff with jitter when the upstream is failing.
      const delay = this.failures
        ? Math.min(MAX_BACKOFF_MS, base * 2 ** this.failures) * (0.75 + Math.random() * 0.5)
        : base;
      this.timer = setTimeout(loop, delay);
    };
    this.timer = setTimeout(loop, 500);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  stats() {
    return { cached: this.cache.size, watched: this.interest.size, failures: this.failures, lastError: this.lastError, lastPollAt: this.lastPollAt };
  }
}
