import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { BarChart3, Bell, ExternalLink, Plus } from 'lucide-react';
import { formatCompactINR, formatINR, isValidKey, makeKey, type Exchange, type Fundamentals } from '@dl/shared';
import { useFundamentals, useStockNews, useWatchlistMutations, useWatchlists } from '../lib/queries';
import { NewsList } from '../components/NewsList';
import { useQuote } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { TradingChart } from '../components/TradingChart';
import { Button, Card, Change, cx, Empty, Price, Segmented, Spinner } from '../components/ui';

const pct = (v?: number) => (v === undefined ? '—' : `${(v * 100).toFixed(2)}%`);
const x = (v?: number, d = 2) => (v === undefined ? '—' : v.toFixed(d));
const rs = (v?: number) => (v === undefined ? '—' : `₹${formatINR(v)}`);
const cr = (v?: number) => (v === undefined ? '—' : `₹${formatCompactINR(v)}`);

export default function StockPage() {
  const { exchange = 'NSE', symbol = '' } = useParams();
  const ex = exchange.toUpperCase() as Exchange;
  const sym = decodeURIComponent(symbol).toUpperCase();
  const key = makeKey(ex, sym);
  const valid = isValidKey(key) && ex !== ('INDEX' as Exchange);
  const q = useQuote(valid ? key : null);
  const f = useFundamentals(key);
  const news = useStockNews(key);
  const { openTicket, openGtt, toast } = useUi();
  const lists = useWatchlists();
  const { add } = useWatchlistMutations();
  const nav = useNavigate();
  if (!valid) return <Empty title="Unknown instrument" />;
  const d = f.data;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-sm text-ink-3">
            <span className="font-semibold text-ink-2">{sym}</span>
            <Segmented size="sm" options={[{ id: 'NSE', label: 'NSE' }, { id: 'BSE', label: 'BSE' }]} value={ex} onChange={(e) => nav(`/stock/${e}/${encodeURIComponent(sym)}`, { replace: true })} />
            {d?.sector && <span>· {d.sector}</span>}
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{d?.name ?? q?.name ?? sym}</h1>
          <div className="mt-1 flex items-baseline gap-3">
            <span className="text-3xl font-semibold tracking-tight">
              <Price value={q?.ltp} />
            </span>
            {q && <Change value={q.change} pct={q.changePct} className="text-[15px]" />}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="buy" size="lg" onClick={() => openTicket({ symbol: sym, exchange: ex, side: 'BUY' })}>Buy</Button>
          <Button variant="sell" size="lg" onClick={() => openTicket({ symbol: sym, exchange: ex, side: 'SELL' })}>Sell</Button>
          <Button size="lg" onClick={() => openGtt({ symbol: sym, exchange: ex, side: 'BUY' })} title="Create GTT">
            <Bell className="size-4" />
          </Button>
          <Button
            size="lg"
            title="Add to watchlist 1"
            onClick={() => {
              const l = lists.data?.[0];
              if (l) add.mutate({ id: l.id, item: { symbol: sym, exchange: ex, name: d?.name } }, { onSuccess: () => toast({ kind: 'success', title: `${sym} added to ${l.name}` }) });
            }}
          >
            <Plus className="size-4" />
          </Button>
          <Link to={`/chart/${ex}/${encodeURIComponent(sym)}`}>
            <Button size="lg" title="Full chart">
              <BarChart3 className="size-4" />
            </Button>
          </Link>
        </div>
      </div>

      <Card className="h-[420px] overflow-hidden">
        <TradingChart instrumentKey={key} symbol={sym} />
      </Card>

      {q && (
        <Card>
          <div className="grid gap-6 p-5 md:grid-cols-2">
            <Range label="Today's range" low={q.low} high={q.high} value={q.ltp} />
            {q.low52 && q.high52 ? <Range label="52-week range" low={q.low52} high={q.high52} value={q.ltp} /> : <div />}
            <div className="grid grid-cols-4 gap-4 text-sm md:col-span-2">
              <Kv k="Open" v={rs(q.open)} />
              <Kv k="Prev. close" v={rs(q.prevClose)} />
              <Kv k="Volume" v={formatCompactINR(q.volume).replace('.00', '')} />
              <Kv k="Value traded" v={cr(q.volume * q.ltp)} />
            </div>
          </div>
        </Card>
      )}

      <Card title={`Latest news · ${sym}`}>
        <div className="px-5 pb-1">
          <NewsList items={news.data?.slice(0, 8)} loading={news.isLoading} error={news.error} emptyText={`No news about ${sym} in the last two weeks.`} />
        </div>
      </Card>

      {f.isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : f.isError || !d ? (
        <Card>
          <Empty title="Fundamentals unavailable" body="We couldn't load fundamentals for this stock right now. Prices and trading still work." />
        </Card>
      ) : (
        <>
          <Card title="Key ratios">
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 p-5 sm:grid-cols-3 lg:grid-cols-5">
              <Kv k="Market cap" v={cr(d.marketCap)} />
              <Kv k="P/E (TTM)" v={x(d.pe)} />
              <Kv k="Forward P/E" v={x(d.forwardPe)} />
              <Kv k="P/B" v={x(d.pb)} />
              <Kv k="EPS (TTM)" v={rs(d.eps)} />
              <Kv k="Book value" v={rs(d.bookValue)} />
              <Kv k="Dividend yield" v={pct(d.dividendYield)} />
              <Kv k="ROE" v={pct(d.roe)} />
              <Kv k="ROA" v={pct(d.roa)} />
              <Kv k="Debt / Equity" v={d.debtToEquity === undefined ? '—' : (d.debtToEquity / 100).toFixed(2)} />
              <Kv k="Profit margin" v={pct(d.profitMargin)} />
              <Kv k="Operating margin" v={pct(d.operatingMargin)} />
              <Kv k="Revenue growth (YoY)" v={pct(d.revenueGrowth)} />
              <Kv k="Earnings growth (YoY)" v={pct(d.earningsGrowth)} />
              <Kv k="Beta" v={x(d.beta)} />
              <Kv k="Revenue (TTM)" v={cr(d.totalRevenue)} />
              <Kv k="Total cash" v={cr(d.totalCash)} />
              <Kv k="Total debt" v={cr(d.totalDebt)} />
              <Kv k="Free cash flow" v={cr(d.freeCashflow)} />
              <Kv k="Current ratio" v={x(d.currentRatio)} />
            </div>
          </Card>
          <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <Financials d={d} />
            <div className="space-y-4">
              <Card title="Shareholding">
                <div className="space-y-3 p-5">
                  <Bar label="Promoters & insiders" v={d.heldByInsiders} color="bg-accent" />
                  <Bar label="Institutions (FII + DII)" v={d.heldByInstitutions} color="bg-buy" />
                  <Bar
                    label="Public & others"
                    v={d.heldByInsiders !== undefined && d.heldByInstitutions !== undefined ? Math.max(0, 1 - d.heldByInsiders - d.heldByInstitutions) : undefined}
                    color="bg-ink-3"
                  />
                </div>
              </Card>
              {d.recommendation && d.recommendation !== 'none' && (
                <Card title="Analyst consensus">
                  <div className="flex items-end justify-between p-5">
                    <div>
                      <div className="text-xl font-semibold capitalize">{d.recommendation.replace('_', ' ')}</div>
                      <div className="text-xs text-ink-3">{d.analystCount ?? '—'} analysts</div>
                    </div>
                    {d.targetMeanPrice && (
                      <div className="text-right">
                        <div className="text-xs text-ink-3">Mean target</div>
                        <div className="num text-lg font-semibold">₹{formatINR(d.targetMeanPrice)}</div>
                        {q && <Change pct={((d.targetMeanPrice - q.ltp) / q.ltp) * 100} className="text-xs" />}
                      </div>
                    )}
                  </div>
                  <p className="px-5 pb-4 text-[11px] text-ink-3">For learning only. Not investment advice.</p>
                </Card>
              )}
            </div>
          </div>
          {d.description && (
            <Card title="About">
              <div className="p-5 pt-3">
                <p className="text-sm leading-relaxed text-ink-2">{d.description}</p>
                <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
                  {d.industry && <Kv k="Industry" v={d.industry} />}
                  {d.employees && <Kv k="Employees" v={d.employees.toLocaleString('en-IN')} />}
                  {d.website && (
                    <a href={d.website} target="_blank" rel="noreferrer noopener" className="flex items-center gap-1 self-end text-accent hover:underline">
                      Website <ExternalLink className="size-3.5" />
                    </a>
                  )}
                </div>
              </div>
            </Card>
          )}
          <p className="text-center text-[11px] text-ink-3">Fundamentals are sourced from Yahoo Finance and may lag company filings.</p>
        </>
      )}
    </div>
  );
}

