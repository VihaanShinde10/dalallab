import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { onUnauthorized } from './lib/api';
import { notifyOrder } from './lib/notify';
import { invalidatePortfolio, qk, queryClient, useMe } from './lib/queries';
import { socket } from './lib/ws';
import { useUi } from './stores/ui';
import { AppShell, MobileWatchlist } from './components/AppShell';
import { Spinner, Toaster } from './components/ui';
import { AuthPage } from './pages/AuthPage';

// Route-level code splitting: the chart library only loads when you open a chart.
// After a new deploy, an already-open tab may ask for a chunk that no longer
// exists; reload once to pick up the new build instead of showing a blank page.
const lazyPage = <T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) =>
  lazy(() =>
    load().then(
      (m) => {
        sessionStorage.removeItem('dl-chunk-reload');
        return m;
      },
      (err) => {
        if (!sessionStorage.getItem('dl-chunk-reload')) {
          sessionStorage.setItem('dl-chunk-reload', '1');
          location.reload();
          return new Promise<never>(() => {});
        }
        throw err;
      },
    ),
  );
const Dashboard = lazyPage(() => import('./pages/Dashboard'));
const OrdersPage = lazyPage(() => import('./pages/OrdersPage'));
const HoldingsPage = lazyPage(() => import('./pages/HoldingsPage'));
const PositionsPage = lazyPage(() => import('./pages/PositionsPage'));
const FundsPage = lazyPage(() => import('./pages/FundsPage'));
const ChartPage = lazyPage(() => import('./pages/ChartPage'));
const StockPage = lazyPage(() => import('./pages/StockPage'));
const IpoPage = lazyPage(() => import('./pages/IpoPage'));
const NewsPage = lazyPage(() => import('./pages/NewsPage'));

function LiveEvents() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  useEffect(() => {
    socket.connect();
    const off = socket.on((m) => {
      if (m.type === 'order') {
        notifyOrder(m.data);
        void qc.invalidateQueries({ queryKey: qk.orders });
        void qc.invalidateQueries({ queryKey: qk.funds });
      } else if (m.type === 'portfolio' || m.type === 'trade') invalidatePortfolio(qc);
      else if (m.type === 'gtt') {
        void qc.invalidateQueries({ queryKey: qk.gtts });
        if (m.data.status === 'TRIGGERED') toast({ kind: 'info', title: `GTT triggered · ${m.data.symbol}`, body: 'A limit order has been placed.' });
      } else if (m.type === 'notice') toast({ kind: m.level === 'error' ? 'error' : m.level === 'warn' ? 'warn' : 'info', title: m.message });
      else if (m.type === 'market') void qc.invalidateQueries({ queryKey: ['market-status'] });
    });
    const offAuth = onUnauthorized(() => qc.setQueryData(qk.me, null));
    return () => {
      off();
      offAuth();
    };
  }, [qc, toast]);
  return null;
}

function RequireAuth() {
  const me = useMe();
  const loc = useLocation();
  if (me.isLoading) return <FullPageSpinner />;
  if (!me.data) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return <Outlet />;
}

function FullPageSpinner() {
  return (
    <div className="grid h-full place-items-center">
      <Spinner className="size-6" />
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <LiveEvents />
        <Suspense fallback={<FullPageSpinner />}>
          <Routes>
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/signup" element={<AuthPage mode="signup" />} />
            <Route element={<RequireAuth />}>
              <Route element={<AppShell />}>
                <Route index element={<Dashboard />} />
                <Route path="watchlist" element={<MobileWatchlist />} />
                <Route path="orders" element={<OrdersPage />} />
                <Route path="holdings" element={<HoldingsPage />} />
                <Route path="positions" element={<PositionsPage />} />
                <Route path="funds" element={<FundsPage />} />
                <Route path="ipo" element={<IpoPage />} />
                <Route path="news" element={<NewsPage />} />
                <Route path="chart/:exchange/:symbol" element={<ChartPage />} />
                <Route path="stock/:exchange/:symbol" element={<StockPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Route>
          </Routes>
        </Suspense>
        <Toaster />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
