// Core domain vocabulary shared by server and client.
// Keeping these in one place means the API contract can't drift between the two.

export type Exchange = 'NSE' | 'BSE';
export type Side = 'BUY' | 'SELL';
/** MARKET: fill at LTP. LIMIT: fill at price or better. SL: stop-limit. SL-M: stop-market. */
export type OrderType = 'MARKET' | 'LIMIT' | 'SL' | 'SL-M';
/** CNC = delivery (cash and carry). MIS = intraday margin, auto squared-off at 15:20 IST. */
export type Product = 'CNC' | 'MIS';
export type Validity = 'DAY' | 'IOC';
export type Variety = 'regular' | 'amo';
export type OrderStatus =
  | 'OPEN' // resting in the book, waiting for price
  | 'TRIGGER_PENDING' // stop order waiting for its trigger
  | 'AMO' // after-market order waiting for the session to open
  | 'COMPLETE'
  | 'CANCELLED'
  | 'REJECTED';

export const OPEN_STATUSES: OrderStatus[] = ['OPEN', 'TRIGGER_PENDING', 'AMO'];

/** Instrument key, e.g. "NSE:RELIANCE", "BSE:TCS", "INDEX:NIFTY 50". */
export type InstrumentKey = string;

export interface Quote {
  key: InstrumentKey;
  symbol: string;
  exchange: Exchange | 'INDEX';
  name?: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  change: number;
  changePct: number;
  volume: number;
  bid?: number;
  ask?: number;
  high52?: number;
  low52?: number;
  /** epoch ms of the last trade reported by the source */
  ts: number;
  /** source market state, e.g. REGULAR / CLOSED / PRE */
  marketState?: string;
}

export interface Order {
  id: string;
  symbol: string;
  exchange: Exchange;
  side: Side;
  orderType: OrderType;
  product: Product;
  variety: Variety;
  validity: Validity;
  qty: number;
  price: number;
  triggerPrice: number;
  status: OrderStatus;
  filledQty: number;
  avgPrice: number;
  blocked: number;
  statusMessage: string | null;
  tag: string | null;
  sessionDate: string;
  gttId: string | null;
  placedAt: string;
  updatedAt: string;
}

export interface Trade {
  id: string;
  orderId: string;
  symbol: string;
  exchange: Exchange;
  side: Side;
  product: Product;
  qty: number;
  price: number;
  charges: number;
  executedAt: string;
}

export interface Position {
  symbol: string;
  exchange: Exchange;
  product: Product;
  tradeDate: string;
  netQty: number;
  avgPrice: number;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  realized: number;
}

export interface Holding {
  symbol: string;
  exchange: Exchange;
  qty: number;
  avgPrice: number;
  /** quantity bought in the current session (settles T+1) */
  t1Qty: number;
  realized: number;
}

export interface Funds {
  openingBalance: number;
  cash: number;
  available: number;
  usedMargin: number;
  blockedForOrders: number;
  intradayMargin: number;
  intradayMtm: number;
  realizedToday: number;
  chargesToday: number;
  holdingsValue: number;
  investedValue: number;
}

export interface LedgerEntry {
  id: string;
  amount: number;
  balanceAfter: number;
  kind: string;
  description: string;
  createdAt: string;
}

export interface GttLeg {
  triggerPrice: number;
  price: number;
  side: Side;
  qty: number;
}

export type GttType = 'single' | 'oco';
export type GttStatus = 'ACTIVE' | 'TRIGGERED' | 'CANCELLED' | 'EXPIRED' | 'REJECTED';

export interface Gtt {
  id: string;
  symbol: string;
  exchange: Exchange;
  type: GttType;
  status: GttStatus;
  lastPriceAtCreation: number;
  legs: GttLeg[];
  triggeredLeg: number | null;
  orderId: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface Candle {
  time: number; // epoch seconds (UTC)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type ChartInterval = '1m' | '5m' | '15m' | '30m' | '1h' | '1d' | '1wk' | '1mo';

export interface Instrument {
  symbol: string;
  name: string;
  exchange: Exchange;
  isin?: string;
}

export interface Fundamentals {
  symbol: string;
  name: string;
  sector?: string;
  industry?: string;
  description?: string;
  website?: string;
  employees?: number;
  marketCap?: number;
  pe?: number;
  forwardPe?: number;
  pb?: number;
  eps?: number;
  bookValue?: number;
  dividendYield?: number;
  roe?: number;
  roa?: number;
  debtToEquity?: number;
  profitMargin?: number;
  operatingMargin?: number;
  revenueGrowth?: number;
  earningsGrowth?: number;
  currentRatio?: number;
  beta?: number;
  high52?: number;
  low52?: number;
  faceValue?: number;
  totalRevenue?: number;
  totalDebt?: number;
  totalCash?: number;
  freeCashflow?: number;
  heldByInsiders?: number;
  heldByInstitutions?: number;
  recommendation?: string;
  targetMeanPrice?: number;
  analystCount?: number;
  quarterly: { period: string; revenue: number | null; earnings: number | null }[];
  yearly: { period: string; revenue: number | null; earnings: number | null }[];
}

export interface Ipo {
  id: string;
  symbol: string;
  name: string;
  status: 'open' | 'closed' | 'listed' | 'upcoming';
  issueType: 'regular' | 'sme';
  issueSizeCr: number;
  industry: string;
  minPrice: number;
  maxPrice: number;
  biddingStart: string;
  biddingEnd: string;
  subscription: number;
}

export type MarketPhase = 'PRE_OPEN' | 'OPEN' | 'CLOSED';

export interface MarketStatus {
  phase: MarketPhase;
  isTradingDay: boolean;
  sessionDate: string;
  nextOpen: string; // ISO
  serverTime: string; // ISO
  misCutoffPassed: boolean;
}

export interface User {
  id: string;
  email: string;
  name: string;
  createdAt: string;
}

/** Messages sent over the WebSocket. */
export type ServerMessage =
  | { type: 'quotes'; data: Quote[] }
  | { type: 'order'; data: Order }
  | { type: 'trade'; data: Trade }
  | { type: 'portfolio' } // positions/holdings/funds changed: refetch
  | { type: 'gtt'; data: Gtt }
  | { type: 'market'; data: MarketStatus }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; message: string }
  | { type: 'pong' };

export type ClientMessage =
  | { type: 'subscribe'; keys: InstrumentKey[] }
  | { type: 'unsubscribe'; keys: InstrumentKey[] }
  | { type: 'ping' };

export interface NewsItem {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string; // ISO
  summary?: string;
  /** Stocks this item was fetched for (on the "My stocks" feed). */
  symbols?: string[];
}
