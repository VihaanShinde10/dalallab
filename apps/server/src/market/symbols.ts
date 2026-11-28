import { LARGE_CAPS, type Instrument } from '@dl/shared';
import type { MarketDataProvider } from './provider.ts';

// Symbol master. NSE publishes its listed-equity file publicly; we load it
// into memory for instant, typo-tolerant prefix search, and fall back to the
// data provider's search for anything we don't have (e.g. BSE-only names).

const NSE_EQUITY_LIST = 'https://archives.nseindia.com/content/equities/EQUITY_L.csv';
const NIFTY50_LIST = 'https://archives.nseindia.com/content/indices/ind_nifty50list.csv';

interface Entry extends Instrument {
  lowerName: string;
}

export function parseEquityCsv(csv: string): Instrument[] {
  const lines = csv.split(/\r?\n/).slice(1);
  const out: Instrument[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    // Company names can contain commas only when quoted; NSE's file doesn't quote, but be safe.
    const cols = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').trim()) ?? [];
    const [symbol, name, series, , , , isin] = cols;
    if (!symbol || !name) continue;
    if (series && !['EQ', 'BE', 'BZ', 'SM', 'ST'].includes(series)) continue;
    out.push({ symbol: symbol.toUpperCase(), name, exchange: 'NSE', isin });
  }
  return out;
}

export class SymbolMaster {
  private entries: Entry[] = [];
  private bySymbol = new Map<string, Entry>();
  nifty50: string[] = [...LARGE_CAPS];
  loadedFrom: 'nse' | 'fallback' = 'fallback';

  constructor(private provider: MarketDataProvider) {
    this.set(LARGE_CAPS.map((s) => ({ symbol: s, name: s, exchange: 'NSE' as const })));
  }

  set(list: Instrument[]) {
    this.entries = list.map((i) => ({ ...i, lowerName: i.name.toLowerCase() }));
    this.bySymbol = new Map(this.entries.map((e) => [e.symbol, e]));
  }

  async load(fetchImpl: typeof fetch = fetch): Promise<void> {
    try {
      const res = await fetchImpl(NSE_EQUITY_LIST, { headers: { 'user-agent': 'Mozilla/5.0 DalalLab/1.0' }, signal: AbortSignal.timeout(15_000) });
      if (res.ok) {
        const list = parseEquityCsv(await res.text());
        if (list.length > 500) {
          this.set(list);
          this.loadedFrom = 'nse';
        }
      }
    } catch {
      /* keep fallback */
    }
    try {
      const res = await fetchImpl(NIFTY50_LIST, { headers: { 'user-agent': 'Mozilla/5.0 DalalLab/1.0' }, signal: AbortSignal.timeout(15_000) });
      if (res.ok) {
        const rows = (await res.text()).split(/\r?\n/).slice(1).map((l) => l.split(',')[2]?.trim()).filter(Boolean) as string[];
        if (rows.length >= 45) this.nifty50 = rows;
      }
    } catch {
      /* keep fallback */
    }
  }

  name(symbol: string): string | undefined {
    const e = this.bySymbol.get(symbol);
    return e && e.name !== e.symbol ? e.name : undefined;
  }

  has(symbol: string): boolean {
    return this.bySymbol.has(symbol);
  }

  localSearch(query: string, limit = 15): Instrument[] {
    const q = query.trim().toUpperCase();
    if (!q) return [];
    const ql = q.toLowerCase();
    const scored: { e: Entry; s: number }[] = [];
    for (const e of this.entries) {
      let s = -1;
      if (e.symbol === q) s = 100;
      else if (e.symbol.startsWith(q)) s = 80 - Math.min(e.symbol.length - q.length, 20);
      else if (e.lowerName.startsWith(ql)) s = 60;
      else if (e.lowerName.includes(` ${ql}`)) s = 45;
      else if (e.symbol.includes(q)) s = 35;
      else if (ql.length >= 3 && e.lowerName.includes(ql)) s = 25;
      if (s >= 0) scored.push({ e, s });
    }
    scored.sort((a, b) => b.s - a.s || a.e.symbol.length - b.e.symbol.length || a.e.symbol.localeCompare(b.e.symbol));
    return scored.slice(0, limit).map(({ e }) => ({ symbol: e.symbol, name: e.name, exchange: 'NSE' as const, isin: e.isin }));
  }

  async search(query: string, limit = 15): Promise<Instrument[]> {
    const local = this.localSearch(query, limit);
    if (local.length >= 5 || query.trim().length < 2) return local;
    try {
      const remote = await this.provider.search(query);
      const seen = new Set(local.map((i) => `${i.exchange}:${i.symbol}`));
      for (const r of remote) {
        const k = `${r.exchange}:${r.symbol}`;
        // NSE file already covers NSE names; prefer remote only for unknowns.
        if (seen.has(k) || (r.exchange === 'NSE' && this.has(r.symbol))) continue;
        seen.add(k);
        local.push(r);
      }
    } catch {
      /* local results are fine */
    }
    return local.slice(0, limit);
  }
}
