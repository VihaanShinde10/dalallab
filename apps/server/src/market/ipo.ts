import type { Ipo } from '@dl/shared';
import { TtlCache } from './provider.ts';

// IPO calendar via Upstox's official IPO API (needs an access token from an
// Upstox developer app). NSE's own IPO endpoints sit behind bot protection,
// so we deliberately don't scrape them.

export type IpoStatus = Ipo['status'];

export class IpoService {
  private cache = new TtlCache<Ipo[]>(10);
  constructor(private token: string | undefined, private fetchImpl: typeof fetch = fetch) {}

  get configured() {
    return !!this.token;
  }

  list(status: IpoStatus): Promise<Ipo[]> {
    if (!this.token) return Promise.resolve([]);
    return this.cache.get(status, 15 * 60_000, async () => {
      const all: Ipo[] = [];
      for (let page = 1; page <= 5; page++) {
        const url = `https://api.upstox.com/v2/ipos?status=${status}&page_number=${page}&records=30`;
        const res = await this.fetchImpl(url, {
          headers: { accept: 'application/json', authorization: `Bearer ${this.token}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`IPO source responded ${res.status}`);
        const json: any = await res.json();
        for (const d of json.data ?? []) {
          all.push({
            id: String(d.id),
            symbol: String(d.symbol ?? ''),
            name: String(d.name ?? d.symbol),
            status: d.status,
            issueType: d.issue_type === 'sme' ? 'sme' : 'regular',
            issueSizeCr: Number(d.issue_size) || 0,
            industry: String(d.industry ?? ''),
            minPrice: Number(d.minimum_price) || 0,
            maxPrice: Number(d.maximum_price) || 0,
            biddingStart: String(d.bidding_start_date ?? ''),
            biddingEnd: String(d.bidding_end_date ?? ''),
            subscription: Number(d.total_subscription) || 0,
          });
        }
        const total = json.meta_data?.page?.total_pages ?? 1;
        if (page >= total) break;
      }
      return all;
    });
  }
}
