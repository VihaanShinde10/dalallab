import { formatINR, type Order } from '@dl/shared';
import { useUi } from '../stores/ui';

// Order updates can arrive twice (HTTP response + WebSocket push).
// Dedupe on id+status so the user sees one toast per state change.
const seen = new Set<string>();

export function notifyOrder(o: Order) {
  const k = `${o.id}:${o.status}`;
  if (seen.has(k)) return;
  seen.add(k);
  if (seen.size > 500) seen.delete(seen.values().next().value as string);
  const toast = useUi.getState().toast;
  const what = `${o.side === 'BUY' ? 'Buy' : 'Sell'} ${o.qty} ${o.symbol}`;
  switch (o.status) {
    case 'COMPLETE':
      return toast({ kind: 'success', title: `${what} executed`, body: `Avg. price ₹${formatINR(o.avgPrice)} · ${o.product} · ${o.exchange}` });
    case 'REJECTED':
      return toast({ kind: 'error', title: `${what} rejected`, body: o.statusMessage ?? undefined });
    case 'OPEN':
    case 'TRIGGER_PENDING':
      return toast({ kind: 'info', title: `${what} placed`, body: o.status === 'OPEN' ? `Limit ₹${formatINR(o.price)} — waiting for price` : `Waiting for trigger ₹${formatINR(o.triggerPrice)}` });
    case 'AMO':
      return toast({ kind: 'info', title: `${what} placed as AMO`, body: 'Will be sent to the exchange when the market opens.' });
    case 'CANCELLED':
      return toast({ kind: o.statusMessage?.includes('user') ? 'info' : 'warn', title: `${what} cancelled`, body: o.statusMessage ?? undefined });
  }
}
