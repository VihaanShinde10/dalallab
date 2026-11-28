import { useEffect, useMemo, useRef, useState } from 'react';
import { Info, X, GripHorizontal } from 'lucide-react';
import {
  calculateCharges,
  formatINR,
  makeKey,
  placeOrderSchema,
  requiredMargin,
  roundToTick,
  type Exchange,
  type OrderType,
  type Product,
  type Side,
  type Validity,
} from '@dl/shared';
import { newIdempotencyKey } from '../lib/api';
import { notifyOrder } from '../lib/notify';
import { useFunds, useMarketStatus, useModifyOrder, usePlaceOrder, usePositions } from '../lib/queries';
import { useQuote } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { Button, Change, cx, Kbd } from './ui';

const ORDER_TYPES: { id: OrderType; label: string; hint: string }[] = [
  { id: 'MARKET', label: 'Market', hint: 'Buy/sell immediately at the best available price' },
  { id: 'LIMIT', label: 'Limit', hint: 'Execute only at your price or better' },
  { id: 'SL', label: 'SL', hint: 'Stop-loss limit: becomes a limit order once the trigger is hit' },
  { id: 'SL-M', label: 'SL-M', hint: 'Stop-loss market: becomes a market order once the trigger is hit' },
];

export function OrderWindow() {
  const ticket = useUi((s) => s.ticket);
  if (!ticket) return null;
  return <Ticket key={`${ticket.symbol}-${ticket.exchange}-${ticket.side}-${ticket.modify?.id ?? 'new'}`} />;
}

