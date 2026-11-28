import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Bell, ClipboardList, Pencil, X } from 'lucide-react';
import { formatINR, makeKey, OPEN_STATUSES, type Order, type OrderStatus } from '@dl/shared';
import { useCancelOrder, useDeleteGtt, useGtts, useOrders, useTrades } from '../lib/queries';
import { useQuotes } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { Badge, Button, Card, Confirm, Empty, Price, Spinner, Table, Tabs, td, tdr, th, thr } from '../components/ui';

type Tab = 'open' | 'executed' | 'gtt' | 'trades';
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTime = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function StatusBadge({ s }: { s: OrderStatus }) {
  const tone = s === 'COMPLETE' ? 'up' : s === 'REJECTED' ? 'down' : s === 'CANCELLED' ? 'neutral' : 'accent';
  return <Badge tone={tone}>{s.replace('_', ' ')}</Badge>;
}

export default function OrdersPage() {
  const [tab, setTab] = useState<Tab>('open');
  const orders = useOrders();
  const gtts = useGtts();
  const open = useMemo(() => (orders.data ?? []).filter((o) => OPEN_STATUSES.includes(o.status)), [orders.data]);
  const done = useMemo(() => (orders.data ?? []).filter((o) => !OPEN_STATUSES.includes(o.status)), [orders.data]);
  const activeGtts = (gtts.data ?? []).filter((g) => g.status === 'ACTIVE').length;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight">Orders</h1>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'open', label: `Open (${open.length})` },
          { id: 'executed', label: `Executed (${done.length})` },
          { id: 'gtt', label: `GTT (${activeGtts})` },
          { id: 'trades', label: 'Tradebook' },
        ]}
      />
      {orders.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : tab === 'open' ? (
        <OpenOrders orders={open} />
      ) : tab === 'executed' ? (
        <ExecutedOrders orders={done} />
      ) : tab === 'gtt' ? (
        <GttList />
      ) : (
        <Tradebook />
      )}
    </div>
  );
}