function Kv({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs text-ink-3">{k}</div>
      <div className="num mt-0.5 text-[14.5px] font-medium">{v}</div>
    </div>
  );
}

function Range({ label, low, high, value }: { label: string; low: number; high: number; value: number }) {
  const p = high > low ? Math.min(100, Math.max(0, ((value - low) / (high - low)) * 100)) : 50;
  return (
    <div>
      <div className="mb-2 text-xs text-ink-3">{label}</div>
      <div className="relative h-1.5 rounded-full bg-gradient-to-r from-down via-warn to-up opacity-80">
        <div className="absolute -top-1 size-3.5 -translate-x-1/2 rounded-full border-2 border-panel bg-ink shadow" style={{ left: `${p}%` }} />
      </div>
      <div className="num mt-2 flex justify-between text-xs text-ink-2">
        <span>{formatINR(low)}</span>
        <span>{formatINR(high)}</span>
      </div>
    </div>
  );
}

function Bar({ label, v, color }: { label: string; v?: number; color: string }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-[13px]">
        <span className="text-ink-2">{label}</span>
        <span className="num font-medium">{pct(v)}</span>
      </div>
      <div className="h-2 rounded-full bg-panel-2">
        <div className={cx('h-2 rounded-full', color)} style={{ width: `${Math.min(100, (v ?? 0) * 100)}%` }} />
      </div>
    </div>
  );
}

