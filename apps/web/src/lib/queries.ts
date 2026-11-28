import { keepPreviousData, QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Candle,
  ChartInterval,
  CreateGttInput,
  Exchange,
  Fundamentals,
  Funds,
  Gtt,
  Holding,
  Instrument,
  Ipo,
  NewsItem,
  LedgerEntry,
  MarketStatus,
  ModifyOrderInput,
  Order,
  Position,
  Product,
  Quote,
  Trade,
  User,
} from '@dl/shared';
import { api, ApiError, newIdempotencyKey } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && n < 2,
      refetchOnWindowFocus: true,
      staleTime: 10_000,
    },
  },
});

export const qk = {
  me: ['me'] as const,
  watchlists: ['watchlists'] as const,
  orders: ['orders'] as const,
  positions: ['positions'] as const,
  holdings: ['holdings'] as const,
  funds: ['funds'] as const,
  ledger: ['ledger'] as const,
  trades: ['trades'] as const,
  gtts: ['gtts'] as const,
};

export interface WatchlistItem {
  symbol: string;
  exchange: Exchange;
  name?: string;
}
export interface Watchlist {
  id: string;
  name: string;
  items: WatchlistItem[];
}

export const useMe = () =>
  useQuery({
    queryKey: qk.me,
    queryFn: async () => {
      try {
        return (await api<{ user: User }>('/api/auth/me')).user;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: Infinity,
  });

const authed = (enabled = true) => ({ enabled });

export const useWatchlists = () => useQuery({ queryKey: qk.watchlists, queryFn: async () => (await api<{ watchlists: Watchlist[] }>('/api/watchlists')).watchlists, ...authed() });
export const useOrders = () => useQuery({ queryKey: qk.orders, queryFn: async () => (await api<{ orders: Order[] }>('/api/orders')).orders });
export const usePositions = () => useQuery({ queryKey: qk.positions, queryFn: async () => (await api<{ positions: Position[] }>('/api/positions')).positions });
export const useHoldings = () => useQuery({ queryKey: qk.holdings, queryFn: async () => (await api<{ holdings: Holding[] }>('/api/holdings')).holdings });
export const useFunds = () => useQuery({ queryKey: qk.funds, queryFn: async () => (await api<{ funds: Funds }>('/api/funds')).funds, refetchInterval: 15_000 });
export const useLedger = () => useQuery({ queryKey: qk.ledger, queryFn: async () => (await api<{ entries: LedgerEntry[] }>('/api/ledger')).entries });
export const useTrades = () => useQuery({ queryKey: qk.trades, queryFn: async () => (await api<{ trades: Trade[] }>('/api/trades')).trades });
export const useGtts = () => useQuery({ queryKey: qk.gtts, queryFn: async () => (await api<{ gtts: Gtt[] }>('/api/gtt')).gtts });

export const useMarketStatus = () =>
  useQuery({ queryKey: ['market-status'], queryFn: () => api<MarketStatus>('/api/market/status'), refetchInterval: 60_000 });

export interface Movers {
  gainers: Quote[];
  losers: Quote[];
  active: Quote[];
  breadth: { advances: number; declines: number; total: number };
}
export const useMovers = () => useQuery({ queryKey: ['movers'], queryFn: () => api<Movers>('/api/market/movers'), refetchInterval: 30_000 });

export const useFundamentals = (key: string) =>
  useQuery({
    queryKey: ['fundamentals', key],
    queryFn: async () => (await api<{ fundamentals: Fundamentals }>(`/api/market/fundamentals?key=${encodeURIComponent(key)}`)).fundamentals,
    staleTime: 3_600_000,
  });

export const useCandles = (key: string, interval: ChartInterval) =>
  useQuery({
    queryKey: ['candles', key, interval],
    queryFn: async () => (await api<{ candles: Candle[] }>(`/api/market/candles?key=${encodeURIComponent(key)}&interval=${interval}`)).candles,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

export const useIpos = (status: Ipo['status']) =>
  useQuery({ queryKey: ['ipos', status], queryFn: () => api<{ configured: boolean; ipos: Ipo[] }>(`/api/ipos?status=${status}`), staleTime: 300_000 });

export const useSearch = (q: string) =>
  useQuery({
    queryKey: ['search', q],
    queryFn: async () => (await api<{ results: Instrument[] }>(`/api/market/search?q=${encodeURIComponent(q)}`)).results,
    enabled: q.trim().length > 0,
    staleTime: 300_000,
    placeholderData: keepPreviousData,
  });

export function invalidatePortfolio(qc: QueryClient) {
  for (const k of [qk.orders, qk.positions, qk.holdings, qk.funds, qk.ledger, qk.trades]) void qc.invalidateQueries({ queryKey: k });
}

export function usePlaceOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, key }: { body: Record<string, unknown>; key?: string }) =>
      api<{ order: Order; duplicate: boolean }>('/api/orders', { method: 'POST', json: body, headers: { 'idempotency-key': key ?? newIdempotencyKey() } }),
    onSettled: () => invalidatePortfolio(qc),
  });
}

