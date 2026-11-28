import { Link, useParams } from 'react-router';
import { Info } from 'lucide-react';
import { formatINR, isValidKey, makeKey, type Exchange } from '@dl/shared';
import { useQuote } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { TradingChart } from '../components/TradingChart';
import { Button, Change, Empty, Price } from '../components/ui';

export default function ChartPage() {
  const { exchange = 'NSE', symbol = '' } = useParams();
  const ex = exchange.toUpperCase() as Exchange | 'INDEX';
  const key = makeKey(ex, decodeURIComponent(symbol));
  const q = useQuote(isValidKey(key) ? key : null);
  const openTicket = useUi((s) => s.openTicket);
  if (!isValidKey(key)) return <Empty title="Unknown instrument" body={`${exchange}:${symbol} isn't a valid instrument.`} />;
  const sym = key.slice(key.indexOf(':') + 1);
  return (
    <div className="flex h-[calc(100vh-56px)] flex-col max-md:h-[calc(100vh-56px-64px)]">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-panel px-4 py-2.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[15px] font-semibold">{sym}</span>
          <span className="text-[11px] font-medium text-ink-3">{ex}</span>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-lg font-semibold">
            <Price value={q?.ltp} />
          </span>
          {q && <Change value={q.change} pct={q.changePct} className="text-sm" />}
        </div>
        {q && (
          <div className="hidden gap-4 text-xs text-ink-3 lg:flex num">
            <span>O <b className="font-medium text-ink-2">{formatINR(q.open)}</b></span>
            <span>H <b className="font-medium text-ink-2">{formatINR(q.high)}</b></span>
            <span>L <b className="font-medium text-ink-2">{formatINR(q.low)}</b></span>
            <span>Prev <b className="font-medium text-ink-2">{formatINR(q.prevClose)}</b></span>
          </div>
        )}
        {ex !== 'INDEX' && (
          <div className="ml-auto flex gap-2">
            <Link to={`/stock/${ex}/${encodeURIComponent(sym)}`}>
              <Button size="sm" variant="ghost">
                <Info className="size-3.5" /> Fundamentals
              </Button>
            </Link>
            <Button size="sm" variant="buy" onClick={() => openTicket({ symbol: sym, exchange: ex, side: 'BUY' })}>Buy</Button>
            <Button size="sm" variant="sell" onClick={() => openTicket({ symbol: sym, exchange: ex, side: 'SELL' })}>Sell</Button>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 bg-panel">
        <TradingChart instrumentKey={key} symbol={sym} />
      </div>
    </div>
  );
}
