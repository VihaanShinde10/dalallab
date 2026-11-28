import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ArrowDownUp, Bell, Briefcase } from 'lucide-react';
import { formatINR, formatPct, makeKey } from '@dl/shared';
import { useHoldings } from '../lib/queries';
import { useQuotes } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { Badge, Button, Card, Change, cx, Empty, Price, Spinner, Stat, Table, td, tdr, th, thr, toneOf } from '../components/ui';

type SortKey = 'symbol' | 'value' | 'pnl' | 'pnlPct' | 'day';

export default function HoldingsPage() {
  const holdings = useHoldings();
  const quotes = useQuotes((holdings.data ?? []).map((h) => makeKey('NSE', h.symbol)));
  const { openTicket, openGtt } = useUi();
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'value', dir: -1 });

  const rows = useMemo(() => {
    const r = (holdings.data ?? []).map((h) => {
      const q = quotes[makeKey('NSE', h.symbol)];
      const ltp = q?.ltp ?? h.avgPrice;
      const invested = h.qty * h.avgPrice;
      const value = h.qty * ltp;
      return { h, q, ltp, invested, value, pnl: value - invested, pnlPct: invested ? ((value - invested) / invested) * 100 : 0, day: q ? h.qty * q.change : 0, dayPct: q?.changePct ?? 0 };
    });
    return r.sort((a, b) => (sort.k === 'symbol' ? a.h.symbol.localeCompare(b.h.symbol) : (a[sort.k] as number) - (b[sort.k] as number)) * sort.dir);
  }, [holdings.data, quotes, sort]);

  const tot = rows.reduce((a, r) => ({ invested: a.invested + r.invested, value: a.value + r.value, day: a.day + r.day }), { invested: 0, value: 0, day: 0 });
  const pnl = tot.value - tot.invested;
  const Sort = ({ k, children, right }: { k: SortKey; children: React.ReactNode; right?: boolean }) => (
    <th className={right ? thr : th}>
      <button className={cx('inline-flex items-center gap-1 hover:text-ink', sort.k === k && 'text-ink')} onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : -1 }))}>
        {children}
        <ArrowDownUp className="size-3 opacity-60" />
      </button>
    </th>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight">Holdings {rows.length > 0 && <span className="text-ink-3">({rows.length})</span>}</h1>
      {holdings.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : rows.length === 0 ? (
        <Card>
          <Empty
            icon={<Briefcase className="size-8" />}
            title="You don't have any holdings yet"
            body="Stocks you buy with the Delivery (CNC) product are held here until you sell them."
            action={<Link to="/" className="text-sm font-medium text-accent hover:underline">Explore the market</Link>}
          />
        </Card>
      ) : (
        <>
          <Card>
            <div className="grid grid-cols-2 gap-6 p-5 md:grid-cols-4">
              <Stat label="Total investment" value={`₹${formatINR(tot.invested)}`} />
              <Stat label="Current value" value={`₹${formatINR(tot.value)}`} />
              <Stat label="Day's P&L" value={<span className={toneOf(tot.day)}>{tot.day >= 0 ? '+' : ''}{formatINR(tot.day)}</span>} />
              <Stat
                label="Total P&L"
                value={<span className={toneOf(pnl)}>{pnl >= 0 ? '+' : ''}{formatINR(pnl)}</span>}
                sub={tot.invested > 0 && <Change pct={(pnl / tot.invested) * 100} />}
              />
            </div>
          </Card>
          <Card>
            <Table>
              <thead>
                <tr>
                  <Sort k="symbol">Instrument</Sort>
                  <th className={thr}>Qty.</th>
                  <th className={thr}>Avg. cost</th>
                  <th className={thr}>LTP</th>
                  <Sort k="value" right>Cur. val</Sort>
                  <Sort k="pnl" right>P&amp;L</Sort>
                  <Sort k="pnlPct" right>Net chg.</Sort>
                  <Sort k="day" right>Day chg.</Sort>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ h, q, value, pnl, pnlPct, dayPct }) => (
                  <tr key={h.symbol} className="group hover:bg-panel-2">
                    <td className={td}>
                      <Link to={`/stock/NSE/${encodeURIComponent(h.symbol)}`} className="font-medium hover:text-accent">{h.symbol}</Link>
                      {h.t1Qty > 0 && <Badge tone="warn" className="ml-2" >T1: {h.t1Qty}</Badge>}
                    </td>
                    <td className={tdr}>{h.qty}</td>
                    <td className={tdr}>{formatINR(h.avgPrice)}</td>
                    <td className={tdr}>
                      <Price value={q?.ltp} />
                    </td>
                    <td className={tdr}>{formatINR(value)}</td>
                    <td className={cx(tdr, toneOf(pnl))}>{pnl >= 0 ? '+' : ''}{formatINR(pnl)}</td>
                    <td className={cx(tdr, toneOf(pnlPct))}>{formatPct(pnlPct)}</td>
                    <td className={cx(tdr, toneOf(dayPct))}>{formatPct(dayPct)}</td>
                    <td className={td + ' text-right'}>
                      <div className="flex justify-end gap-1 opacity-60 group-hover:opacity-100">
                        <Button size="sm" variant="buy" onClick={() => openTicket({ symbol: h.symbol, exchange: 'NSE', side: 'BUY', preset: { product: 'CNC' } })}>Add</Button>
                        <Button size="sm" variant="sell" onClick={() => openTicket({ symbol: h.symbol, exchange: 'NSE', side: 'SELL', preset: { product: 'CNC', qty: h.qty } })}>Exit</Button>
                        <Button size="sm" variant="ghost" title="Set target / stop-loss (GTT)" onClick={() => openGtt({ symbol: h.symbol, exchange: 'NSE', side: 'SELL', qty: h.qty })}>
                          <Bell className="size-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
          <p className="text-xs text-ink-3">T1 shares were bought this session and settle on the next trading day. Holdings are valued at the NSE last traded price.</p>
        </>
      )}
    </div>
  );
}