export function useModifyOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: ModifyOrderInput }) => api<{ order: Order }>(`/api/orders/${id}`, { method: 'PATCH', json: changes }),
    onSettled: () => invalidatePortfolio(qc),
  });
}

export function useCancelOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ order: Order }>(`/api/orders/${id}`, { method: 'DELETE' }),
    onSettled: () => invalidatePortfolio(qc),
  });
}

export function useExitPosition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { symbol: string; exchange: Exchange; product: Product }) => api<{ order: Order }>('/api/positions/exit', { method: 'POST', json: p }),
    onSettled: () => invalidatePortfolio(qc),
  });
}

export function useCreateGtt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (g: CreateGttInput) => api<{ gtt: Gtt }>('/api/gtt', { method: 'POST', json: g }),
    onSettled: () => void qc.invalidateQueries({ queryKey: qk.gtts }),
  });
}

export function useDeleteGtt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/gtt/${id}`, { method: 'DELETE' }),
    onSettled: () => void qc.invalidateQueries({ queryKey: qk.gtts }),
  });
}

export function useWatchlistMutations() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: qk.watchlists });
  const add = useMutation({
    mutationFn: ({ id, item }: { id: string; item: WatchlistItem }) => api(`/api/watchlists/${id}/items`, { method: 'POST', json: { symbol: item.symbol, exchange: item.exchange } }),
    onMutate: async ({ id, item }) => {
      await qc.cancelQueries({ queryKey: qk.watchlists });
      const prev = qc.getQueryData<Watchlist[]>(qk.watchlists);
      qc.setQueryData<Watchlist[]>(qk.watchlists, (ls) =>
        ls?.map((l) => (l.id === id && !l.items.some((i) => i.symbol === item.symbol && i.exchange === item.exchange) ? { ...l, items: [...l.items, item] } : l)),
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(qk.watchlists, ctx.prev),
    onSettled: done,
  });
  const remove = useMutation({
    mutationFn: ({ id, item }: { id: string; item: WatchlistItem }) => api(`/api/watchlists/${id}/items/${item.exchange}/${encodeURIComponent(item.symbol)}`, { method: 'DELETE' }),
    onMutate: async ({ id, item }) => {
      await qc.cancelQueries({ queryKey: qk.watchlists });
      const prev = qc.getQueryData<Watchlist[]>(qk.watchlists);
      qc.setQueryData<Watchlist[]>(qk.watchlists, (ls) =>
        ls?.map((l) => (l.id === id ? { ...l, items: l.items.filter((i) => !(i.symbol === item.symbol && i.exchange === item.exchange)) } : l)),
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(qk.watchlists, ctx.prev),
    onSettled: done,
  });
  const reorder = useMutation({
    mutationFn: ({ id, items }: { id: string; items: WatchlistItem[] }) =>
      api(`/api/watchlists/${id}/order`, { method: 'PUT', json: { items: items.map(({ symbol, exchange }) => ({ symbol, exchange })) } }),
    onMutate: async ({ id, items }) => {
      await qc.cancelQueries({ queryKey: qk.watchlists });
      const prev = qc.getQueryData<Watchlist[]>(qk.watchlists);
      qc.setQueryData<Watchlist[]>(qk.watchlists, (ls) => ls?.map((l) => (l.id === id ? { ...l, items } : l)));
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(qk.watchlists, ctx.prev),
    onSettled: done,
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api(`/api/watchlists/${id}`, { method: 'PATCH', json: { name } }),
    onSettled: done,
  });
  return { add, remove, reorder, rename };
}

export const useMarketNews = () =>
  useQuery({ queryKey: ['news', 'market'], queryFn: async () => (await api<{ items: NewsItem[] }>('/api/news/market')).items, staleTime: 5 * 60_000, refetchInterval: 5 * 60_000 });

export const useStockNews = (key: string) =>
  useQuery({
    queryKey: ['news', 'stock', key],
    queryFn: async () => (await api<{ items: NewsItem[] }>(`/api/news/stock?key=${encodeURIComponent(key)}`)).items,
    staleTime: 10 * 60_000,
  });

export const useMyNews = (enabled = true) =>
  useQuery({
    queryKey: ['news', 'mine'],
    queryFn: () => api<{ items: NewsItem[]; symbols: string[] }>('/api/news/mine'),
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
    enabled,
  });
