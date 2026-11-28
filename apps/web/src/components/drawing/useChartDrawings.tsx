import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { IChartApi, ISeriesApi, Logical } from 'lightweight-charts';
import { Eye, EyeOff, Magnet, Minus, MousePointer2, MoveUpRight, Ruler, SeparatorVertical, Slash, Square, Trash2, Type, Undo2, Pencil } from 'lucide-react';
import { formatINR, type Candle } from '@dl/shared';
import { cx } from '../ui';
import {
  extendRay,
  FIB_COLORS,
  fibPrices,
  hitTest,
  interpolateX,
  logicalToTime,
  magnetPrice,
  measure,
  POINTS_NEEDED,
  priceOnLine,
  timeToLogical,
  type Anchor,
  type Drawing,
  type ToolId,
} from './geometry';

// Interactive drawing layer on top of lightweight-charts.
//
// Rendering: one transparent <canvas> over the main pane. A rAF loop redraws
// only when the view actually changed (scroll, zoom, price-scale, data, or an
// edit), detected with a cheap signature — no work when idle.
// Interaction: pointer events captured on the chart area. When we handle a
// press (placing a point, grabbing a drawing) we cancel it so the chart
// underneath doesn't pan; otherwise the event flows through to the chart.

export const PALETTE = ['#2962ff', '#f23645', '#089981', '#ff9800', '#9c27b0', '#00bcd4', '#e91e63', '#787b86'];
const DEFAULT_COLOR: Record<Drawing['type'], string> = {
  trend: '#2962ff',
  ray: '#2962ff',
  hline: '#ff9800',
  vline: '#787b86',
  channel: '#2962ff',
  rect: '#9c27b0',
  fib: '#787b86',
  measure: '#2962ff',
  text: '#2962ff',
};
const MAX_DRAWINGS = 200;
const storeKey = (k: string) => `dl-draw:v1:${k}`;
const IST = 19_800;

interface Args {
  instrumentKey: string;
  enabled: boolean;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<any> | null>;
  candles: Candle[] | undefined;
  version: number;
  areaRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
}

type Drag = { id: string; handle: number | null; startL: number; startP: number; orig: Drawing; moved: boolean };

const uid = () => Math.random().toString(36).slice(2, 10);
const clone = (ds: Drawing[]) => ds.map((d) => ({ ...d, points: d.points.map((p) => ({ ...p })) }));

function load(key: string): Drawing[] {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(key)) ?? '[]');
    return Array.isArray(raw) ? raw.filter((d) => d && d.type && Array.isArray(d.points)) : [];
  } catch {
    return [];
  }
}