function Financials({ d }: { d: Fundamentals }) {
  const [period, setPeriod] = useState<'quarterly' | 'yearly'>('quarterly');
  const rows = d[period].filter((r) => r.revenue !== null || r.earnings !== null);
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.revenue ?? 0)));
  return (
    <Card title="Financials" action={<Segmented size="sm" options={[{ id: 'quarterly', label: 'Quarterly' }, { id: 'yearly', label: 'Yearly' }]} value={period} onChange={setPeriod} />}>
      {rows.length === 0 ? (
        <div className="p-8 text-center text-sm text-ink-3">No reported financials available.</div>
      ) : (
        <div className="p-5">
          <div className="flex h-48 items-end gap-3">
            {rows.map((r) => (
              <div key={r.period} className="flex flex-1 flex-col items-center gap-1.5">
                <div className="flex h-40 w-full items-end justify-center gap-1">
                  <div className="w-1/2 max-w-7 rounded-t-md bg-accent/80" style={{ height: `${(Math.abs(r.revenue ?? 0) / max) * 100}%` }} title={`Revenue ₹${formatCompactINR(r.revenue ?? 0)}`} />
                  <div
                    className={cx('w-1/2 max-w-7 rounded-t-md', (r.earnings ?? 0) >= 0 ? 'bg-up/80' : 'bg-down/80')}
                    style={{ height: `${(Math.abs(r.earnings ?? 0) / max) * 100}%` }}
                    title={`Net profit ₹${formatCompactINR(r.earnings ?? 0)}`}
                  />
                </div>
                <div className="text-[11px] text-ink-3">{r.period}</div>
              </div>
            ))}
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[12.5px] num">
              <tbody>
                <tr>
                  <td className="py-1.5 pr-3 text-ink-3"><span className="mr-1.5 inline-block size-2 rounded-sm bg-accent/80" />Revenue</td>
                  {rows.map((r) => (
                    <td key={r.period} className="py-1.5 text-right">{r.revenue === null ? '—' : formatCompactINR(r.revenue)}</td>
                  ))}
                </tr>
                <tr>
                  <td className="py-1.5 pr-3 text-ink-3"><span className="mr-1.5 inline-block size-2 rounded-sm bg-up/80" />Net profit</td>
                  {rows.map((r) => (
                    <td key={r.period} className="py-1.5 text-right">{r.earnings === null ? '—' : formatCompactINR(r.earnings)}</td>
                  ))}
                </tr>
                <tr>
                  <td className="py-1.5 pr-3 text-ink-3">Net margin</td>
                  {rows.map((r) => (
                    <td key={r.period} className="py-1.5 text-right text-ink-2">{r.revenue && r.earnings !== null ? `${((r.earnings / r.revenue) * 100).toFixed(1)}%` : '—'}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Card>
  );
}