function OpenOrders({ orders }: { orders: Order[] }) {
  const quotes = useQuotes(orders.map((o) => makeKey(o.exchange, o.symbol)));
  const cancel = useCancelOrder();
  const { openTicket, toast } = useUi();
  const [confirm, setConfirm] = useState<Order | null>(null);
  if (!orders.length)
    return (
      <Card>
        <Empty icon={<ClipboardList className="size-8" />} title="No open orders" body="Limit, stop-loss and after-market orders that are waiting to execute appear here." />
      </Card>
    );
  return (
    <Card>
      <Table>
        <thead>
          <tr>
            <th className={th}>Time</th>
            <th className={th}>Type</th>
            <th className={th}>Instrument</th>
            <th className={th}>Product</th>
            <th className={thr}>Qty.</th>
            <th className={thr}>Price</th>
            <th className={thr}>Trigger</th>
            <th className={thr}>LTP</th>
            <th className={th}>Status</th>
            <th className={th} />
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => {
            const q = quotes[makeKey(o.exchange, o.symbol)];
            return (
              <tr key={o.id} className="hover:bg-panel-2">
                <td className={td + ' text-ink-3 num'}>{time(o.placedAt)}</td>
                <td className={td}>
                  <Badge tone={o.side === 'BUY' ? 'buy' : 'sell'}>{o.side}</Badge>
                </td>
                <td className={td}>
                  <Link to={`/chart/${o.exchange}/${o.symbol}`} className="font-medium hover:text-accent">{o.symbol}</Link>
                  <span className="ml-1.5 text-[11px] text-ink-3">{o.exchange}</span>
                  {o.variety === 'amo' && <Badge tone="warn" className="ml-1.5">AMO</Badge>}
                </td>
                <td className={td}>
                  <span className="text-ink-2">{o.product}</span> <span className="text-ink-3">· {o.orderType}</span>
                </td>
                <td className={tdr}>{o.filledQty} / {o.qty}</td>
                <td className={tdr}>{o.price ? formatINR(o.price) : 'MKT'}</td>
                <td className={tdr}>{o.triggerPrice ? formatINR(o.triggerPrice) : '—'}</td>
                <td className={tdr}>
                  <Price value={q?.ltp} />
                </td>
                <td className={td}>
                  <StatusBadge s={o.status} />
                </td>
                <td className={td + ' text-right'}>
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" title="Modify" aria-label="Modify order" onClick={() => openTicket({ symbol: o.symbol, exchange: o.exchange, side: o.side, modify: o })}>
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button size="sm" variant="ghost" title="Cancel" aria-label="Cancel order" className="text-down" onClick={() => setConfirm(o)}>
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <Confirm
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title="Cancel order?"
        body={confirm && <>Cancel your {confirm.side.toLowerCase()} order for {confirm.qty} {confirm.symbol}? Any blocked margin is released.</>}
        confirmLabel="Cancel order"
        cancelLabel="Keep order"
        danger
        loading={cancel.isPending}
        onConfirm={() =>
          confirm &&
          cancel.mutate(confirm.id, {
            onSuccess: () => setConfirm(null),
            onError: (e) => {
              toast({ kind: 'error', title: 'Could not cancel', body: e.message });
              setConfirm(null);
            },
          })
        }
      />
    </Card>
  );
}

function ExecutedOrders({ orders }: { orders: Order[] }) {
  if (!orders.length)
    return (
      <Card>
        <Empty icon={<ClipboardList className="size-8" />} title="No executed orders today" body="Completed, rejected and cancelled orders for the session are listed here." />
      </Card>
    );
  return (
    <Card>
      <Table>
        <thead>
          <tr>
            <th className={th}>Time</th>
            <th className={th}>Type</th>
            <th className={th}>Instrument</th>
            <th className={th}>Product</th>
            <th className={thr}>Qty.</th>
            <th className={thr}>Avg. price</th>
            <th className={th}>Status</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id} className="hover:bg-panel-2">
              <td className={td + ' text-ink-3 num'}>{time(o.updatedAt)}</td>
              <td className={td}>
                <Badge tone={o.side === 'BUY' ? 'buy' : 'sell'}>{o.side}</Badge>
              </td>
              <td className={td}>
                <span className="font-medium">{o.symbol}</span> <span className="text-[11px] text-ink-3">{o.exchange}</span>
                {o.tag && <Badge className="ml-1.5">{o.tag === 'AUTO_SQOFF' ? 'Auto sq-off' : o.tag}</Badge>}
              </td>
              <td className={td + ' text-ink-2'}>
                {o.product} · {o.orderType}
              </td>
              <td className={tdr}>{o.filledQty} / {o.qty}</td>
              <td className={tdr}>{o.avgPrice ? formatINR(o.avgPrice) : '—'}</td>
              <td className={td + ' max-w-[320px] whitespace-normal'}>
                <StatusBadge s={o.status} />
                {o.statusMessage && o.status !== 'COMPLETE' && <div className="mt-1 text-[11.5px] leading-snug text-ink-3">{o.statusMessage}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function GttList() {
  const gtts = useGtts();
  const del = useDeleteGtt();
  const toast = useUi((s) => s.toast);
  const list = gtts.data ?? [];
  if (!list.length)
    return (
      <Card>
        <Empty
          icon={<Bell className="size-8" />}
          title="No GTT orders"
          body="Create a Good Till Triggered order from any watchlist row (bell icon) or from your holdings to set targets and stop-losses that last up to a year."
        />
      </Card>
    );
  return (
    <Card>
      <Table>
        <thead>
          <tr>
            <th className={th}>Created</th>
            <th className={th}>Instrument</th>
            <th className={th}>Type</th>
            <th className={th}>Legs</th>
            <th className={th}>Status</th>
            <th className={th} />
          </tr>
        </thead>
        <tbody>
          {list.map((g) => (
            <tr key={g.id} className="hover:bg-panel-2">
              <td className={td + ' text-ink-3 num'}>{dateTime(g.createdAt)}</td>
              <td className={td + ' font-medium'}>
                {g.symbol} <span className="text-[11px] font-normal text-ink-3">{g.exchange}</span>
              </td>
              <td className={td}>{g.type === 'oco' ? 'OCO' : 'Single'}</td>
              <td className={td + ' num text-[12.5px]'}>
                {g.legs.map((l, i) => (
                  <div key={i} className={g.triggeredLeg === i ? 'font-semibold text-accent' : 'text-ink-2'}>
                    {l.side} {l.qty} · trigger {formatINR(l.triggerPrice)} → limit {formatINR(l.price)}
                  </div>
                ))}
              </td>
              <td className={td}>
                <Badge tone={g.status === 'ACTIVE' ? 'accent' : g.status === 'TRIGGERED' ? 'up' : 'neutral'}>{g.status}</Badge>
              </td>
              <td className={td + ' text-right'}>
                {g.status === 'ACTIVE' && (
                  <Button size="sm" variant="ghost" className="text-down" onClick={() => del.mutate(g.id, { onError: (e) => toast({ kind: 'error', title: 'Could not delete', body: e.message }) })}>
                    Delete
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function Tradebook() {
  const trades = useTrades();
  const list = trades.data ?? [];
  if (!list.length)
    return (
      <Card>
        <Empty icon={<ClipboardList className="size-8" />} title="No trades yet" body="Every execution, with the exact charges debited, is recorded here." />
      </Card>
    );
  return (
    <Card>
      <Table>
        <thead>
          <tr>
            <th className={th}>Time</th>
            <th className={th}>Trade ID</th>
            <th className={th}>Instrument</th>
            <th className={th}>Type</th>
            <th className={th}>Product</th>
            <th className={thr}>Qty.</th>
            <th className={thr}>Price</th>
            <th className={thr}>Value</th>
            <th className={thr}>Charges</th>
          </tr>
        </thead>
        <tbody>
          {list.map((t) => (
            <tr key={t.id} className="hover:bg-panel-2">
              <td className={td + ' num text-ink-3'}>{dateTime(t.executedAt)}</td>
              <td className={td + ' num text-ink-3'}>#{t.id}</td>
              <td className={td + ' font-medium'}>
                {t.symbol} <span className="text-[11px] font-normal text-ink-3">{t.exchange}</span>
              </td>
              <td className={td}>
                <Badge tone={t.side === 'BUY' ? 'buy' : 'sell'}>{t.side}</Badge>
              </td>
              <td className={td + ' text-ink-2'}>{t.product}</td>
              <td className={tdr}>{t.qty}</td>
              <td className={tdr}>{formatINR(t.price)}</td>
              <td className={tdr}>{formatINR(t.qty * t.price)}</td>
              <td className={tdr + ' text-ink-2'}>{formatINR(t.charges)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
