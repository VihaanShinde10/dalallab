import { Link, useNavigate } from 'react-router';
import { Briefcase, PieChart, TrendingDown, TrendingUp, Activity } from 'lucide-react';
import { formatCompactINR, formatINR, INDICES, makeKey, type Quote } from '@dl/shared';
import { useFunds, useHoldings, useMarketNews, useMe, useMovers } from '../lib/queries';
import { NewsList } from '../components/NewsList';
import { useQuotes } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { Card, Change, cx, Empty, Price, Spinner, Stat, toneOf } from '../components/ui';

export default function Dashboard() {
  const me = useMe();
  const funds = useFunds();
  const holdings = useHoldings();
  const movers = useMovers();
  const news = useMarketNews();
  const hKeys = (holdings.data ?? []).map((h) => makeKey('NSE', h.symbol));
  const hq = useQuotes(hKeys);
  const idx = useQuotes(INDICES.map((i) => makeKey('INDEX', i.name)));

  let invested = 0;
  let current = 0;
  let dayPnl = 0;
  for (const h of holdings.data ?? []) {
    const q = hq[makeKey('NSE', h.symbol)];
    invested += h.qty * h.avgPrice;
    current += h.qty * (q?.ltp ?? h.avgPrice);
    dayPnl += q ? h.qty * q.change : 0;
  }
  const pnl = current - invested;
  const hour = Number(new Date().toLocaleString('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }));
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const f = funds.data;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {greet}, {me.data?.name.split(' ')[0]}
        </h1>
        <p className="mt-1 text-sm text-ink-2">Here’s your paper portfolio and the market at a glance.</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Equity" action={<Link to="/funds" className="text-xs font-medium text-accent hover:underline">View funds</Link>}>
          <div className="grid grid-cols-2 gap-6 p-5">
            <Stat label="Margin available" value={f ? `₹${formatINR(f.available)}` : '—'} className="col-span-2 [&_.num]:text-3xl" />
            <Stat label="Margin used" value={f ? `₹${formatINR(f.usedMargin)}` : '—'} />
            <Stat label="Opening balance" value={f ? `₹${formatINR(f.openingBalance)}` : '—'} />
          </div>
        </Card>
        <Card title="Holdings" action={<Link to="/holdings" className="text-xs font-medium text-accent hover:underline">View all</Link>}>
          {holdings.data && holdings.data.length === 0 ? (
            <Empty icon={<Briefcase className="size-7" />} title="No holdings yet" body="Buy a stock with the Delivery (CNC) product and it shows up here." />
          ) : (
            <div className="grid grid-cols-2 gap-6 p-5">
              <Stat
                label="Total P&L"
                value={<span className={toneOf(pnl)}>{pnl >= 0 ? '+' : ''}₹{formatINR(pnl)}</span>}
                sub={invested > 0 && <Change pct={(pnl / invested) * 100} />}
                className="col-span-2 [&_.num]:text-3xl"
              />
              <Stat label="Current value" value={`₹${formatCompactINR(current)}`} />
              <Stat label="Day's P&L" value={<span className={toneOf(dayPnl)}>{dayPnl >= 0 ? '+' : ''}₹{formatINR(dayPnl)}</span>} />
            </div>
          )}
        </Card>
      </div>

      <Card title="Market overview">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-b-2xl p-5 pt-3 sm:grid-cols-3 lg:grid-cols-6">
          {INDICES.map((i) => {
            const q = idx[makeKey('INDEX', i.name)];
            return (
              <Link key={i.name} to={`/chart/INDEX/${encodeURIComponent(i.name)}`} className="rounded-xl p-3 transition-colors hover:bg-panel-2">
                <div className="truncate text-xs font-medium text-ink-3">{i.name}</div>
                <div className="mt-1 text-[15px] font-semibold">
                  <Price value={q?.ltp} />
                </div>
                {q ? <Change pct={q.changePct} className="text-xs" /> : <span className="text-xs text-ink-3">—</span>}
              </Link>
            );
          })}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <MoverList title="Top gainers" icon={<TrendingUp className="size-4 text-up" />} rows={movers.data?.gainers} loading={movers.isLoading} />
        <MoverList title="Top losers" icon={<TrendingDown className="size-4 text-down" />} rows={movers.data?.losers} loading={movers.isLoading} />
        <MoverList title="Most active (value)" icon={<Activity className="size-4 text-accent" />} rows={movers.data?.active} loading={movers.isLoading} />
      </div>

      <Card title="Market news" action={<Link to="/news" className="text-xs font-medium text-accent hover:underline">All news</Link>}>
        <div className="px-5 pb-1">
          <NewsList items={news.data?.slice(0, 6)} loading={news.isLoading} error={news.error} dense />
        </div>
      </Card>

      {movers.data && movers.data.breadth.total > 0 && (
        <Card title={<span className="flex items-center gap-2"><PieChart className="size-3.5" /> Market breadth · NIFTY 50</span>}>
          <div className="p-5 pt-3">
            <div className="flex h-2.5 overflow-hidden rounded-full bg-panel-2">
              <div className="bg-up" style={{ width: `${(movers.data.breadth.advances / movers.data.breadth.total) * 100}%` }} />
              <div className="bg-down" style={{ width: `${(movers.data.breadth.declines / movers.data.breadth.total) * 100}%` }} />
            </div>
            <div className="mt-2 flex justify-between text-xs">
              <span className="text-up">{movers.data.breadth.advances} advancing</span>
              <span className="text-down">{movers.data.breadth.declines} declining</span>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

function MoverList({ title, icon, rows, loading }: { title: string; icon: React.ReactNode; rows?: Quote[]; loading: boolean }) {
  const nav = useNavigate();
  const openTicket = useUi((s) => s.openTicket);
  return (
    <Card title={<span className="flex items-center gap-2">{icon}{title}</span>}>
      <div className="p-2 pt-2">
        {loading && (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        )}
        {rows?.map((q) => (
          <div key={q.key} className="group flex items-center gap-3 rounded-xl px-3 py-2 hover:bg-panel-2">
            <button className="min-w-0 flex-1 text-left" onClick={() => nav(`/stock/NSE/${encodeURIComponent(q.symbol)}`)}>
              <div className="text-[13.5px] font-medium">{q.symbol}</div>
              <div className="truncate text-[11px] text-ink-3">{q.name}</div>
            </button>
            <div className="hidden gap-1 group-hover:flex">
              <button onClick={() => openTicket({ symbol: q.symbol, exchange: 'NSE', side: 'BUY' })} className="rounded-md bg-buy px-2 py-1 text-[11px] font-semibold text-white">B</button>
              <button onClick={() => openTicket({ symbol: q.symbol, exchange: 'NSE', side: 'SELL' })} className="rounded-md bg-sell px-2 py-1 text-[11px] font-semibold text-white">S</button>
            </div>
            <div className="text-right">
              <div className="num text-[13.5px]">{formatINR(q.ltp)}</div>
              <Change pct={q.changePct} className={cx('text-[11.5px]')} />
            </div>
          </div>
        ))}
        {rows && rows.length === 0 && <div className="py-8 text-center text-sm text-ink-3">No data</div>}
      </div>
    </Card>
  );
}