function Ticket() {
  const { ticket, closeTicket, toast } = useUi();
  const t = ticket!;
  const mod = t.modify;
  const [side, setSide] = useState<Side>(mod?.side ?? t.side);
  const [exchange, setExchange] = useState<Exchange>(mod?.exchange ?? t.exchange);
  const [product, setProduct] = useState<Product>(mod?.product ?? t.preset?.product ?? ((localStorage.getItem('dl-product') as Product) || 'CNC'));
  const [orderType, setOrderType] = useState<OrderType>(mod?.orderType ?? t.preset?.orderType ?? 'MARKET');
  const [validity, setValidity] = useState<Validity>(mod?.validity ?? 'DAY');
  const [qty, setQty] = useState<string>(String(mod?.qty ?? t.preset?.qty ?? 1));
  const [price, setPrice] = useState<string>(mod?.price ? String(mod.price) : t.preset?.price ? String(t.preset.price) : '');
  const [trigger, setTrigger] = useState<string>(mod?.triggerPrice ? String(mod.triggerPrice) : t.preset?.triggerPrice ? String(t.preset.triggerPrice) : '');
  const [moreOpen, setMoreOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  // One key for the lifetime of this ticket: a double-click or a retry after a
  // flaky network can never create two orders.
  const idemKey = useMemo(() => newIdempotencyKey(), []);

  const key = makeKey(exchange, t.symbol);
  const quote = useQuote(key);
  const otherQuote = useQuote(makeKey(exchange === 'NSE' ? 'BSE' : 'NSE', t.symbol));
  const nse = exchange === 'NSE' ? quote : otherQuote;
  const bse = exchange === 'BSE' ? quote : otherQuote;
  const funds = useFunds();
  const positions = usePositions();
  const market = useMarketStatus();
  const place = usePlaceOrder();
  const modify = useModifyOrder();
  const ltp = quote?.ltp ?? 0;

  // Prefill price from LTP the first time we see it.
  const prefilled = useRef(!!price);
  useEffect(() => {
    if (!prefilled.current && ltp > 0) {
      prefilled.current = true;
      setPrice(String(roundToTick(ltp)));
      if (!trigger) setTrigger(String(roundToTick(side === 'BUY' ? ltp * 1.01 : ltp * 0.99)));
    }
  }, [ltp]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsPrice = orderType === 'LIMIT' || orderType === 'SL';
  const needsTrigger = orderType === 'SL' || orderType === 'SL-M';
  const body = {
    symbol: t.symbol,
    exchange,
    side,
    product,
    orderType,
    validity: needsTrigger ? 'DAY' : validity,
    qty: Number(qty),
    price: needsPrice ? Number(price) : 0,
    triggerPrice: needsTrigger ? Number(trigger) : 0,
  };
  const parsed = placeOrderSchema.safeParse(body);
  const fieldError = (f: string) => (!parsed.success ? parsed.error.issues.find((i) => i.path[0] === f)?.message : undefined);

  const misNet = positions.data?.find((p) => p.symbol === t.symbol && p.exchange === exchange && p.product === 'MIS')?.netQty ?? 0;
  const est = useMemo(() => {
    if (!parsed.success || !ltp) return null;
    const m = requiredMargin({ ...parsed.data, ltp, existingMisNet: misNet });
    const refPrice = orderType === 'MARKET' ? ltp : orderType === 'SL-M' ? Number(trigger) : Number(price);
    const ch = calculateCharges({ side, product, exchange, qty: Number(qty), price: refPrice });
    return { margin: m, charges: ch };
  }, [parsed.success, ltp, qty, price, trigger, orderType, product, side, exchange, misNet]); // eslint-disable-line react-hooks/exhaustive-deps

  const available = funds.data?.available ?? 0;
  const insufficient = !!est && !mod && est.margin > available;
  const busy = place.isPending || modify.isPending;
  const closed = market.data && market.data.phase !== 'OPEN';

  const submit = async () => {
    setTouched(true);
    if (!parsed.success || busy) return;
    try {
      if (mod) {
        const { order } = await modify.mutateAsync({
          id: mod.id,
          changes: { qty: body.qty, orderType, price: body.price, triggerPrice: body.triggerPrice },
        });
        toast({ kind: 'success', title: `Order #${order.id} modified` });
        if (order.status === 'COMPLETE') notifyOrder(order);
      } else {
        localStorage.setItem('dl-product', product);
        const { order } = await place.mutateAsync({ body, key: idemKey });
        notifyOrder(order);
      }
      closeTicket();
    } catch (e) {
      toast({ kind: 'error', title: mod ? 'Modification failed' : 'Order failed', body: (e as Error).message });
    }
  };

  // Drag to move, like a desktop trading terminal.
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const onDragStart = (e: React.PointerEvent) => {
    const r = panel.current!.getBoundingClientRect();
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const x = Math.max(8, Math.min(window.innerWidth - 360, e.clientX - drag.current.dx));
    const y = Math.max(8, Math.min(window.innerHeight - 120, e.clientY - drag.current.dy));
    setPos({ x, y });
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeTicket();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [closeTicket]);

  const isBuy = side === 'BUY';
  const accent = isBuy ? 'buy' : 'sell';

  return (
    <div className="fixed inset-0 z-40 sm:pointer-events-none" onMouseDown={(e) => e.target === e.currentTarget && closeTicket()}>
      <div
        ref={panel}
        role="dialog"
        aria-label={`${side} ${t.symbol}`}
        className="pop-in pointer-events-auto absolute bottom-0 left-0 right-0 w-full overflow-hidden rounded-t-2xl bg-panel shadow-pop ring-1 ring-line sm:bottom-auto sm:left-auto sm:right-auto sm:w-[440px] sm:rounded-2xl"
        style={pos ? { left: pos.x, top: pos.y } : window.innerWidth >= 640 ? { left: Math.max(16, window.innerWidth / 2 - 120), top: 96 } : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') submit();
        }}
      >
        {/* Header */}
        <div
          className={cx('cursor-grab touch-none select-none px-5 pb-3 pt-4 text-white active:cursor-grabbing', isBuy ? 'bg-buy' : 'bg-sell')}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={() => (drag.current = null)}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[15px] font-semibold">
                {mod ? 'Modify' : isBuy ? 'Buy' : 'Sell'} {t.symbol}
                <span className="text-xs font-normal opacity-80">× {qty || 0} qty</span>
              </div>
              <div className="mt-2 flex gap-4 text-xs">
                {(['NSE', 'BSE'] as Exchange[]).map((ex) => {
                  const q = ex === 'NSE' ? nse : bse;
                  return (
                    <label key={ex} className={cx('flex cursor-pointer items-center gap-1.5', mod && 'pointer-events-none opacity-70')}>
                      <input
                        type="radio"
                        name="exchange"
                        className="accent-white"
                        checked={exchange === ex}
                        onChange={() => setExchange(ex)}
                        disabled={!!mod}
                      />
                      <span className="font-medium">{ex}</span>
                      <span className="num opacity-90">₹{q ? formatINR(q.ltp) : '—'}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <GripHorizontal className="hidden size-4 opacity-60 sm:block" />
              {!mod && (
                <button
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => setSide(isBuy ? 'SELL' : 'BUY')}
                  className="ml-1 rounded-full bg-white/20 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide hover:bg-white/30"
                  title="Switch buy / sell"
                >
                  {isBuy ? 'Sell instead' : 'Buy instead'}
                </button>
              )}
              <button onPointerDown={(e) => e.stopPropagation()} onClick={closeTicket} className="rounded-md p-1 hover:bg-white/20" aria-label="Close">
                <X className="size-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-4 px-5 py-4">
          {/* Product */}
          <div className="flex gap-2">
            {(
              [
                ['CNC', 'Delivery', 'Longterm · CNC'],
                ['MIS', 'Intraday', '5× leverage · MIS'],
              ] as [Product, string, string][]
            ).map(([p, label, sub]) => (
              <button
                key={p}
                type="button"
                disabled={!!mod}
                onClick={() => setProduct(p)}
                className={cx(
                  'flex-1 rounded-xl px-3 py-2 text-left ring-1 transition-colors disabled:cursor-not-allowed',
                  product === p ? (isBuy ? 'bg-buy-soft ring-buy' : 'bg-sell-soft ring-sell') : 'ring-line hover:bg-panel-2',
                )}
              >
                <div className={cx('text-sm font-semibold', product === p && (isBuy ? 'text-buy' : 'text-sell'))}>{label}</div>
                <div className="text-[11px] text-ink-3">{sub}</div>
              </button>
            ))}
          </div>

          {/* Inputs */}
          <div className="grid grid-cols-3 gap-3">
            <Field label="Qty" error={touched ? fieldError('qty') : undefined}>
              <input
                autoFocus
                inputMode="numeric"
                value={qty}
                onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))}
                className={inputCls(accent)}
                aria-label="Quantity"
              />
            </Field>
            <Field label="Price" error={touched && needsPrice ? fieldError('price') : undefined}>
              <input
                inputMode="decimal"
                value={needsPrice ? price : orderType === 'MARKET' || orderType === 'SL-M' ? 'Market' : price}
                disabled={!needsPrice}
                onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))}
                onBlur={() => price && setPrice(String(roundToTick(Number(price))))}
                className={inputCls(accent)}
                aria-label="Price"
              />
            </Field>
            <Field label="Trigger" error={touched && needsTrigger ? fieldError('triggerPrice') : undefined}>
              <input
                inputMode="decimal"
                value={needsTrigger ? trigger : ''}
                placeholder={needsTrigger ? '' : '—'}
                disabled={!needsTrigger}
                onChange={(e) => setTrigger(e.target.value.replace(/[^\d.]/g, ''))}
                onBlur={() => trigger && setTrigger(String(roundToTick(Number(trigger))))}
                className={inputCls(accent)}
                aria-label="Trigger price"
              />
            </Field>
          </div>

          {/* Order type */}
          <div className="flex flex-wrap items-center gap-1.5">
            {ORDER_TYPES.map((o) => (
              <button
                key={o.id}
                type="button"
                title={o.hint}
                onClick={() => setOrderType(o.id)}
                className={cx(
                  'rounded-lg px-3 py-1.5 text-[13px] font-medium ring-1 transition-colors',
                  orderType === o.id ? (isBuy ? 'bg-buy text-white ring-buy' : 'bg-sell text-white ring-sell') : 'text-ink-2 ring-line hover:bg-panel-2',
                )}
              >
                {o.label}
              </button>
            ))}
            {!mod && !needsTrigger && (
              <button type="button" onClick={() => setMoreOpen((v) => !v)} className="ml-auto text-xs font-medium text-ink-3 hover:text-ink">
                {moreOpen ? 'Less' : 'More'} options
              </button>
            )}
          </div>
          <p className="-mt-2 text-xs text-ink-3">{ORDER_TYPES.find((o) => o.id === orderType)!.hint}.</p>

          {moreOpen && !needsTrigger && (
            <div className="flex items-center gap-4 rounded-xl bg-panel-2 px-3 py-2.5 text-[13px]">
              <span className="text-ink-3">Validity</span>
              {(['DAY', 'IOC'] as Validity[]).map((v) => (
                <label key={v} className="flex cursor-pointer items-center gap-1.5">
                  <input type="radio" checked={validity === v} onChange={() => setValidity(v)} />
                  {v === 'DAY' ? 'Day' : 'Immediate or cancel'}
                </label>
              ))}
            </div>
          )}

          {closed && !mod && (
            <div className="flex gap-2 rounded-xl bg-accent-soft px-3 py-2.5 text-[12.5px] text-ink-2">
              <Info className="mt-0.5 size-4 shrink-0 text-accent" />
              <span>
                Market is closed. This goes in as an <b className="text-ink">After Market Order</b> and executes when the market opens
                {market.data && ` (${new Date(market.data.nextOpen).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })})`}.
              </span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-line bg-panel-2 px-5 py-3">
          <div className="min-w-0 text-xs leading-5">
            <div>
              <span className="text-ink-3">{product === 'MIS' ? 'Margin' : 'Required'} </span>
              <span className={cx('num font-semibold', insufficient && 'text-down')}>₹{est ? formatINR(est.margin) : '—'}</span>
              {est && <span className="text-ink-3"> (incl. ₹{formatINR(est.charges.total)} charges)</span>}
            </div>
            <div>
              <span className="text-ink-3">Available </span>
              <span className="num font-medium">₹{formatINR(available)}</span>
              {quote && (
                <span className="ml-2">
                  <Change pct={quote.changePct} />
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button variant={isBuy ? 'buy' : 'sell'} onClick={submit} loading={busy} disabled={touched && !parsed.success} className="min-w-[92px]">
              {mod ? 'Modify' : isBuy ? 'Buy' : 'Sell'}
            </Button>
            <Button variant="ghost" onClick={closeTicket} className="hidden sm:inline-flex">
              Cancel
            </Button>
          </div>
        </div>
        <div className="hidden items-center justify-end gap-3 px-5 pb-2 text-[10.5px] text-ink-3 sm:flex">
          <span>
            <Kbd>Enter</Kbd> submit
          </span>
          <span>
            <Kbd>Esc</Kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}

const inputCls = (accent: 'buy' | 'sell') =>
  cx(
    'num h-10 w-full rounded-lg border border-line bg-panel px-3 text-[15px] outline-none transition-colors',
    'disabled:bg-panel-2 disabled:text-ink-3',
    accent === 'buy' ? 'focus:border-buy focus:ring-2 focus:ring-buy/20' : 'focus:border-sell focus:ring-2 focus:ring-sell/20',
  );

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11.5px] font-medium text-ink-3">{label}</span>
      {children}
      {error && <span className="mt-1 block text-[11px] leading-tight text-down">{error}</span>}
    </label>
  );
}
