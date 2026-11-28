import type { Candle, ChartInterval, Fundamentals, Instrument, InstrumentKey, Quote } from '@dl/shared';

// The seam between the trading platform and wherever prices come from.
// Yahoo implements it today; a licensed broker feed (Kite Connect, Upstox,
// TrueData...) can implement it tomorrow without touching the engine or UI.
export interface MarketDataProvider {
  readonly name: string;
  getQuotes(keys: InstrumentKey[]): Promise<Quote[]>;
  getCandles(key: InstrumentKey, interval: ChartInterval): Promise<Candle[]>;
  search(query: string): Promise<Instrument[]>;
  getFundamentals(key: InstrumentKey): Promise<Fundamentals>;
}

/** Small TTL cache with in-flight request de-duplication ("single flight"). */
export class TtlCache<V> {
  private store = new Map<string, { v: V; exp: number }>();
  private inflight = new Map<string, Promise<V>>();
  constructor(private maxEntries = 500) {}

  async get(key: string, ttlMs: number, load: () => Promise<V>): Promise<V> {
    const hit = this.store.get(key);
    if (hit && hit.exp > Date.now()) return hit.v;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = load()
      .then((v) => {
        if (this.store.size >= this.maxEntries) {
          const oldest = this.store.keys().next().value;
          if (oldest !== undefined) this.store.delete(oldest);
        }
        this.store.set(key, { v, exp: Date.now() + ttlMs });
        return v;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}
