import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { LayoutDashboard } from 'lucide-react';
import { formatINR, formatPct, makeKey, positionPnl, type Position } from '@dl/shared';
import { useExitPosition, useFunds, usePositions } from '../lib/queries';
import { notifyOrder } from '../lib/notify';
import { useQuotes } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { Badge, Button, Card, Confirm, cx, Empty, Price, Spinner, Stat, Table, td, tdr, th, thr, toneOf } from '../components/ui';

export default function PositionsPage() {
  const positions = usePositions();
  const funds = useFunds();
  const list = positions.data ?? [];
  const quotes = useQuotes(list.map((p) => makeKey(p.exchange, p.symbol)));
  const exit = useExitPosition();
  const toast = useUi((s) => s.toast);
  const openTicket = useUi((s) => s.openTicket);
  const [confirmAll, setConfirmAll] = useState(false);

  const rows = useMemo(
    () =>
      list.map((p) => {
        const q = quotes[makeKey(p.exchange, p.symbol)];
        const ltp = q?.ltp ?? p.avgPrice;
        return { p, q, ltp, pnl: positionPnl(p, ltp) };
      }),
    [list, quotes],
  );
  const open = rows.filter((r) => r.p.netQty !== 0);
  const total = rows.reduce((a, r) => a + r.pnl, 0);
  const doExit = (p: Position) =>
    exit.mutateAsync({ symbol: p.symbol, exchange: p.exchange, product: p.product }).then(
      ({ order }) => notifyOrder(order),
      (e) => toast({ kind: 'error', title: `Could not exit ${p.symbol}`, body: e.message }),
    );
  const exitable = open.filter((r) => r.p.product === 'MIS' || r.p.netQty > 0);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight">Positions {rows.length > 0 && <span className="text-ink-3">({rows.length})</span>}</h1>
        {exitable.length > 1 && (
          <Button variant="outline" onClick={() => setConfirmAll(true)}>
            Exit all ({exitable.length})
          </Button>
        )}
      </div>
      {positions.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : rows.length === 0 ? (
        <Card>
          <Empty
            icon={<LayoutDashboard className="size-8" />}
            title="No positions today"
            body="Every trade you make in this session shows up here — intraday (MIS) positions are squared off automatically at 3:20 PM."
          />
        </Card>
      ) : (
        <>
          <Card>
            <div className="grid grid-cols-2 gap-6 p-5 md:grid-cols-4">
              <Stat label="Total P&L" value={<span className={toneOf(total)}>{total >= 0 ? '+' : ''}₹{formatINR(total)}</span>} />
              <Stat label="Open positions" value={open.length} />
              <Stat label="Intraday margin used" value={`₹${formatINR(funds.data?.intradayMargin ?? 0)}`} />
              <Stat label="Charges today" value={`₹${formatINR(funds.data?.chargesToday ?? 0)}`} />
            </div>
          </Card>
          <Card>
            <Table>
              <thead>
                <tr>
                  <th className={th}>Product</th>
                  <th className={th}>Instrument</th>
                  <th className={thr}>Qty.</th>
                  <th className={thr}>Avg.</th>
                  <th className={thr}>LTP</th>
                  <th className={thr}>P&amp;L</th>
                  <th className={thr}>Chg.</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ p, q, pnl }) => {
                  const closed = p.netQty === 0;
                  const avg = closed ? (p.buyQty ? p.buyValue / p.buyQty : 0) : p.avgPrice;
                  return (
                    <tr key={`${p.symbol}-${p.exchange}-${p.product}-${p.tradeDate}`} className={cx('group hover:bg-panel-2', closed && 'opacity-60')}>
                      <td className={td}>
                        <Badge tone={p.product === 'MIS' ? 'warn' : 'accent'}>{p.product}</Badge>
                      </td>
                      <td className={td}>
                        <Link to={`/chart/${p.exchange}/${encodeURIComponent(p.symbol)}`} className="font-medium hover:text-accent">{p.symbol}</Link>
                        <span className="ml-1.5 text-[11px] text-ink-3">{p.exchange}</span>
                      </td>
                      <td className={cx(tdr, p.netQty > 0 ? 'text-buy' : p.netQty < 0 ? 'text-sell' : '')}>{p.netQty}</td>
                      <td className={tdr}>{formatINR(avg)}</td>
                      <td className={tdr}>
                        <Price value={q?.ltp} />
                      </td>
                      <td className={cx(tdr, 'font-medium', toneOf(pnl))}>{pnl >= 0 ? '+' : ''}{formatINR(pnl)}</td>
                      <td className={cx(tdr, toneOf(q?.changePct ?? 0))}>{q ? formatPct(q.changePct) : '—'}</td>
                      <td className={td + ' text-right'}>
                        {!closed && (
                          <div className="flex justify-end gap-1 opacity-70 group-hover:opacity-100">
                            <Button size="sm" variant="ghost" onClick={() => openTicket({ symbol: p.symbol, exchange: p.exchange, side: p.netQty > 0 ? 'BUY' : 'SELL', preset: { product: p.product } })}>
                              Add
                            </Button>
                            {(p.product === 'MIS' || p.netQty > 0) && (
                              <Button size="sm" variant="outline" onClick={() => doExit(p)} loading={exit.isPending && exit.variables?.symbol === p.symbol}>
                                Exit
                              </Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </Card>
          <p className="text-xs text-ink-3">P&amp;L = sell value − buy value + net qty × LTP. Negative CNC quantity means shares were sold from your holdings today.</p>
        </>
      )}
      <Confirm
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title="Exit all positions?"
        body={`This places market orders to close ${exitable.length} open positions.`}
        confirmLabel="Exit all"
        danger
        loading={exit.isPending}
        onConfirm={async () => {
          for (const r of exitable) await doExit(r.p);
          setConfirmAll(false);
        }}
      />
    </div>
  );
}
