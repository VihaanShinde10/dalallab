import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { ChevronDown, Layers } from 'lucide-react';
import { bollinger, ema, formatINR, macd, rsi, sma, supertrend, vwap, type Candle, type ChartInterval } from '@dl/shared';
import { useCandles, useOrders, useTrades } from '../lib/queries';
import { useQuote } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { cx, Spinner } from './ui';
import { DrawingOverlayUi, DrawingToolbar, useChartDrawings } from './drawing/useChartDrawings';

const IST = 19_800; // lightweight-charts renders UTC; shift so axes read in IST.
const INTERVALS: { id: ChartInterval; label: string; sec: number }[] = [
  { id: '1m', label: '1m', sec: 60 },
  { id: '5m', label: '5m', sec: 300 },
  { id: '15m', label: '15m', sec: 900 },
  { id: '30m', label: '30m', sec: 1800 },
  { id: '1h', label: '1H', sec: 3600 },
  { id: '1d', label: '1D', sec: 86_400 },
  { id: '1wk', label: '1W', sec: 604_800 },
  { id: '1mo', label: '1M', sec: 2_592_000 },
];
type ChartType = 'candles' | 'bars' | 'line' | 'area';
const INDICATORS = [
  { id: 'vol', label: 'Volume', pane: false },
  { id: 'sma20', label: 'SMA 20', pane: false },
  { id: 'ema20', label: 'EMA 20', pane: false },
  { id: 'ema50', label: 'EMA 50', pane: false },
  { id: 'bb', label: 'Bollinger Bands (20, 2)', pane: false },
  { id: 'vwap', label: 'VWAP', pane: false, intraday: true },
  { id: 'st', label: 'Supertrend (10, 3)', pane: false },
  { id: 'rsi', label: 'RSI (14)', pane: true },
  { id: 'macd', label: 'MACD (12, 26, 9)', pane: true },
] as const;
type IndicatorId = (typeof INDICATORS)[number]['id'];

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const loadPrefs = () => {
  try {
    return JSON.parse(localStorage.getItem('dl-chart') ?? '') as { interval: ChartInterval; type: ChartType; ind: IndicatorId[] };
  } catch {
    return { interval: '5m' as ChartInterval, type: 'candles' as ChartType, ind: ['vol', 'ema20'] as IndicatorId[] };
  }
};

