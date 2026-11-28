import { NavLink, Outlet, useLocation } from 'react-router';
import { Briefcase, ClipboardList, LayoutDashboard, ListChecks, Wallet } from 'lucide-react';
import { GttWindow } from './GttWindow';
import { OrderWindow } from './OrderWindow';
import { TopBar } from './TopBar';
import { cx } from './ui';
import { Watchlist } from './Watchlist';

const MOBILE_NAV = [
  { to: '/watchlist', label: 'Watchlist', icon: ListChecks },
  { to: '/orders', label: 'Orders', icon: ClipboardList },
  { to: '/holdings', label: 'Holdings', icon: Briefcase },
  { to: '/positions', label: 'Positions', icon: LayoutDashboard },
  { to: '/funds', label: 'Funds', icon: Wallet },
];

export function AppShell() {
  const loc = useLocation();
  const fullBleed = loc.pathname.startsWith('/chart/');
  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <div className="hidden w-[380px] shrink-0 border-r border-line lg:block">
          <Watchlist />
        </div>
        <main className={cx('min-w-0 flex-1 overflow-y-auto pb-16 md:pb-0', !fullBleed && 'px-4 py-5 sm:px-6 lg:px-8')}>
          <Outlet />
        </main>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] md:hidden">
        {MOBILE_NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            className={({ isActive }) => cx('flex flex-1 flex-col items-center gap-0.5 py-2 text-[10.5px] font-medium', isActive ? 'text-accent' : 'text-ink-3')}
          >
            <n.icon className="size-5" />
            {n.label}
          </NavLink>
        ))}
      </nav>
      <OrderWindow />
      <GttWindow />
    </div>
  );
}

export function MobileWatchlist() {
  return (
    <div className="-mx-4 -my-5 h-[calc(100vh-56px-64px)] sm:-mx-6 lg:hidden">
      <Watchlist />
    </div>
  );
}
