import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { BarChart3, Check, GripVertical, Plus, Search, Trash2, Info, Bell } from 'lucide-react';
import { formatINR, formatPct, makeKey, type Exchange, type Instrument } from '@dl/shared';
import { useSearch, useWatchlistMutations, useWatchlists, type WatchlistItem } from '../lib/queries';
import { useQuote, useLiveKeys } from '../hooks/useQuote';
import { useQuoteStore } from '../stores/quotes';
import { useUi } from '../stores/ui';
import { cx, Kbd, Price, Spinner } from './ui';

export function Watchlist() {
  const lists = useWatchlists();
  const [active, setActive] = useState(() => Number(localStorage.getItem('dl-wl') ?? 0));
  const list = lists.data?.[Math.min(active, (lists.data?.length ?? 1) - 1)];
  const { add, remove, reorder } = useWatchlistMutations();
  const toast = useUi((s) => s.toast);
  const items = list?.items ?? [];
  useLiveKeys(items.map((i) => makeKey(i.exchange, i.symbol)));

  useEffect(() => localStorage.setItem('dl-wl', String(active)), [active]);

  const addItem = (i: Instrument) => {
    if (!list) return;
    if (items.length >= 50) return toast({ kind: 'warn', title: 'Watchlist is full', body: 'Each watchlist holds up to 50 instruments.' });
    add.mutate({ id: list.id, item: { symbol: i.symbol, exchange: i.exchange, name: i.name } }, { onError: (e) => toast({ kind: 'error', title: 'Could not add', body: e.message }) });
  };

  // Drag-and-drop reorder
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const drop = () => {
    if (list && dragIdx !== null && overIdx !== null && dragIdx !== overIdx) {
      const next = [...items];
      const [m] = next.splice(dragIdx, 1);
      next.splice(overIdx, 0, m);
      reorder.mutate({ id: list.id, items: next });
    }
    setDragIdx(null);
    setOverIdx(null);
  };

  return (
    <aside className="flex h-full min-h-0 flex-col bg-panel">
      <SearchBox onAdd={addItem} inList={(i) => items.some((x) => x.symbol === i.symbol && x.exchange === i.exchange)} />
      <div className="flex items-center justify-between border-b border-line px-4 py-2 text-[11.5px] text-ink-3">
        <span className="font-medium">
          {list?.name ?? 'Watchlist'} <span className="text-ink-3/70">({items.length}/50)</span>
        </span>
        <span className="hidden lg:inline">
          Hover: <Kbd>B</Kbd> buy · <Kbd>S</Kbd> sell
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" onDragOver={(e) => e.preventDefault()}>
        {lists.isLoading && (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        )}
        {list && items.length === 0 && (
          <div className="px-6 py-12 text-center text-sm text-ink-3">
            <Search className="mx-auto mb-3 size-6 opacity-60" />
            This watchlist is empty.
            <br />
            Search above to add stocks from NSE or BSE.
          </div>
        )}
        <ul>
          {items.map((item, idx) => (
            <WatchRow
              key={`${item.exchange}:${item.symbol}`}
              item={item}
              dragging={dragIdx === idx}
              over={overIdx === idx && dragIdx !== idx}
              onDragStart={() => setDragIdx(idx)}
              onDragEnter={() => setOverIdx(idx)}
              onDragEnd={drop}
              onRemove={() => list && remove.mutate({ id: list.id, item })}
            />
          ))}
        </ul>
      </div>
      <nav className="flex border-t border-line" aria-label="Watchlists">
        {(lists.data ?? []).map((l, i) => (
          <button
            key={l.id}
            onClick={() => setActive(i)}
            title={l.name}
            className={cx(
              'h-10 flex-1 border-t-2 text-sm font-medium transition-colors',
              i === active ? 'border-accent bg-accent-soft/60 text-accent' : 'border-transparent text-ink-3 hover:bg-panel-2 hover:text-ink-2',
            )}
          >
            {i + 1}
          </button>
        ))}
      </nav>
    </aside>
  );
}