export function TradingChart({ instrumentKey, symbol, compact = false }: { instrumentKey: string; symbol?: string; compact?: boolean }) {
  const prefs = useMemo(loadPrefs, []);
  const [interval, setInterval] = useState<ChartInterval>(compact ? '1d' : prefs.interval);
  const [type, setType] = useState<ChartType>(compact ? 'area' : prefs.type);
  const [ind, setInd] = useState<IndicatorId[]>(compact ? [] : prefs.ind);
  const [menu, setMenu] = useState(false);
  const dark = useUi((s) => s.dark);
  const { data: candles, isLoading, isError } = useCandles(instrumentKey, interval);
  const quote = useQuote(instrumentKey);
  const trades = useTrades();
  const orders = useOrders();

  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const main = useRef<ISeriesApi<any> | null>(null);
  const vol = useRef<ISeriesApi<'Histogram'> | null>(null);
  const last = useRef<Candle | null>(null);
  const seriesBag = useRef<ISeriesApi<any>[]>([]);
  const [legend, setLegend] = useState<Candle | null>(null);

  useEffect(() => {
    if (!compact) localStorage.setItem('dl-chart', JSON.stringify({ interval, type, ind }));
  }, [interval, type, ind, compact]);

  const [version, setVersion] = useState(0);
  const area = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draw = useChartDrawings({ instrumentKey, enabled: !compact, chartRef: chart, seriesRef: main, candles, version, areaRef: area, canvasRef });
  const savedRange = useRef<{ key: string; range: { from: number; to: number } } | null>(null);

  // Build the chart. Rebuilding the whole instance when the configuration
  // changes is simpler and more reliable than mutating panes in place; the
  // user's zoom/scroll is carried across via savedRange.
  useEffect(() => {
    if (!candles) return;
    const el = host.current!;
    const c = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: css('--color-ink-3'),
        fontFamily: 'Inter, ui-sans-serif, system-ui',
        fontSize: 11,
        panes: { separatorColor: css('--color-line'), separatorHoverColor: css('--color-accent') },
        attributionLogo: false,
      },
      grid: { vertLines: { color: compact ? 'transparent' : css('--color-line') + '80' }, horzLines: { color: css('--color-line') + '80' } },
      rightPriceScale: { borderColor: css('--color-line') },
      timeScale: { borderColor: css('--color-line'), timeVisible: true, secondsVisible: false, rightOffset: 6 },
      crosshair: { mode: CrosshairMode.Normal },
      handleScroll: !compact,
      handleScale: !compact,
    });
    chart.current = c;
    c.subscribeCrosshairMove((p) => {
      const d = main.current && (p.seriesData.get(main.current) as any);
      if (d && 'open' in d) setLegend({ time: Number(p.time), open: d.open, high: d.high, low: d.low, close: d.close, volume: 0 });
      else if (d && 'value' in d) setLegend({ time: Number(p.time), open: d.value, high: d.value, low: d.value, close: d.value, volume: 0 });
      else setLegend(null);
    });
    // Zoom is only carried over when the dataset itself is unchanged (indicator / style toggles).
    const rangeKey = `${instrumentKey}|${interval}|${candles.length}|${candles[0]?.time ?? 0}`;
    const range = savedRange.current?.key === rangeKey ? savedRange.current.range : null;
    seriesBag.current = [];

    const up = css('--color-up');
    const down = css('--color-down');
    const accent = css('--color-accent');
    const data = candles.map((k) => ({ ...k, time: (k.time + IST) as UTCTimestamp }));
    last.current = candles.at(-1) ?? null;
    const add = <T,>(s: T) => {
      seriesBag.current.push(s as any);
      return s;
    };

    if (type === 'candles' || type === 'bars') {
      const s = add(
        type === 'candles'
          ? c.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down })
          : c.addSeries(BarSeries, { upColor: up, downColor: down }),
      );
      s.setData(data);
      main.current = s;
    } else {
      const lineData = data.map((d) => ({ time: d.time, value: d.close }));
      const s = add(
        type === 'line'
          ? c.addSeries(LineSeries, { color: accent, lineWidth: 2 })
          : c.addSeries(AreaSeries, {
              lineColor: accent,
              topColor: accent + '40',
              bottomColor: accent + '00',
              lineWidth: 2,
            }),
      );
      s.setData(lineData);
      main.current = s;
    }
    main.current.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: ind.includes('vol') ? 0.22 : 0.06 } });

    if (ind.includes('vol')) {
      const v = add(c.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false }));
      v.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      v.setData(data.map((d) => ({ time: d.time, value: d.volume, color: (d.close >= d.open ? up : down) + '55' })));
      vol.current = v;
    } else vol.current = null;

    const shift = <P extends { time: number }>(pts: P[]) => pts.map((p) => ({ ...p, time: (p.time + IST) as UTCTimestamp }));
    const line = (pts: { time: number; value: number }[], color: string, pane = 0, width: 1 | 2 = 1) => {
      const s = add(c.addSeries(LineSeries, { color, lineWidth: width, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, pane));
      s.setData(shift(pts));
      return s;
    };
    if (ind.includes('sma20')) line(sma(candles, 20), '#f59e0b');
    if (ind.includes('ema20')) line(ema(candles, 20), '#06b6d4');
    if (ind.includes('ema50')) line(ema(candles, 50), '#a855f7');
    if (ind.includes('bb')) {
      const b = bollinger(candles);
      line(b.map((p) => ({ time: p.time, value: p.upper })), '#64748b');
      line(b.map((p) => ({ time: p.time, value: p.middle })), '#94a3b8');
      line(b.map((p) => ({ time: p.time, value: p.lower })), '#64748b');
    }
    if (ind.includes('vwap') && INTERVALS.find((i) => i.id === interval)!.sec < 86_400) line(vwap(candles), '#ec4899', 0, 2);
    if (ind.includes('st')) {
      const st = supertrend(candles);
      const s = add(c.addSeries(LineSeries, { lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }));
      s.setData(shift(st).map((p) => ({ time: p.time, value: p.value, color: p.up ? up : down })));
    }
    let pane = 1;
    if (ind.includes('rsi')) {
      const s = line(rsi(candles), '#8b5cf6', pane, 1);
      s.createPriceLine({ price: 70, color: down + '99', lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: '' });
      s.createPriceLine({ price: 30, color: up + '99', lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: '' });
      c.panes()[pane]?.setHeight(110);
      pane++;
    }
    if (ind.includes('macd')) {
      const m = macd(candles);
      const h = add(c.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane));
      h.setData(shift(m).map((p) => ({ time: p.time, value: p.histogram, color: (p.histogram >= 0 ? up : down) + '99' })));
      line(m.map((p) => ({ time: p.time, value: p.macd })), '#3b82f6', pane);
      line(m.map((p) => ({ time: p.time, value: p.signal })), '#f97316', pane);
      c.panes()[pane]?.setHeight(110);
    }

    if (range) c.timeScale().setVisibleLogicalRange(range);
    else if (compact) c.timeScale().fitContent();
    else c.timeScale().setVisibleLogicalRange({ from: Math.max(0, data.length - 140), to: data.length + 4 });
    setVersion((v) => v + 1);
    return () => {
      const r = c.timeScale().getVisibleLogicalRange();
      if (r) savedRange.current = { key: rangeKey, range: { from: r.from, to: r.to } };
      c.applyOptions({ autoSize: false }); // detach the ResizeObserver before disposal
      c.remove();
      chart.current = null;
      main.current = null;
      vol.current = null;
      seriesBag.current = [];
    };
  }, [candles, type, ind, dark, interval, compact, instrumentKey]);


  // Your executions as markers, your open orders as price lines.
  useEffect(() => {
    const s = main.current;
    if (!s || !candles?.length || compact) return;
    const sym = symbol ?? instrumentKey.split(':')[1];
    const times = candles.map((c) => c.time);
    const barAt = (t: number) => {
      let lo = 0;
      let hi = times.length - 1;
      if (t < times[0]) return null;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (times[mid] <= t) lo = mid;
        else hi = mid - 1;
      }
      return times[lo];
    };
    const markers: SeriesMarker<Time>[] = [];
    for (const t of trades.data ?? []) {
      if (t.symbol !== sym) continue;
      const bt = barAt(Math.floor(new Date(t.executedAt).getTime() / 1000));
      if (bt === null) continue;
      markers.push({
        time: (bt + IST) as UTCTimestamp,
        position: t.side === 'BUY' ? 'belowBar' : 'aboveBar',
        color: t.side === 'BUY' ? css('--color-buy') : css('--color-sell'),
        shape: t.side === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: `${t.side === 'BUY' ? 'B' : 'S'} ${t.qty}`,
      });
    }
    markers.sort((a, b) => Number(a.time) - Number(b.time));
    const plugin = createSeriesMarkers(s, markers);
    const lines = (orders.data ?? [])
      .filter((o) => o.symbol === sym && ['OPEN', 'TRIGGER_PENDING', 'AMO'].includes(o.status) && (o.price > 0 || o.triggerPrice > 0))
      .map((o) =>
        s.createPriceLine({
          price: o.status === 'TRIGGER_PENDING' ? o.triggerPrice : o.price,
          color: o.side === 'BUY' ? css('--color-buy') : css('--color-sell'),
          lineStyle: LineStyle.Dashed,
          lineWidth: 1,
          axisLabelVisible: true,
          title: `${o.side} ${o.qty} ${o.status === 'TRIGGER_PENDING' ? 'TRG' : 'LMT'}`,
        }),
      );
    return () => {
      plugin.detach();
      lines.forEach((l) => {
        try {
          s.removePriceLine(l);
        } catch {
          /* series replaced */
        }
      });
    };
  }, [trades.data, orders.data, version, compact, instrumentKey, symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live: roll the latest tick into the current bar (or open a new one).
  useEffect(() => {
    const s = main.current;
    const lb = last.current;
    if (!s || !lb || !quote) return;
    const sec = INTERVALS.find((i) => i.id === interval)!.sec;
    const tickT = Math.floor(quote.ts / 1000);
    let bar: Candle;
    const sameDay = (a: number, b: number) => Math.floor((a + IST) / 86_400) === Math.floor((b + IST) / 86_400);
    const newBar = sec < 86_400 ? tickT >= lb.time + sec : interval === '1d' ? !sameDay(tickT, lb.time) && tickT > lb.time : false;
    if (newBar) {
      const t = sec < 86_400 ? lb.time + Math.floor((tickT - lb.time) / sec) * sec : tickT - ((tickT + IST) % 86_400) + 9 * 3600 + 15 * 60 - IST;
      bar = { time: t, open: quote.ltp, high: quote.ltp, low: quote.ltp, close: quote.ltp, volume: 0 };
    } else {
      bar = { ...lb, close: quote.ltp, high: Math.max(lb.high, quote.ltp), low: Math.min(lb.low, quote.ltp) };
    }
    last.current = bar;
    try {
      const t = (bar.time + IST) as UTCTimestamp;
      if (type === 'candles' || type === 'bars') s.update({ time: t, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
      else s.update({ time: t, value: bar.close });
    } catch {
      /* out-of-order tick; ignore */
    }
  }, [quote?.ltp, quote?.ts]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = legend ?? last.current;
  const chg = shown ? shown.close - shown.open : 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!compact && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <div className="flex rounded-lg bg-panel-2 p-0.5 ring-1 ring-line">
            {INTERVALS.map((i) => (
              <button
                key={i.id}
                onClick={() => setInterval(i.id)}
                className={cx('rounded-md px-2 py-1 text-xs font-medium', interval === i.id ? 'bg-panel text-ink shadow-sm ring-1 ring-line' : 'text-ink-3 hover:text-ink')}
              >
                {i.label}
              </button>
            ))}
          </div>
          <div className="flex rounded-lg bg-panel-2 p-0.5 ring-1 ring-line">
            {(['candles', 'bars', 'line', 'area'] as ChartType[]).map((t) => (
              <button
                key={t}
                onClick={() => setType(t)}
                className={cx('rounded-md px-2 py-1 text-xs font-medium capitalize', type === t ? 'bg-panel text-ink shadow-sm ring-1 ring-line' : 'text-ink-3 hover:text-ink')}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="relative">
            <button onClick={() => setMenu((m) => !m)} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-ink-2 ring-1 ring-line hover:bg-panel-2">
              <Layers className="size-3.5" /> Indicators {ind.length > 0 && <span className="rounded bg-accent px-1 text-[10px] text-white">{ind.length}</span>}
              <ChevronDown className="size-3" />
            </button>
            {menu && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setMenu(false)} />
                <div className="pop-in absolute left-0 top-9 z-30 w-60 rounded-xl bg-panel p-1.5 shadow-pop ring-1 ring-line">
                  {INDICATORS.map((i) => (
                    <label key={i.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] hover:bg-panel-2">
                      <input type="checkbox" checked={ind.includes(i.id)} onChange={() => setInd((s) => (s.includes(i.id) ? s.filter((x) => x !== i.id) : [...s, i.id]))} />
                      <span className="flex-1">{i.label}</span>
                      {i.pane && <span className="text-[10px] text-ink-3">pane</span>}
                      {'intraday' in i && <span className="text-[10px] text-ink-3">intraday</span>}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {!compact && <DrawingToolbar api={draw} />}
      <div ref={area} className="relative min-h-0 min-w-0 flex-1 touch-none">
        {shown && !compact && (
          <div className="pointer-events-none absolute left-3 top-2 z-10 flex gap-3 text-[11.5px] num">
            {(['open', 'high', 'low', 'close'] as const).map((k) => (
              <span key={k} className="text-ink-3">
                {k[0].toUpperCase()} <span className={chg >= 0 ? 'text-up' : 'text-down'}>{formatINR(shown[k])}</span>
              </span>
            ))}
          </div>
        )}
        <div ref={host} className="absolute inset-0" />
        {!compact && <canvas ref={canvasRef} className="pointer-events-none absolute left-0 top-0 z-10" aria-hidden />}
        {!compact && <DrawingOverlayUi api={draw} />}
        {(isLoading || isError) && (
          <div className="absolute inset-0 grid place-items-center">
            {isLoading ? <Spinner /> : <span className="text-sm text-ink-3">Chart data is unavailable right now.</span>}
          </div>
        )}
        {candles && candles.length === 0 && <div className="absolute inset-0 grid place-items-center text-sm text-ink-3">No data for this timeframe.</div>}
      </div>
      </div>
    </div>
  );
}
