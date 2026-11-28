import { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { LogOut, Moon, Sun, User as UserIcon, RotateCcw, ShieldOff, Wifi, WifiOff } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { formatINR, HEADER_INDICES, type MarketStatus } from '@dl/shared';
import { api } from '../lib/api';
import { useMarketStatus, useMe } from '../lib/queries';
import { socket } from '../lib/ws';
import { useQuote } from '../hooks/useQuote';
import { useUi } from '../stores/ui';
import { Change, cx, Price } from './ui';

export const NAV = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/orders', label: 'Orders' },
  { to: '/holdings', label: 'Holdings' },
  { to: '/positions', label: 'Positions' },
  { to: '/funds', label: 'Funds' },
  { to: '/news', label: 'News' },
  { to: '/ipo', label: 'IPO' },
];

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx('flex items-center gap-2 font-semibold tracking-tight', className)}>
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect width="32" height="32" rx="8" fill="var(--color-accent)" />
        <path d="M7 21l5-6 4 3 6-8" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="23" cy="10" r="2.2" fill="#a5f3fc" />
      </svg>
      <span className="text-[17px]">
        Dalal<span className="text-accent">Lab</span>
      </span>
    </span>
  );
}

function IndexTick({ k }: { k: string }) {
  const q = useQuote(k);
  const nav = useNavigate();
  return (
    <button onClick={() => nav(`/chart/INDEX/${encodeURIComponent(k.slice(6))}`)} className="flex items-baseline gap-2 rounded-md px-1.5 py-1 text-left hover:bg-panel-2">
      <span className="text-[12px] font-semibold text-ink-2">{k.slice(6)}</span>
      <span className="text-[13px] font-medium">
        <Price value={q?.ltp} />
      </span>
      {q && <Change value={q.change} pct={q.changePct} className="text-[11.5px]" />}
    </button>
  );
}

export function MarketPill({ s }: { s?: MarketStatus }) {
  if (!s) return null;
  const open = s.phase === 'OPEN';
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold',
        open ? 'bg-up-soft text-up' : s.phase === 'PRE_OPEN' ? 'bg-accent-soft text-accent' : 'bg-panel-2 text-ink-3 ring-1 ring-line',
      )}
      title={open ? 'NSE/BSE equity market is open' : `Opens ${new Date(s.nextOpen).toLocaleString('en-IN', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`}
    >
      <span className={cx('size-1.5 rounded-full', open ? 'animate-pulse bg-up' : 'bg-ink-3')} />
      {open ? 'Market open' : s.phase === 'PRE_OPEN' ? 'Pre-open' : 'Market closed'}
    </span>
  );
}

export function TopBar() {
  const { data: me } = useMe();
  const market = useMarketStatus();
  const { dark, toggleTheme } = useUi();
  const [menu, setMenu] = useState(false);
  const [conn, setConn] = useState(socket.status);
  const qc = useQueryClient();
  const nav = useNavigate();
  useEffect(() => socket.onStatus(setConn), []);

  const logout = async (all = false) => {
    await api(all ? '/api/auth/logout-all' : '/api/auth/logout', { method: 'POST' }).catch(() => {});
    qc.setQueryData(['me'], null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    socket.reconnect();
    nav('/login');
  };

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-4 border-b border-line bg-panel/90 px-4 backdrop-blur">
      <NavLink to="/" className="shrink-0">
        <Logo />
      </NavLink>
      <div className="hidden items-center gap-2 border-l border-line pl-3 xl:flex">
        {HEADER_INDICES.map((k) => (
          <IndexTick key={k} k={k} />
        ))}
      </div>
      <nav className="ml-auto hidden items-center gap-0.5 md:flex">
        {NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) =>
              cx('rounded-lg px-3 py-1.5 text-[13.5px] font-medium transition-colors', isActive ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-panel-2 hover:text-ink')
            }
          >
            {n.label}
          </NavLink>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-2 md:ml-2">
        <MarketPill s={market.data} />
        <span title={conn === 'open' ? 'Live data connected' : 'Reconnecting to live data…'} className={cx('hidden sm:block', conn === 'open' ? 'text-up' : 'text-warn')}>
          {conn === 'open' ? <Wifi className="size-4" /> : <WifiOff className="size-4 animate-pulse" />}
        </span>
        <button onClick={toggleTheme} className="rounded-lg p-2 text-ink-2 hover:bg-panel-2 hover:text-ink" aria-label="Toggle theme">
          {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
        {me && (
          <div className="relative">
            <button
              onClick={() => setMenu((m) => !m)}
              className="grid size-8 place-items-center rounded-full bg-accent text-[13px] font-semibold text-white"
              aria-label="Account menu"
            >
              {me.name
                .split(' ')
                .map((w) => w[0])
                .slice(0, 2)
                .join('')
                .toUpperCase()}
            </button>
            {menu && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMenu(false)} />
                <div className="pop-in absolute right-0 top-10 z-40 w-64 rounded-xl bg-panel p-1.5 shadow-pop ring-1 ring-line">
                  <div className="px-3 py-2.5">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      <UserIcon className="size-4 text-ink-3" />
                      {me.name}
                    </div>
                    <div className="truncate text-xs text-ink-3">{me.email}</div>
                  </div>
                  <div className="my-1 h-px bg-line" />
                  <MenuItem
                    icon={<RotateCcw className="size-4" />}
                    onClick={() => {
                      setMenu(false);
                      nav('/funds?reset=1');
                    }}
                  >
                    Reset paper account
                  </MenuItem>
                  <MenuItem icon={<ShieldOff className="size-4" />} onClick={() => logout(true)}>
                    Log out of all devices
                  </MenuItem>
                  <MenuItem icon={<LogOut className="size-4" />} onClick={() => logout()}>
                    Log out
                  </MenuItem>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </header>
  );
}

function MenuItem({ children, icon, onClick }: { children: React.ReactNode; icon: React.ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-ink-2 hover:bg-panel-2 hover:text-ink">
      {icon}
      {children}
    </button>
  );
}

export const inr = (n: number) => `₹${formatINR(n)}`;