function WatchRow({
  item,
  dragging,
  over,
  onDragStart,
  onDragEnter,
  onDragEnd,
  onRemove,
}: {
  item: WatchlistItem;
  dragging: boolean;
  over: boolean;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragEnd: () => void;
  onRemove: () => void;
}) {
  const key = makeKey(item.exchange, item.symbol);
  const q = useQuoteStore((s) => s.quotes[key]);
  const { openTicket, openGtt } = useUi();
  const nav = useNavigate();
  const [hover, setHover] = useState(false);

  useEffect(() => {
    if (!hover) return;
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey) return;
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        openTicket({ symbol: item.symbol, exchange: item.exchange, side: 'BUY' });
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        openTicket({ symbol: item.symbol, exchange: item.exchange, side: 'SELL' });
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [hover, item, openTicket]);

  const tone = !q ? 'text-ink' : q.change > 0 ? 'text-up' : q.change < 0 ? 'text-down' : 'text-ink';
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnter={onDragEnter}
      onDragEnd={onDragEnd}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className={cx(
        'group relative flex h-[52px] cursor-default items-center border-b border-line/70 px-4 transition-colors hover:bg-panel-2',
        dragging && 'opacity-40',
        over && 'border-t-2 border-t-accent',
      )}
    >
      <GripVertical className="absolute left-0.5 size-3.5 cursor-grab text-ink-3 opacity-0 group-hover:opacity-60" />
      <div className="min-w-0 flex-1">
        <div className={cx('flex items-center gap-1.5 truncate text-[13.5px] font-medium', tone)}>
          {item.symbol}
          {item.exchange === 'BSE' && <span className="rounded bg-panel-2 px-1 text-[9.5px] font-semibold text-ink-3 ring-1 ring-line">BSE</span>}
        </div>
        <div className="truncate text-[11px] text-ink-3">{item.name ?? q?.name ?? ' '}</div>
      </div>
      {/* Hover actions overlay the numbers, like a pro terminal */}
      <div className={cx('absolute right-3 flex items-center gap-1', hover ? 'flex' : 'hidden')}>
        <RowBtn className="bg-buy text-white" onClick={() => openTicket({ symbol: item.symbol, exchange: item.exchange, side: 'BUY' })} label="Buy (B)">
          B
        </RowBtn>
        <RowBtn className="bg-sell text-white" onClick={() => openTicket({ symbol: item.symbol, exchange: item.exchange, side: 'SELL' })} label="Sell (S)">
          S
        </RowBtn>
        <RowBtn onClick={() => nav(`/chart/${item.exchange}/${encodeURIComponent(item.symbol)}`)} label="Chart">
          <BarChart3 className="size-3.5" />
        </RowBtn>
        <RowBtn onClick={() => nav(`/stock/${item.exchange}/${encodeURIComponent(item.symbol)}`)} label="Details & fundamentals">
          <Info className="size-3.5" />
        </RowBtn>
        <RowBtn onClick={() => openGtt({ symbol: item.symbol, exchange: item.exchange, side: 'BUY' })} label="Create GTT">
          <Bell className="size-3.5" />
        </RowBtn>
        <RowBtn onClick={onRemove} label="Remove">
          <Trash2 className="size-3.5" />
        </RowBtn>
      </div>
      <div className={cx('flex items-baseline gap-3 text-right', hover && 'invisible')}>
        <span className={cx('num w-[58px] text-[12px]', tone)}>{q ? formatPct(q.changePct) : ''}</span>
        <span className="w-[74px] text-[13.5px] font-medium">
          <Price value={q?.ltp} colorBy={q?.change} />
        </span>
      </div>
    </li>
  );
}

function RowBtn({ children, onClick, label, className }: { children: React.ReactNode; onClick: () => void; label: string; className?: string }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cx('grid h-7 min-w-7 place-items-center rounded-md px-1.5 text-xs font-semibold shadow-sm ring-1 ring-line', className ?? 'bg-panel text-ink-2 hover:text-ink')}
    >
      {children}
    </button>
  );
}

