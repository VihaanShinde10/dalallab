import { useEffect, useMemo, useState } from 'react';
import { createGttSchema, formatINR, makeKey, roundToTick, type Side } from '@dl/shared';
import { useCreateGtt, useHoldings } from '../lib/queries';
import { useQuote } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { Button, cx, Modal, Segmented } from './ui';

export function GttWindow() {
  const t = useUi((s) => s.gtt);
  if (!t) return null;
  return <GttForm key={`${t.symbol}-${t.exchange}`} />;
}

function GttForm() {
  const { gtt: t, closeGtt, toast } = useUi();
  const ticket = t!;
  const [type, setType] = useState<'single' | 'oco'>('single');
  const [side, setSide] = useState<Side>(ticket.side);
  const quote = useQuote(makeKey(ticket.exchange, ticket.symbol));
  const holdings = useHoldings();
  const held = holdings.data?.find((h) => h.symbol === ticket.symbol)?.qty ?? 0;
  const [qty, setQty] = useState(String(ticket.qty ?? 1));
  const [trig, setTrig] = useState('');
  const [price, setPrice] = useState('');
  const [tTrig, setTTrig] = useState('');
  const [tPrice, setTPrice] = useState('');
  const [sTrig, setSTrig] = useState('');
  const [sPrice, setSPrice] = useState('');
  const create = useCreateGtt();
  const ltp = quote?.ltp ?? 0;

  useEffect(() => {
    if (!ltp || trig) return;
    const r = (x: number) => String(roundToTick(x));
    setTrig(r(side === 'BUY' ? ltp * 0.95 : ltp * 1.05));
    setPrice(r(side === 'BUY' ? ltp * 0.95 : ltp * 1.05));
    setTTrig(r(ltp * 1.1));
    setTPrice(r(ltp * 1.1));
    setSTrig(r(ltp * 0.92));
    setSPrice(r(ltp * 0.92));
  }, [ltp]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (type === 'oco') {
      setSide('SELL');
      if (held) setQty(String(held));
    }
  }, [type, held]);

  const payload = useMemo(
    () => ({
      symbol: ticket.symbol,
      exchange: ticket.exchange,
      type,
      legs:
        type === 'single'
          ? [{ triggerPrice: Number(trig), price: Number(price), side, qty: Number(qty) }]
          : [
              { triggerPrice: Number(tTrig), price: Number(tPrice), side: 'SELL' as Side, qty: Number(qty) },
              { triggerPrice: Number(sTrig), price: Number(sPrice), side: 'SELL' as Side, qty: Number(qty) },
            ],
    }),
    [ticket, type, trig, price, side, qty, tTrig, tPrice, sTrig, sPrice],
  );
  const parsed = createGttSchema.safeParse(payload);
  const pct = (v: string) => (ltp && Number(v) ? (((Number(v) - ltp) / ltp) * 100).toFixed(2) + '% of LTP' : '');

  const submit = async () => {
    if (!parsed.success) return toast({ kind: 'error', title: 'Check the GTT', body: parsed.error.issues[0]?.message });
    try {
      await create.mutateAsync(parsed.data);
      toast({ kind: 'success', title: 'GTT created', body: `${ticket.symbol} · valid for 1 year or until triggered` });
      closeGtt();
    } catch (e) {
      toast({ kind: 'error', title: 'GTT failed', body: (e as Error).message });
    }
  };

  const inp = 'num h-10 w-full rounded-lg border border-line bg-panel px-3 text-[15px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/20';
  const Row = ({ label, trigV, setTrigV, priceV, setPriceV }: { label: string; trigV: string; setTrigV: (v: string) => void; priceV: string; setPriceV: (v: string) => void }) => (
    <div>
      <div className="mb-1.5 text-xs font-semibold text-ink-2">{label}</div>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="mb-1 block text-[11px] text-ink-3">Trigger price</span>
          <input className={inp} value={trigV} inputMode="decimal" onChange={(e) => setTrigV(e.target.value.replace(/[^\d.]/g, ''))} />
          <span className="mt-1 block text-[11px] text-ink-3">{pct(trigV)}</span>
        </label>
        <label className="block">
          <span className="mb-1 block text-[11px] text-ink-3">Limit price</span>
          <input className={inp} value={priceV} inputMode="decimal" onChange={(e) => setPriceV(e.target.value.replace(/[^\d.]/g, ''))} />
        </label>
      </div>
    </div>
  );

  return (
    <Modal open onClose={closeGtt} title={<span>Create GTT · {ticket.symbol} <span className="text-xs font-normal text-ink-3">{ticket.exchange} · LTP ₹{formatINR(ltp)}</span></span>} width={460}>
      <div className="space-y-4">
        <p className="text-[13px] text-ink-2">
          A <b>Good Till Triggered</b> order waits up to a year. When the price crosses your trigger, a limit order is placed automatically.
        </p>
        <div className="flex items-center justify-between">
          <Segmented options={[{ id: 'single', label: 'Single' }, { id: 'oco', label: 'OCO (target + stop)' }]} value={type} onChange={setType} />
          {type === 'single' && (
            <Segmented
              size="sm"
              options={[
                { id: 'BUY', label: <span className={cx(side === 'BUY' && 'text-buy')}>Buy</span> },
                { id: 'SELL', label: <span className={cx(side === 'SELL' && 'text-sell')}>Sell</span> },
              ]}
              value={side}
              onChange={setSide}
            />
          )}
        </div>
        {type === 'single' ? (
          <Row label={side === 'BUY' ? 'Buy when price reaches' : 'Sell when price reaches'} trigV={trig} setTrigV={setTrig} priceV={price} setPriceV={setPrice} />
        ) : (
          <>
            <Row label="Target (sell above)" trigV={tTrig} setTrigV={setTTrig} priceV={tPrice} setPriceV={setTPrice} />
            <Row label="Stop-loss (sell below)" trigV={sTrig} setTrigV={setSTrig} priceV={sPrice} setPriceV={setSPrice} />
          </>
        )}
        <label className="block w-1/2 pr-1.5">
          <span className="mb-1 block text-[11px] text-ink-3">Quantity {type === 'oco' && held > 0 && `(you hold ${held})`}</span>
          <input className={inp} value={qty} inputMode="numeric" onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))} />
        </label>
        {!parsed.success && <div className="text-xs text-down">{parsed.error.issues[0]?.message}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={closeGtt}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={create.isPending}>
            Place GTT
          </Button>
        </div>
      </div>
    </Modal>
  );
}