export function useChartDrawings({ instrumentKey, enabled, chartRef, seriesRef, candles, version, areaRef, canvasRef }: Args) {
  const [drawings, setDrawingsState] = useState<Drawing[]>(() => load(instrumentKey));
  const [tool, setToolState] = useState<ToolId>('cursor');
  const [selectedId, setSelectedState] = useState<string | null>(null);
  const [magnet, setMagnet] = useState(() => localStorage.getItem('dl-draw-magnet') === '1');
  const [hidden, setHidden] = useState(false);
  const [editing, setEditing] = useState<{ id: string; x: number; y: number; value: string } | null>(null);

  const dRef = useRef(drawings);
  const toolRef = useRef(tool);
  const selRef = useRef(selectedId);
  const hoverRef = useRef<string | null>(null);
  const draftRef = useRef<{ type: Drawing['type']; points: Anchor[]; color: string } | null>(null);
  const cursorRef = useRef<Anchor | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const swallowRef = useRef(false);
  const history = useRef<Drawing[][]>([]);
  const dirty = useRef(0);
  const candlesRef = useRef(candles);
  const magnetRef = useRef(magnet);
  const hiddenRef = useRef(hidden);
  candlesRef.current = candles;
  magnetRef.current = magnet;
  hiddenRef.current = hidden;
  const bump = () => (dirty.current = (dirty.current + 1) % 1e9);

  // Reload when switching instruments.
  useEffect(() => {
    const ds = load(instrumentKey);
    dRef.current = ds;
    setDrawingsState(ds);
    history.current = [];
    selRef.current = null;
    setSelectedState(null);
    draftRef.current = null;
    bump();
  }, [instrumentKey]);

  useEffect(() => localStorage.setItem('dl-draw-magnet', magnet ? '1' : '0'), [magnet]);
  useEffect(() => void bump(), [hidden, version, candles]);

  const commit = useCallback(
    (next: Drawing[], recordHistory = true) => {
      if (recordHistory) {
        history.current.push(clone(dRef.current));
        if (history.current.length > 50) history.current.shift();
      }
      const capped = next.slice(-MAX_DRAWINGS);
      dRef.current = capped;
      setDrawingsState(capped);
      try {
        localStorage.setItem(storeKey(instrumentKey), JSON.stringify(capped));
      } catch {
        /* storage full / private mode */
      }
      bump();
    },
    [instrumentKey],
  );

  const select = (id: string | null) => {
    selRef.current = id;
    setSelectedState(id);
    bump();
  };

  const setTool = useCallback(
    (t: ToolId) => {
      toolRef.current = t;
      setToolState(t);
      draftRef.current = null;
      if (t !== 'cursor') select(null);
      chartRef.current?.applyOptions({ handleScroll: t === 'cursor' });
      bump();
    },
    [chartRef],
  );

  // Keep the chart's pan setting consistent after it is rebuilt.
  useEffect(() => {
    chartRef.current?.applyOptions({ handleScroll: toolRef.current === 'cursor' });
  }, [version, chartRef]);

  // ───────────── coordinate conversion ─────────────
  const view = () => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    const area = areaRef.current;
    const cs = candlesRef.current;
    if (!chart || !series || !area || !cs?.length) return null;
    const width = area.clientWidth;
    const height = area.clientHeight;
    const axisW = chart.priceScale('right').width();
    const paneH = chart.panes()[0]?.getHeight() || height;
    return { chart, series, cs, times: cs.map((c) => c.time), width, height, plotW: Math.max(0, width - axisW), paneH };
  };
  type View = NonNullable<ReturnType<typeof view>>;

  const toXY = (v: View, a: Anchor) => {
    const ts = v.chart.timeScale();
    const x = interpolateX(timeToLogical(v.times, a.t), (i) => ts.logicalToCoordinate(i as Logical));
    const y = v.series.priceToCoordinate(a.p);
    return x === null || y === null ? null : { x, y };
  };

  const fromXY = (v: View, x: number, y: number, useMagnet: boolean) => {
    const l = v.chart.timeScale().coordinateToLogical(x);
    const raw = v.series.coordinateToPrice(y) as number | null;
    if (l === null || raw === null) return null;
    const p: number = useMagnet ? magnetPrice(v.cs[Math.round(l)], raw) : raw;
    return { t: logicalToTime(v.times, l), p, l: l as number };
  };

  const channelOffsetPrice = (v: View, pts: Anchor[]) => {
    if (pts.length < 3) return 0;
    const la = { l: timeToLogical(v.times, pts[0].t), p: pts[0].p };
    const lb = { l: timeToLogical(v.times, pts[1].t), p: pts[1].p };
    return pts[2].p - priceOnLine(la, lb, timeToLogical(v.times, pts[2].t));
  };

  // ───────────── rendering ─────────────
  const render = useCallback(() => {
    const canvas = canvasRef.current;
    const v = view();
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = areaRef.current?.clientWidth ?? 0;
    const h = areaRef.current?.clientHeight ?? 0;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!v || hiddenRef.current) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, v.plotW, v.paneH);
    ctx.clip();
    const all: (Drawing & { draft?: boolean })[] = [...dRef.current];
    const dft = draftRef.current;
    if (dft && cursorRef.current) {
      all.push({ id: '__draft', type: dft.type, color: dft.color, points: [...dft.points, cursorRef.current], draft: true });
    }
    for (const d of all) drawOne(ctx, v, d, d.id === selRef.current || d.draft === true, d.id === hoverRef.current);
    ctx.restore();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const drawOne = (ctx: CanvasRenderingContext2D, v: View, d: Drawing, selected: boolean, hover: boolean) => {
    const pts = d.points.map((p) => toXY(v, p));
    if (pts.some((p) => p === null)) return;
    const P = pts as { x: number; y: number }[];
    const [a, b] = P;
    ctx.strokeStyle = d.color;
    ctx.fillStyle = d.color;
    ctx.lineWidth = selected || hover ? 2 : 1.5;
    ctx.setLineDash([]);
    ctx.font = '500 11px Inter, ui-sans-serif, system-ui';
    const line = (p: { x: number; y: number }, q: { x: number; y: number }) => {
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
    };
    const label = (text: string, x: number, y: number, bg: string, align: 'left' | 'right' | 'center' = 'left') => {
      const tw = ctx.measureText(text).width;
      const bx = align === 'right' ? x - tw - 10 : align === 'center' ? x - tw / 2 - 5 : x;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(bx, y - 9, tw + 10, 18, 4);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + 5, y + 0.5);
    };

    switch (d.type) {
      case 'trend':
        if (b) line(a, b);
        break;
      case 'ray':
        if (b) line(a, extendRay(a, b, v.plotW, v.paneH));
        break;
      case 'hline':
        line({ x: 0, y: a.y }, { x: v.plotW, y: a.y });
        label(formatINR(d.points[0].p), v.plotW - 4, a.y, d.color, 'right');
        break;
      case 'vline': {
        line({ x: a.x, y: 0 }, { x: a.x, y: v.paneH });
        const dt = new Date((d.points[0].t + IST) * 1000);
        label(
          `${dt.getUTCDate()} ${dt.toLocaleString('en', { month: 'short', timeZone: 'UTC' })} ${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}`,
          a.x,
          v.paneH - 14,
          d.color,
          'center',
        );
        break;
      }
      case 'channel': {
        if (!b) break;
        line(a, b);
        if (P.length < 3) break;
        const off = channelOffsetPrice(v, d.points);
        const ya2 = v.series.priceToCoordinate(d.points[0].p + off);
        const yb2 = v.series.priceToCoordinate(d.points[1].p + off);
        if (ya2 === null || yb2 === null) break;
        const a2 = { x: a.x, y: ya2 };
        const b2 = { x: b.x, y: yb2 };
        line(a2, b2);
        ctx.globalAlpha = 0.08;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(b2.x, b2.y);
        ctx.lineTo(a2.x, a2.y);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        line({ x: a.x, y: (a.y + a2.y) / 2 }, { x: b.x, y: (b.y + b2.y) / 2 });
        ctx.setLineDash([]);
        P[2] = { x: P[2].x, y: P[2].y }; // third handle stays where the user put it
        break;
      }
      case 'rect':
        if (!b) break;
        ctx.globalAlpha = 0.1;
        ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.globalAlpha = 1;
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        break;
      case 'fib': {
        if (!b) break;
        const left = Math.min(a.x, b.x);
        const right = Math.max(Math.max(a.x, b.x), left + 60);
        const levels = fibPrices(d.points[0].p, d.points[1].p);
        const ys = levels.map((lv) => v.series.priceToCoordinate(lv.price));
        for (let i = 0; i < levels.length; i++) {
          const y = ys[i];
          if (y === null) continue;
          const y2 = ys[i + 1];
          if (y2 !== null && y2 !== undefined) {
            ctx.fillStyle = FIB_COLORS[i + 1];
            ctx.globalAlpha = 0.07;
            ctx.fillRect(left, Math.min(y, y2), right - left, Math.abs(y2 - y));
            ctx.globalAlpha = 1;
          }
          ctx.strokeStyle = FIB_COLORS[i];
          ctx.lineWidth = 1;
          line({ x: left, y }, { x: right, y });
          ctx.fillStyle = FIB_COLORS[i];
          ctx.textBaseline = 'bottom';
          ctx.fillText(`${levels[i].level} (${formatINR(levels[i].price)})`, left + 4, y - 2);
        }
        ctx.strokeStyle = d.color;
        ctx.setLineDash([4, 4]);
        line(a, b);
        ctx.setLineDash([]);
        break;
      }
      case 'measure': {
        if (!b) break;
        const m = measure({ l: timeToLogical(v.times, d.points[0].t), p: d.points[0].p }, { l: timeToLogical(v.times, d.points[1].t), p: d.points[1].p });
        const col = m.change >= 0 ? '#089981' : '#f23645';
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.14;
        ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.globalAlpha = 1;
        ctx.strokeStyle = col;
        line(a, b);
        const sign = m.change >= 0 ? '+' : '';
        label(`${sign}${formatINR(m.change)} (${sign}${m.pct.toFixed(2)}%) · ${Math.abs(m.bars)} bars`, (a.x + b.x) / 2, Math.min(a.y, b.y) - 14, col, 'center');
        break;
      }
      case 'text': {
        ctx.font = '600 13px Inter, ui-sans-serif, system-ui';
        ctx.textBaseline = 'alphabetic';
        const text = d.text || 'Note';
        ctx.fillText(text, a.x, a.y);
        if (selected) {
          const tw = ctx.measureText(text).width;
          ctx.setLineDash([3, 3]);
          ctx.lineWidth = 1;
          ctx.strokeRect(a.x - 4, a.y - 16, tw + 8, 22);
          ctx.setLineDash([]);
        }
        break;
      }
    }

    if (selected && d.type !== 'text') {
      for (const p of P) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = d.color;
        ctx.stroke();
      }
    }
  };

  // Redraw only when something that affects pixels changed.
  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    let lastSig = '';
    const loop = () => {
      const v = view();
      const area = areaRef.current;
      let sig = `${dirty.current}|${area?.clientWidth}|${area?.clientHeight}`;
      if (v) {
        const ts = v.chart.timeScale();
        const ref = v.cs[v.cs.length - 1].close;
        sig += `|${ts.logicalToCoordinate(0 as Logical)}|${ts.logicalToCoordinate(1 as Logical)}|${v.series.priceToCoordinate(ref)}|${v.series.priceToCoordinate(ref * 1.01)}|${v.paneH}|${v.plotW}`;
      }
      if (sig !== lastSig) {
        lastSig = sig;
        render();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [enabled, render]); // eslint-disable-line react-hooks/exhaustive-deps

  // ───────────── interaction ─────────────
  const pick = (v: View, x: number, y: number) => {
    const ds = dRef.current;
    const ctx = canvasRef.current?.getContext('2d');
    for (let i = ds.length - 1; i >= 0; i--) {
      const d = ds[i];
      const pts = d.points.map((p) => toXY(v, p));
      if (pts.some((p) => p === null)) continue;
      let extra: { channelOffsetPx?: number; textWidth?: number } | undefined;
      if (d.type === 'channel' && d.points.length === 3) {
        const off = channelOffsetPrice(v, d.points);
        const y1 = v.series.priceToCoordinate(d.points[0].p);
        const y2 = v.series.priceToCoordinate(d.points[0].p + off);
        if (y1 !== null && y2 !== null) extra = { channelOffsetPx: y2 - y1 };
      }
      if (d.type === 'text' && ctx) {
        ctx.font = '600 13px Inter, ui-sans-serif, system-ui';
        extra = { textWidth: ctx.measureText(d.text || 'Note').width };
      }
      const hit = hitTest(d, pts as { x: number; y: number }[], { x, y }, { width: v.plotW, height: v.paneH }, extra);
      if (hit) return { d, hit };
    }
    return null;
  };

  useEffect(() => {
    const area = areaRef.current;
    if (!enabled || !area) return;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = area.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inPlot = (v: View, x: number, y: number) => x >= 0 && y >= 0 && x <= v.plotW && y <= v.paneH;
    const swallow = (e: Event) => {
      if (swallowRef.current) e.stopPropagation();
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || hiddenRef.current) return;
      const v = view();
      if (!v) return;
      const { x, y } = local(e);
      if (!inPlot(v, x, y)) return;
      const t = toolRef.current;
      if (t !== 'cursor') {
        e.preventDefault();
        e.stopPropagation();
        swallowRef.current = true;
        const a = fromXY(v, x, y, magnetRef.current);
        if (!a) return;
        const anchor = { t: a.t, p: a.p };
        let dft = draftRef.current;
        if (!dft) dft = draftRef.current = { type: t, points: [], color: DEFAULT_COLOR[t] };
        dft.points.push(anchor);
        cursorRef.current = anchor;
        if (dft.points.length >= POINTS_NEEDED[dft.type]) {
          const d: Drawing = { id: uid(), type: dft.type, color: dft.color, points: dft.points, ...(dft.type === 'text' ? { text: '' } : {}) };
          draftRef.current = null;
          commit([...dRef.current, d]);
          select(d.id);
          setTool('cursor');
          if (d.type === 'text') setEditing({ id: d.id, x, y, value: '' });
        }
        bump();
        return;
      }
      const hit = pick(v, x, y);
      if (!hit) {
        if (selRef.current) select(null);
        return; // let the chart pan
      }
      e.preventDefault();
      e.stopPropagation();
      swallowRef.current = true;
      area.setPointerCapture(e.pointerId);
      select(hit.d.id);
      const a = fromXY(v, x, y, false);
      if (!a) return;
      dragRef.current = {
        id: hit.d.id,
        handle: 'handle' in hit.hit ? hit.hit.handle : null,
        startL: a.l,
        startP: a.p,
        orig: { ...hit.d, points: hit.d.points.map((p) => ({ ...p })) },
        moved: false,
      };
    };

    const onMove = (e: PointerEvent) => {
      const v = view();
      if (!v) return;
      const { x, y } = local(e);
      const drag = dragRef.current;
      if (drag) {
        const a = fromXY(v, x, y, magnetRef.current && drag.handle !== null);
        if (!a) return;
        drag.moved = true;
        const next = dRef.current.map((d) => {
          if (d.id !== drag.id) return d;
          if (drag.handle !== null) {
            const pts = drag.orig.points.map((p) => ({ ...p }));
            pts[drag.handle] = { t: a.t, p: a.p };
            return { ...d, points: pts };
          }
          const dl = a.l - drag.startL;
          const dp = a.p - drag.startP;
          return {
            ...d,
            points: drag.orig.points.map((p) => ({ t: logicalToTime(v.times, timeToLogical(v.times, p.t) + dl), p: p.p + dp })),
          };
        });
        dRef.current = next;
        bump();
        return;
      }
      if (toolRef.current !== 'cursor') {
        const a = fromXY(v, x, y, magnetRef.current);
        cursorRef.current = a ? { t: a.t, p: a.p } : null;
        area.style.cursor = 'crosshair';
        bump();
        return;
      }
      const hit = inPlot(v, x, y) && !hiddenRef.current ? pick(v, x, y) : null;
      const id = hit?.d.id ?? null;
      if (id !== hoverRef.current) {
        hoverRef.current = id;
        bump();
      }
      area.style.cursor = hit ? ('handle' in hit.hit ? 'grab' : 'move') : '';
    };

    const onUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        dragRef.current = null;
        try {
          area.releasePointerCapture(e.pointerId);
        } catch {
          /* not captured */
        }
        if (drag.moved) {
          const moved = dRef.current;
          dRef.current = dRef.current.map((d) => (d.id === drag.id ? drag.orig : d)); // so history gets the pre-drag state
          commit(moved);
        }
      }
      setTimeout(() => (swallowRef.current = false), 0);
    };

    const onDbl = (e: MouseEvent) => {
      const v = view();
      if (!v) return;
      const { x, y } = local(e);
      const hit = pick(v, x, y);
      if (hit?.d.type === 'text') {
        e.stopPropagation();
        const p = toXY(v, hit.d.points[0]);
        if (p) setEditing({ id: hit.d.id, x: p.x, y: p.y, value: hit.d.text ?? '' });
      }
    };

    const onLeave = () => {
      cursorRef.current = null;
      bump();
    };

    area.addEventListener('pointerdown', onDown, true);
    area.addEventListener('pointermove', onMove, true);
    area.addEventListener('pointerup', onUp, true);
    area.addEventListener('pointercancel', onUp, true);
    area.addEventListener('pointerleave', onLeave);
    area.addEventListener('dblclick', onDbl, true);
    for (const ev of ['mousedown', 'mousemove', 'touchstart', 'touchmove'] as const) area.addEventListener(ev, swallow, true);
    return () => {
      area.removeEventListener('pointerdown', onDown, true);
      area.removeEventListener('pointermove', onMove, true);
      area.removeEventListener('pointerup', onUp, true);
      area.removeEventListener('pointercancel', onUp, true);
      area.removeEventListener('pointerleave', onLeave);
      area.removeEventListener('dblclick', onDbl, true);
      for (const ev of ['mousedown', 'mousemove', 'touchstart', 'touchmove'] as const) area.removeEventListener(ev, swallow, true);
    };
  }, [enabled, commit, setTool]); // eslint-disable-line react-hooks/exhaustive-deps

  const deleteSelected = useCallback(() => {
    const id = selRef.current;
    if (!id) return;
    commit(dRef.current.filter((d) => d.id !== id));
    select(null);
  }, [commit]);

  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev) return;
    commit(prev, false);
    if (selRef.current && !prev.some((d) => d.id === selRef.current)) select(null);
  }, [commit]);

  // Keyboard: Esc cancels, Delete removes, Cmd/Ctrl+Z undoes, Alt+letter picks a tool.
  useEffect(() => {
    if (!enabled) return;
    const keys: Record<string, ToolId> = { t: 'trend', r: 'ray', h: 'hline', v: 'vline', c: 'channel', b: 'rect', f: 'fib', m: 'measure', n: 'text' };
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') {
        if (draftRef.current || toolRef.current !== 'cursor') setTool('cursor');
        else if (selRef.current) select(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selRef.current) {
        e.preventDefault();
        deleteSelected();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if (e.altKey && keys[e.code.replace('Key', '').toLowerCase()]) {
        e.preventDefault();
        setTool(keys[e.code.replace('Key', '').toLowerCase()]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, setTool, deleteSelected, undo]);

  const setColor = (color: string) => {
    const id = selRef.current;
    if (!id) return;
    commit(dRef.current.map((d) => (d.id === id ? { ...d, color } : d)));
  };

  const commitText = (value: string | null) => {
    const ed = editing;
    setEditing(null);
    if (!ed) return;
    const text = (value ?? '').trim().slice(0, 80);
    if (!text) {
      const d = dRef.current.find((x) => x.id === ed.id);
      if (d && !d.text) commit(dRef.current.filter((x) => x.id !== ed.id), false);
      return;
    }
    commit(dRef.current.map((d) => (d.id === ed.id ? { ...d, text } : d)));
  };

  const clearAll = () => {
    if (!dRef.current.length) return;
    commit([]);
    select(null);
  };

  const editText = () => {
    const v = view();
    const d = dRef.current.find((x) => x.id === selRef.current);
    if (!v || !d || d.type !== 'text') return;
    const p = toXY(v, d.points[0]);
    if (p) setEditing({ id: d.id, x: p.x, y: p.y, value: d.text ?? '' });
  };

  return {
    drawings,
    tool,
    setTool,
    selected: drawings.find((d) => d.id === selectedId) ?? null,
    setColor,
    deleteSelected,
    undo,
    canUndo: history.current.length > 0,
    clearAll,
    magnet,
    setMagnet,
    hidden,
    setHidden,
    editing,
    setEditing,
    commitText,
    editText,
  };
}

export type DrawingApi = ReturnType<typeof useChartDrawings>;

const TOOLS: { id: ToolId; label: string; key?: string; icon: React.ReactNode }[] = [
  { id: 'cursor', label: 'Cursor', icon: <MousePointer2 className="size-4" /> },
  { id: 'trend', label: 'Trend line', key: 'Alt+T', icon: <Slash className="size-4" /> },
  { id: 'ray', label: 'Ray', key: 'Alt+R', icon: <MoveUpRight className="size-4" /> },
  { id: 'hline', label: 'Horizontal line', key: 'Alt+H', icon: <Minus className="size-4" /> },
  { id: 'vline', label: 'Vertical line', key: 'Alt+V', icon: <SeparatorVertical className="size-4" /> },
  {
    id: 'channel',
    label: 'Parallel channel (3 clicks)',
    key: 'Alt+C',
    icon: (
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M3 14 15 5M9 19l12-9" />
        <path d="M6 16.5l12-9" strokeDasharray="2 3" strokeWidth="1.5" />
      </svg>
    ),
  },
  { id: 'rect', label: 'Rectangle', key: 'Alt+B', icon: <Square className="size-4" /> },
  {
    id: 'fib',
    label: 'Fibonacci retracement',
    key: 'Alt+F',
    icon: (
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M3 4h18M3 9h18M3 13h18M3 20h18" />
        <path d="M5 20 19 4" strokeDasharray="2 3" strokeWidth="1.5" />
      </svg>
    ),
  },
  { id: 'measure', label: 'Measure price & %', key: 'Alt+M', icon: <Ruler className="size-4" /> },
  { id: 'text', label: 'Text note', key: 'Alt+N', icon: <Type className="size-4" /> },
];

export function DrawingToolbar({ api }: { api: DrawingApi }) {
  const btn = (active: boolean) =>
    cx('grid size-8 place-items-center rounded-lg transition-colors', active ? 'bg-accent text-white' : 'text-ink-2 hover:bg-panel-2 hover:text-ink');
  return (
    <div className="flex w-11 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line bg-panel py-2" role="toolbar" aria-label="Drawing tools">
      {TOOLS.map((t) => (
        <button key={t.id} className={btn(api.tool === t.id)} onClick={() => api.setTool(t.id)} title={t.key ? `${t.label} (${t.key})` : t.label} aria-label={t.label} aria-pressed={api.tool === t.id}>
          {t.icon}
        </button>
      ))}
      <div className="my-1 h-px w-6 bg-line" />
      <button className={btn(api.magnet)} onClick={() => api.setMagnet(!api.magnet)} title="Magnet: snap to candle open/high/low/close" aria-label="Magnet" aria-pressed={api.magnet}>
        <Magnet className="size-4" />
      </button>
      <button className={btn(false)} onClick={() => api.setHidden(!api.hidden)} title={api.hidden ? 'Show drawings' : 'Hide drawings'} aria-label="Toggle drawings visibility">
        {api.hidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
      <button className={cx(btn(false), !api.canUndo && 'opacity-40')} onClick={api.undo} title="Undo (Ctrl/Cmd+Z)" aria-label="Undo">
        <Undo2 className="size-4" />
      </button>
      <button
        className={cx(btn(false), 'hover:text-down', api.drawings.length === 0 && 'opacity-40')}
        onClick={() => api.drawings.length && window.confirm(`Remove all ${api.drawings.length} drawings on this chart?`) && api.clearAll()}
        title="Remove all drawings"
        aria-label="Remove all drawings"
      >
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}

/** Floating bar for the selected drawing + inline text editor. Rendered inside the chart area. */
export function DrawingOverlayUi({ api }: { api: DrawingApi }) {
  return (
    <>
      {api.selected && !api.editing && (
        <div className="pop-in absolute left-1/2 top-2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl bg-panel p-1.5 shadow-pop ring-1 ring-line">
          {PALETTE.map((c) => (
            <button
              key={c}
              onClick={() => api.setColor(c)}
              className={cx('size-5 rounded-full ring-offset-1 ring-offset-panel', api.selected!.color === c && 'ring-2 ring-ink')}
              style={{ background: c }}
              aria-label={`Colour ${c}`}
            />
          ))}
          <div className="mx-1 h-5 w-px bg-line" />
          {api.selected.type === 'text' && (
            <button onClick={api.editText} className="grid size-7 place-items-center rounded-md text-ink-2 hover:bg-panel-2" title="Edit text" aria-label="Edit text">
              <Pencil className="size-3.5" />
            </button>
          )}
          <button onClick={api.deleteSelected} className="grid size-7 place-items-center rounded-md text-ink-2 hover:bg-down-soft hover:text-down" title="Delete (Del)" aria-label="Delete drawing">
            <Trash2 className="size-3.5" />
          </button>
        </div>
      )}
      {api.editing && (
        <input
          autoFocus
          defaultValue={api.editing.value}
          placeholder="Type a note, Enter to save"
          maxLength={80}
          onKeyDown={(e) => {
            if (e.key === 'Enter') api.commitText((e.target as HTMLInputElement).value);
            if (e.key === 'Escape') api.commitText(api.editing!.value || null);
            e.stopPropagation();
          }}
          onBlur={(e) => api.commitText(e.target.value)}
          className="absolute z-30 w-56 rounded-md border border-accent bg-panel px-2 py-1 text-[13px] shadow-pop outline-none"
          style={{ left: api.editing.x - 4, top: api.editing.y - 22 }}
        />
      )}
    </>
  );
}