function SearchBox({ onAdd, inList }: { onAdd: (i: Instrument) => void; inList: (i: Instrument) => boolean }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const { openTicket } = useUi();
  const nav = useNavigate();

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 140);
    return () => clearTimeout(t);
  }, [q]);
  const search = useSearch(debounced);

  // Each NSE result is also offered on BSE (most large companies are dual-listed).
  const rows = useMemo(() => {
    const out: Instrument[] = [];
    for (const r of search.data ?? []) {
      out.push(r);
      if (r.exchange === 'NSE' && out.length < 4) out.push({ ...r, exchange: 'BSE' as Exchange });
    }
    return out.slice(0, 14);
  }, [search.data]);

  useEffect(() => setSel(0), [debounced]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === '/' && (e.target as HTMLElement).tagName !== 'INPUT') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  return (
    <div className="relative border-b border-line p-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, rows.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === 'Enter' && rows[sel]) {
              onAdd(rows[sel]);
              setQ('');
            } else if (e.key === 'Escape') {
              setQ('');
              input.current?.blur();
            }
          }}
          placeholder="Search eg: infy, reliance, hdfc bank"
          className="h-10 w-full rounded-xl bg-panel-2 pl-9 pr-10 text-sm outline-none ring-1 ring-line placeholder:text-ink-3 focus:ring-2 focus:ring-accent/40"
          aria-label="Search instruments"
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2">
          <Kbd>/</Kbd>
        </span>
      </div>
      {open && q.trim() && (
        <div className="pop-in absolute left-3 right-3 top-[52px] z-30 max-h-[60vh] overflow-y-auto rounded-xl bg-panel shadow-pop ring-1 ring-line">
          {search.isFetching && rows.length === 0 && (
            <div className="flex justify-center py-6">
              <Spinner />
            </div>
          )}
          {!search.isFetching && rows.length === 0 && <div className="px-4 py-6 text-center text-sm text-ink-3">No matches for “{q}”.</div>}
          {rows.map((r, i) => {
            const added = inList(r);
            return (
              <div
                key={`${r.exchange}:${r.symbol}`}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => e.preventDefault()}
                className={cx('group flex items-center gap-3 px-3.5 py-2.5', i === sel && 'bg-panel-2')}
              >
                <div className="min-w-0 flex-1 cursor-pointer" onClick={() => nav(`/stock/${r.exchange}/${encodeURIComponent(r.symbol)}`)}>
                  <div className="flex items-center gap-2 text-[13.5px] font-medium">
                    {r.symbol}
                    <span className={cx('rounded px-1 text-[9.5px] font-semibold ring-1', r.exchange === 'NSE' ? 'text-accent ring-accent/30' : 'text-sell ring-sell/30')}>{r.exchange}</span>
                  </div>
                  <div className="truncate text-[11.5px] text-ink-3">{r.name}</div>
                </div>
                <div className={cx('flex items-center gap-1', i === sel ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}>
                  <RowBtn className="bg-buy text-white" onClick={() => openTicket({ symbol: r.symbol, exchange: r.exchange, side: 'BUY' })} label="Buy">
                    B
                  </RowBtn>
                  <RowBtn className="bg-sell text-white" onClick={() => openTicket({ symbol: r.symbol, exchange: r.exchange, side: 'SELL' })} label="Sell">
                    S
                  </RowBtn>
                  <RowBtn onClick={() => nav(`/chart/${r.exchange}/${encodeURIComponent(r.symbol)}`)} label="Chart">
                    <BarChart3 className="size-3.5" />
                  </RowBtn>
                </div>
                <button
                  onClick={() => !added && onAdd(r)}
                  aria-label={added ? 'Already in watchlist' : 'Add to watchlist'}
                  className={cx('grid size-7 place-items-center rounded-md ring-1', added ? 'text-up ring-up/30' : 'text-ink-2 ring-line hover:bg-accent hover:text-white hover:ring-accent')}
                >
                  {added ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Small reusable LTP + change display bound to a live quote. */
export function LiveQuote({ k, className }: { k: string; className?: string }) {
  const q = useQuote(k);
  return (
    <span className={cx('num', className)}>
      {q ? `₹${formatINR(q.ltp)}` : '—'}
    </span>
  );
}
