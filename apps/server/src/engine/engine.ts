import {
  applyTrade,
  calculateCharges,
  createGttSchema,
  currentOrLastSessionDate,
  DEFAULT_WATCHLIST,
  formatINR,
  isMisCutoffPassed,
  isTradingDay,
  istParts,
  makeKey,
  marketPhase,
  MIS_MARGIN_RATE,
  OPEN_STATUSES,
  placeOrderSchema,
  RATES,
  requiredMargin,
  round2,
  round4,
  SESSION,
  sessionDateFor,
  STARTING_CAPITAL,
  unrealizedPnl,
  type CreateGttInput,
  type Funds,
  type Gtt,
  type Holding,
  type InstrumentKey,
  type ModifyOrderInput,
  type Order,
  type OrderStatus,
  type PlaceOrderInput,
  type Position,
  type Quote,
  type ServerMessage,
  type Trade,
} from '@dl/shared';
import type { Clock } from '../clock.ts';
import { num, type Db, type Queryable } from '../db/index.ts';
import type { EventBus } from '../events.ts';
import type { QuoteHub } from '../market/quoteHub.ts';
import { evaluate, gttTriggeredLeg, outsideBand, stopTriggerError } from './matching.ts';
import {
  lockAccount,
  mapGtt,
  mapHolding,
  mapLedger,
  mapOrder,
  mapPosition,
  mapTrade,
  ORDER_COLS,
  postLedger,
} from './repo.ts';

export class EngineError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type DbOrder = Order & { userId: string };
/** Never leak internal ids to API consumers. */
const strip = (o: Order & { userId?: string }): Order => {
  const { userId: _u, ...rest } = o;
  return rest;
};
type Outbox = { userId: string; msg: ServerMessage }[];

interface PlaceOpts {
  idempotencyKey?: string;
  gttId?: string;
}

const MAX_ACTIVE_GTT = 50;

/**
 * The order management + matching engine.
 *
 * Concurrency model: every write for a user runs in one DB transaction that
 * first locks that user's account row (SELECT ... FOR UPDATE). Locks are
 * always taken in the same order (account -> order), so there are no
 * deadlocks, and two simultaneous orders can never spend the same rupee.
 *
 * Side effects (WebSocket pushes) are collected in an outbox and only
 * published after COMMIT, so clients never see state that later rolls back.
 */
export class TradingEngine {
  /** Live order book: open orders indexed by instrument for O(1) lookup on each tick. */
  private book = new Map<InstrumentKey, Map<string, DbOrder>>();
  private gttBook = new Map<InstrumentKey, Map<string, Gtt & { userId: string }>>();
  private misKeys = new Set<InstrumentKey>();
  private processing = new Set<string>();
  private schedulerTimer: NodeJS.Timeout | null = null;
  private onQuotesBound = (qs: Quote[]) => void this.onQuotes(qs);

  constructor(
    private db: Db,
    private hub: QuoteHub,
    private bus: EventBus,
    private clock: Clock,
  ) {}

  // ───────────────────────── lifecycle ─────────────────────────

  async init(opts: { subscribe?: boolean } = {}) {
    const orders = await this.db.q(`SELECT ${ORDER_COLS} FROM orders WHERE status IN ('OPEN','TRIGGER_PENDING')`);
    for (const r of orders) this.syncBook(mapOrder(r));
    const gtts = await this.db.q(`SELECT * FROM gtts WHERE status = 'ACTIVE'`);
    for (const r of gtts) this.syncGtt(mapGtt(r));
    await this.refreshMisKeys();
    this.hub.setEngineInterest(() => this.interestKeys());
    if (opts.subscribe !== false) this.bus.on('quotes', this.onQuotesBound);
  }

  startScheduler(intervalMs = 5_000) {
    const loop = async () => {
      try {
        await this.runScheduledJobs();
      } catch (err) {
        console.error('[scheduler]', err);
      }
      this.schedulerTimer = setTimeout(loop, intervalMs);
    };
    this.schedulerTimer = setTimeout(loop, 1_000);
  }

  stop() {
    if (this.schedulerTimer) clearTimeout(this.schedulerTimer);
    this.bus.off('quotes', this.onQuotesBound);
  }

  interestKeys(): InstrumentKey[] {
    return [...new Set([...this.book.keys(), ...this.gttBook.keys(), ...this.misKeys])];
  }

  private publish(out: Outbox) {
    for (const e of out) this.bus.emit('user', e.userId, e.msg);
  }

  private syncBook(o: DbOrder) {
    const key = makeKey(o.exchange, o.symbol);
    if (o.status === 'OPEN' || o.status === 'TRIGGER_PENDING') {
      let m = this.book.get(key);
      if (!m) this.book.set(key, (m = new Map()));
      m.set(o.id, o);
    } else {
      const m = this.book.get(key);
      m?.delete(o.id);
      if (m && m.size === 0) this.book.delete(key);
    }
  }

  private syncGtt(g: Gtt & { userId: string }) {
    const key = makeKey(g.exchange, g.symbol);
    if (g.status === 'ACTIVE') {
      let m = this.gttBook.get(key);
      if (!m) this.gttBook.set(key, (m = new Map()));
      m.set(g.id, g);
    } else {
      const m = this.gttBook.get(key);
      m?.delete(g.id);
      if (m && m.size === 0) this.gttBook.delete(key);
    }
  }

  private async refreshMisKeys() {
    const rows = await this.db.q(`SELECT DISTINCT symbol, exchange FROM positions WHERE product = 'MIS' AND net_qty <> 0`);
    this.misKeys = new Set(rows.map((r: any) => makeKey(r.exchange, r.symbol)));
  }

  private async getQuoteOrThrow(key: InstrumentKey): Promise<Quote> {
    const q = await this.hub.get(key, 3_000);
    if (!q) throw new EngineError(503, `Live price for ${key} is unavailable right now. Please retry in a moment.`);
    return q;
  }

  // ───────────────────────── accounts ─────────────────────────

  async createAccount(t: Queryable, userId: string) {
    await t.q(`INSERT INTO accounts(user_id, cash, opening_balance) VALUES ($1, 0, $2)`, [userId, STARTING_CAPITAL]);
    await postLedger(t, userId, STARTING_CAPITAL, 'OPENING', 'Paper trading capital credited', null);
    for (let i = 1; i <= 5; i++) {
      const [w] = await t.q(`INSERT INTO watchlists(user_id, name, sort) VALUES ($1, $2, $3) RETURNING id::text`, [userId, `Watchlist ${i}`, i]);
      if (i === 1) {
        let s = 0;
        for (const sym of DEFAULT_WATCHLIST) {
          await t.q(`INSERT INTO watchlist_items(watchlist_id, symbol, exchange, sort) VALUES ($1,$2,'NSE',$3)`, [w.id, sym, s++]);
        }
      }
    }
  }

  async resetAccount(userId: string) {
    const out: Outbox = [];
    const removed = await this.db.tx(async (t) => {
      await lockAccount(t, userId);
      const open = await t.q(`SELECT ${ORDER_COLS} FROM orders WHERE user_id = $1 AND status IN ('OPEN','TRIGGER_PENDING')`, [userId]);
      const gtts = await t.q(`SELECT * FROM gtts WHERE user_id = $1 AND status = 'ACTIVE'`, [userId]);
      for (const tbl of ['trades', 'orders', 'positions', 'holdings', 'gtts', 'ledger']) {
        await t.q(`DELETE FROM ${tbl} WHERE user_id = $1`, [userId]);
      }
      await t.q(`UPDATE accounts SET cash = 0, opening_balance = $2, resets = resets + 1 WHERE user_id = $1`, [userId, STARTING_CAPITAL]);
      await postLedger(t, userId, STARTING_CAPITAL, 'OPENING', 'Account reset: paper capital re-credited', null);
      return { open: open.map(mapOrder), gtts: gtts.map(mapGtt) };
    });
    for (const o of removed.open) this.syncBook({ ...o, status: 'CANCELLED' });
    for (const g of removed.gtts) this.syncGtt({ ...g, status: 'CANCELLED' });
    out.push({ userId, msg: { type: 'portfolio' } });
    this.publish(out);
    await this.refreshMisKeys();
  }

  // ───────────────────────── funds ─────────────────────────

  /** Available margin, computed inside a transaction from authoritative rows. */
  private async availableInTx(t: Queryable, userId: string, cash: number, excludeOrderId?: string): Promise<number> {
    const [b] = await t.q(
      `SELECT COALESCE(SUM(blocked),0) AS blocked FROM orders WHERE user_id = $1 AND status IN ('OPEN','TRIGGER_PENDING','AMO') AND ($2::bigint IS NULL OR id <> $2::bigint)`,
      [userId, excludeOrderId ?? null],
    );
    const mis = await t.q(`SELECT symbol, exchange, net_qty, avg_price FROM positions WHERE user_id = $1 AND product = 'MIS' AND net_qty <> 0`, [userId]);
    let misMargin = 0;
    let mtm = 0;
    for (const p of mis) {
      const net = num(p.net_qty);
      const avg = num(p.avg_price);
      misMargin += Math.abs(net) * avg * MIS_MARGIN_RATE;
      const q = this.hub.peek(makeKey(p.exchange, p.symbol));
      if (q) mtm += unrealizedPnl(net, avg, q.ltp);
    }
    return round2(cash - num(b.blocked) - misMargin + Math.min(0, mtm));
  }

  async getFunds(userId: string): Promise<Funds> {
    const now = this.clock.now();
    const session = currentOrLastSessionDate(now);
    const [acct] = await this.db.q(`SELECT cash, opening_balance FROM accounts WHERE user_id = $1`, [userId]);
    if (!acct) throw new EngineError(404, 'Account not found');
    const [b] = await this.db.q(`SELECT COALESCE(SUM(blocked),0) AS blocked FROM orders WHERE user_id = $1 AND status IN ('OPEN','TRIGGER_PENDING','AMO')`, [userId]);
    const mis = await this.db.q(`SELECT symbol, exchange, net_qty, avg_price FROM positions WHERE user_id = $1 AND product = 'MIS' AND net_qty <> 0`, [userId]);
    const holdings = await this.db.q(`SELECT symbol, exchange, qty, avg_price FROM holdings WHERE user_id = $1 AND qty > 0`, [userId]);
    const [agg] = await this.db.q(
      `SELECT COALESCE(SUM(realized),0) AS realized, COALESCE(SUM(charges),0) AS charges FROM trades WHERE user_id = $1 AND session_date = $2::date`,
      [userId, session],
    );
    const keys = [...mis.map((p: any) => makeKey(p.exchange, p.symbol)), ...holdings.map((h: any) => makeKey('NSE', h.symbol))];
    const quotes = new Map((await this.hub.getMany(keys, 10_000)).map((q) => [q.key, q]));
    let misMargin = 0;
    let mtm = 0;
    for (const p of mis) {
      const net = num(p.net_qty);
      const avg = num(p.avg_price);
      misMargin += Math.abs(net) * avg * MIS_MARGIN_RATE;
      const q = quotes.get(makeKey(p.exchange, p.symbol));
      if (q) mtm += unrealizedPnl(net, avg, q.ltp);
    }
    let holdingsValue = 0;
    let invested = 0;
    for (const h of holdings) {
      const qty = num(h.qty);
      const avg = num(h.avg_price);
      invested += qty * avg;
      holdingsValue += qty * (quotes.get(makeKey('NSE', h.symbol))?.ltp ?? avg);
    }
    const cash = num(acct.cash);
    const blocked = num(b.blocked);
    return {
      openingBalance: num(acct.opening_balance),
      cash,
      blockedForOrders: round2(blocked),
      intradayMargin: round2(misMargin),
      intradayMtm: round2(mtm),
      usedMargin: round2(blocked + misMargin),
      available: round2(cash - blocked - misMargin + Math.min(0, mtm)),
      realizedToday: round2(num(agg.realized)),
      chargesToday: round2(num(agg.charges)),
      holdingsValue: round2(holdingsValue),
      investedValue: round2(invested),
    };
  }

  // ───────────────────────── validation ─────────────────────────

  /** Exchange/RMS-style checks. Returns a rejection reason (order is stored as REJECTED) or null. */
  private async rmsCheck(
    t: Queryable,
    userId: string,
    cash: number,
    o: PlaceOrderInput,
    quote: Quote,
    sessionDate: string,
    isLive: boolean,
    excludeOrderId?: string,
  ): Promise<{ reason: string | null; blocked: number }> {
    const now = this.clock.now();
    const today = istParts(now).date;
    if (o.product === 'MIS' && sessionDate === today && isMisCutoffPassed(now)) {
      return { reason: 'Intraday (MIS) orders are blocked after 3:20 PM. Use CNC for delivery.', blocked: 0 };
    }
    const bandRef = isLive ? quote.prevClose || quote.ltp : quote.ltp;
    if ((o.orderType === 'LIMIT' || o.orderType === 'SL') && outsideBand(o.price, bandRef)) {
      return { reason: `Price ₹${formatINR(o.price)} is outside the allowed price band (±20% of ₹${formatINR(bandRef)}).`, blocked: 0 };
    }
    if (o.orderType === 'SL' || o.orderType === 'SL-M') {
      if (outsideBand(o.triggerPrice, bandRef)) return { reason: 'Trigger price is outside the allowed price band.', blocked: 0 };
      const err = stopTriggerError(o.side, o.triggerPrice, quote.ltp);
      if (err) return { reason: err, blocked: 0 };
    }

    if (o.product === 'CNC' && o.side === 'SELL') {
      const [h] = await t.q(`SELECT qty FROM holdings WHERE user_id = $1 AND symbol = $2`, [userId, o.symbol]);
      const [r] = await t.q(
        `SELECT COALESCE(SUM(qty - filled_qty),0) AS reserved FROM orders
         WHERE user_id = $1 AND symbol = $2 AND product = 'CNC' AND side = 'SELL' AND status IN ('OPEN','TRIGGER_PENDING','AMO')
           AND ($3::bigint IS NULL OR id <> $3::bigint)`,
        [userId, o.symbol, excludeOrderId ?? null],
      );
      const sellable = num(h?.qty) - num(r.reserved);
      if (num(h?.qty) <= 0) return { reason: `You don't hold ${o.symbol}. Use MIS (intraday) to short sell.`, blocked: 0 };
      if (o.qty > sellable)
        return { reason: `Insufficient holdings: you can sell up to ${Math.max(0, sellable)} shares of ${o.symbol}.`, blocked: 0 };
    }

    let existingMisNet = 0;
    if (o.product === 'MIS') {
      const [p] = await t.q(
        `SELECT net_qty FROM positions WHERE user_id = $1 AND symbol = $2 AND exchange = $3 AND product = 'MIS' AND trade_date = $4::date`,
        [userId, o.symbol, o.exchange, sessionDate],
      );
      existingMisNet = num(p?.net_qty);
    }
    const blocked = requiredMargin({ ...o, ltp: quote.ltp, existingMisNet });
    if (blocked > 0) {
      const available = await this.availableInTx(t, userId, cash, excludeOrderId);
      if (blocked > available) {
        return { reason: `Insufficient funds. Required margin ₹${formatINR(blocked)}, available ₹${formatINR(Math.max(0, available))}.`, blocked: 0 };
      }
    }
    return { reason: null, blocked };
  }

  // ───────────────────────── order entry ─────────────────────────

  async placeOrder(userId: string, raw: unknown, opts: PlaceOpts = {}): Promise<{ order: Order; duplicate: boolean }> {
    const parsed = placeOrderSchema.safeParse(raw);
    if (!parsed.success) throw new EngineError(400, parsed.error.issues[0]?.message ?? 'Invalid order');
    const input = parsed.data;
    const key = makeKey(input.exchange, input.symbol);
    // Network I/O happens BEFORE the transaction: never hold row locks while waiting on the internet.
    const quote = await this.getQuoteOrThrow(key);
    const now = this.clock.now();
    const isLive = marketPhase(now) === 'OPEN';
    const sessionDate = sessionDateFor(now);
    const out: Outbox = [];

    const result = await this.db.tx(async (t) => {
      const acct = await lockAccount(t, userId);
      if (opts.idempotencyKey) {
        const [dup] = await t.q(`SELECT ${ORDER_COLS} FROM orders WHERE user_id = $1 AND idempotency_key = $2`, [userId, opts.idempotencyKey]);
        if (dup) return { order: mapOrder(dup), duplicate: true };
      }
      const { reason, blocked } = await this.rmsCheck(t, userId, acct.cash, input, quote, sessionDate, isLive);
      const isStop = input.orderType === 'SL' || input.orderType === 'SL-M';
      const status: OrderStatus = reason ? 'REJECTED' : !isLive ? 'AMO' : isStop ? 'TRIGGER_PENDING' : 'OPEN';
      const [row] = await t.q(
        `INSERT INTO orders(user_id, symbol, exchange, side, order_type, product, variety, validity, qty, price, trigger_price,
                            status, blocked, status_message, tag, session_date, gtt_id, idempotency_key, placed_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::date,$17,$18,$19,$19)
         RETURNING ${ORDER_COLS}`,
        [
          userId, input.symbol, input.exchange, input.side, input.orderType, input.product, isLive ? 'regular' : 'amo',
          input.validity, input.qty, input.orderType === 'MARKET' || input.orderType === 'SL-M' ? 0 : input.price,
          isStop ? input.triggerPrice : 0, status, blocked, reason, input.tag ?? null, sessionDate, opts.gttId ?? null,
          opts.idempotencyKey ?? null, now,
        ],
      );
      let order = mapOrder(row);
      if (status === 'OPEN' || status === 'TRIGGER_PENDING') order = await this.matchInTx(t, order, quote.ltp, out);
      out.push({ userId, msg: { type: 'order', data: strip(order) } });
      return { order, duplicate: false };
    });
    if (!result.duplicate) {
      this.syncBook(result.order as DbOrder);
      this.publish(out);
      if (result.order.product === 'MIS' && result.order.status === 'COMPLETE') await this.refreshMisKeys();
    }
    return { order: strip(result.order), duplicate: result.duplicate };
  }

  /** Try to execute an order against LTP. Handles fill, SL trigger and IOC cancel. */
  private async matchInTx(t: Queryable, order: DbOrder, ltp: number, out: Outbox): Promise<DbOrder> {
    const res = evaluate(order, ltp);
    if (res.action === 'fill') return this.fillInTx(t, order, res.price, out);
    if (res.action === 'trigger') {
      const [row] = await t.q(
        `UPDATE orders SET status = 'OPEN', updated_at = $2 WHERE id = $1 RETURNING ${ORDER_COLS}`,
        [order.id, this.clock.now()],
      );
      return mapOrder(row);
    }
    if (order.validity === 'IOC' && order.status === 'OPEN') {
      return this.closeOrderInTx(t, order.id, 'CANCELLED', 'IOC order cancelled: not immediately executable');
    }
    return order;
  }

  private async closeOrderInTx(t: Queryable, orderId: string, status: OrderStatus, message: string): Promise<DbOrder> {
    const [row] = await t.q(
      `UPDATE orders SET status = $2, status_message = $3, blocked = 0, updated_at = $4 WHERE id = $1 RETURNING ${ORDER_COLS}`,
      [orderId, status, message, this.clock.now()],
    );
    return mapOrder(row);
  }

  /** Execute a full fill: cash, holdings, positions, trade, ledger. Caller holds the account lock. */
  private async fillInTx(
    t: Queryable,
    order: DbOrder,
    price: number,
    out: Outbox,
    opts: { tradeDate?: string; skipFundsCheck?: boolean } = {},
  ): Promise<DbOrder> {
    const now = this.clock.now();
    const tradeDate = opts.tradeDate ?? istParts(now).date;
    const { userId, symbol, exchange, side, product, qty } = order;
    price = round2(price);
    const value = round2(qty * price);
    const ch = calculateCharges({ side, product, exchange, qty, price });
    const verb = side === 'BUY' ? 'Bought' : 'Sold';
    const label = `${verb} ${qty} ${symbol} @ ₹${formatINR(price)} (${product}, ${exchange})`;
    let realized = 0;

    if (product === 'CNC') {
      const [h] = await t.q(`SELECT qty, avg_price, t1_qty, t1_date::text AS t1_date FROM holdings WHERE user_id = $1 AND symbol = $2`, [userId, symbol]);
      const hQty = num(h?.qty);
      const hAvg = num(h?.avg_price);
      if (side === 'BUY') {
        if (!opts.skipFundsCheck) {
          const [acct] = await t.q(`SELECT cash FROM accounts WHERE user_id = $1`, [userId]);
          const avail = (await this.availableInTx(t, userId, num(acct.cash), order.id));
          if (value + ch.total > avail + 0.005) {
            return this.closeOrderInTx(t, order.id, 'REJECTED', `Insufficient funds at execution. Needed ₹${formatINR(value + ch.total)}.`);
          }
        }
        const newQty = hQty + qty;
        const newAvg = round4((hQty * hAvg + qty * price) / newQty);
        const t1 = h?.t1_date === tradeDate ? num(h.t1_qty) + qty : qty;
        await t.q(
          `INSERT INTO holdings(user_id, symbol, exchange, qty, avg_price, t1_qty, t1_date) VALUES ($1,$2,$3,$4,$5,$6,$7::date)
           ON CONFLICT (user_id, symbol) DO UPDATE SET qty = $4, avg_price = $5, t1_qty = $6, t1_date = $7::date, exchange = $3`,
          [userId, symbol, exchange, newQty, newAvg, t1, tradeDate],
        );
        await postLedger(t, userId, -value, 'TRADE', label, order.id);
      } else {
        if (hQty < qty) return this.closeOrderInTx(t, order.id, 'REJECTED', `Insufficient holdings of ${symbol} at execution.`);
        realized = round2(qty * (price - hAvg));
        const newQty = hQty - qty;
        await t.q(
          `UPDATE holdings SET qty = $3, t1_qty = LEAST(t1_qty, $3), realized = realized + $4, avg_price = CASE WHEN $3 = 0 THEN 0 ELSE avg_price END
           WHERE user_id = $1 AND symbol = $2`,
          [userId, symbol, newQty, realized],
        );
        await postLedger(t, userId, value, 'TRADE', label, order.id);
      }
    }

    // Day position (both products) — drives the Positions screen and MIS margin.
    const [p] = await t.q(
      `SELECT net_qty, avg_price FROM positions WHERE user_id = $1 AND symbol = $2 AND exchange = $3 AND product = $4 AND trade_date = $5::date`,
      [userId, symbol, exchange, product, tradeDate],
    );
    const eff = applyTrade({ netQty: num(p?.net_qty), avgPrice: num(p?.avg_price) }, side, qty, price);
    const buyQ = side === 'BUY' ? qty : 0;
    const sellQ = side === 'SELL' ? qty : 0;
    await t.q(
      `INSERT INTO positions(user_id, symbol, exchange, product, trade_date, net_qty, avg_price, buy_qty, buy_value, sell_qty, sell_value, realized)
       VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (user_id, symbol, exchange, product, trade_date) DO UPDATE SET
         net_qty = $6, avg_price = $7,
         buy_qty = positions.buy_qty + $8, buy_value = positions.buy_value + $9,
         sell_qty = positions.sell_qty + $10, sell_value = positions.sell_value + $11,
         realized = positions.realized + $12`,
      [userId, symbol, exchange, product, tradeDate, eff.netQty, eff.avgPrice, buyQ, buyQ ? value : 0, sellQ, sellQ ? value : 0, eff.realized],
    );
    if (product === 'MIS') {
      realized = eff.realized;
      if (realized !== 0) await postLedger(t, userId, realized, 'PNL', `Intraday P&L: ${label}`, order.id);
    }
    if (ch.total > 0) await postLedger(t, userId, -ch.total, 'CHARGES', `Charges: ${label}`, order.id);

    const [orow] = await t.q(
      `UPDATE orders SET status = 'COMPLETE', filled_qty = qty, avg_price = $2, blocked = 0, status_message = NULL, updated_at = $3
       WHERE id = $1 RETURNING ${ORDER_COLS}`,
      [order.id, price, now],
    );
    const [trow] = await t.q(
      `INSERT INTO trades(order_id, user_id, symbol, exchange, side, product, qty, price, charges, realized, session_date, executed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12) RETURNING *`,
      [order.id, userId, symbol, exchange, side, product, qty, price, ch.total, realized, tradeDate, now],
    );
    out.push({ userId, msg: { type: 'trade', data: mapTrade(trow) } }, { userId, msg: { type: 'portfolio' } });
    return mapOrder(orow);
  }

  async modifyOrder(userId: string, orderId: string, changes: ModifyOrderInput): Promise<Order> {
    const [cur] = await this.db.q(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 AND user_id = $2`, [orderId, userId]);
    if (!cur) throw new EngineError(404, 'Order not found');
    const existing = mapOrder(cur);
    const quote = await this.getQuoteOrThrow(makeKey(existing.exchange, existing.symbol));
    const now = this.clock.now();
    const isLive = marketPhase(now) === 'OPEN';
    const out: Outbox = [];

    const order = await this.db.tx(async (t) => {
      const acct = await lockAccount(t, userId);
      const [row] = await t.q(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`, [orderId, userId]);
      const o = mapOrder(row);
      if (!OPEN_STATUSES.includes(o.status)) throw new EngineError(409, `Order is already ${o.status} and can't be modified`);
      const merged = placeOrderSchema.safeParse({
        symbol: o.symbol,
        exchange: o.exchange,
        side: o.side,
        product: o.product,
        validity: o.validity,
        orderType: changes.orderType ?? o.orderType,
        qty: changes.qty ?? o.qty,
        price: changes.price ?? o.price,
        triggerPrice: changes.triggerPrice ?? o.triggerPrice,
      });
      if (!merged.success) throw new EngineError(400, merged.error.issues[0]?.message ?? 'Invalid modification');
      const m = merged.data;
      const { reason, blocked } = await this.rmsCheck(t, userId, acct.cash, m, quote, o.sessionDate, isLive, o.id);
      if (reason) throw new EngineError(400, reason);
      const isStop = m.orderType === 'SL' || m.orderType === 'SL-M';
      const status: OrderStatus = o.status === 'AMO' ? 'AMO' : isStop ? 'TRIGGER_PENDING' : 'OPEN';
      const [u] = await t.q(
        `UPDATE orders SET order_type = $2, qty = $3, price = $4, trigger_price = $5, status = $6, blocked = $7, updated_at = $8
         WHERE id = $1 RETURNING ${ORDER_COLS}`,
        [o.id, m.orderType, m.qty, m.orderType === 'MARKET' || m.orderType === 'SL-M' ? 0 : m.price, isStop ? m.triggerPrice : 0, status, blocked, now],
      );
      let updated = mapOrder(u);
      if (isLive && (status === 'OPEN' || status === 'TRIGGER_PENDING')) updated = await this.matchInTx(t, updated, quote.ltp, out);
      out.push({ userId, msg: { type: 'order', data: strip(updated) } });
      return updated;
    });
    this.syncBook(order);
    this.publish(out);
    return strip(order);
  }

  async cancelOrder(userId: string, orderId: string): Promise<Order> {
    const order = await this.db.tx(async (t) => {
      await lockAccount(t, userId);
      const [row] = await t.q(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`, [orderId, userId]);
      if (!row) throw new EngineError(404, 'Order not found');
      const o = mapOrder(row);
      if (!OPEN_STATUSES.includes(o.status)) throw new EngineError(409, `Order is already ${o.status}`);
      return this.closeOrderInTx(t, o.id, 'CANCELLED', 'Cancelled by user');
    });
    this.syncBook(order);
    this.publish([{ userId, msg: { type: 'order', data: strip(order) } }, { userId, msg: { type: 'portfolio' } }]);
    return strip(order);
  }

  /** Close a day position with a market order (the "Exit" button). */
  async exitPosition(userId: string, symbol: string, exchange: 'NSE' | 'BSE', product: 'CNC' | 'MIS') {
    const session = currentOrLastSessionDate(this.clock.now());
    const [p] = await this.db.q(
      `SELECT net_qty FROM positions WHERE user_id = $1 AND symbol = $2 AND exchange = $3 AND product = $4 AND trade_date = $5::date`,
      [userId, symbol, exchange, product, session],
    );
    const net = num(p?.net_qty);
    if (net === 0) throw new EngineError(400, 'No open position to exit');
    if (product === 'CNC' && net < 0) throw new EngineError(400, 'Delivery sells are settled from holdings and cannot be reversed here');
    return this.placeOrder(userId, {
      symbol,
      exchange,
      product,
      side: net > 0 ? 'SELL' : 'BUY',
      orderType: 'MARKET',
      qty: Math.abs(net),
    });
  }

  // ───────────────────────── live matching ─────────────────────────

  async onQuotes(quotes: Quote[]) {
    if (marketPhase(this.clock.now()) !== 'OPEN') return;
    const tasks: Promise<unknown>[] = [];
    for (const q of quotes) {
      const orders = this.book.get(q.key);
      if (orders) {
        for (const o of orders.values()) {
          if (evaluate(o, q.ltp).action !== 'none') tasks.push(this.processOrder(o, q.ltp));
        }
      }
      const gtts = this.gttBook.get(q.key);
      if (gtts) {
        for (const g of gtts.values()) {
          const leg = gttTriggeredLeg(g.type, g.legs, g.lastPriceAtCreation, q.ltp);
          if (leg >= 0) tasks.push(this.triggerGtt(g, leg));
        }
      }
    }
    await Promise.allSettled(tasks);
  }

  private async processOrder(snapshot: DbOrder, ltp: number) {
    if (this.processing.has(snapshot.id)) return;
    this.processing.add(snapshot.id);
    const out: Outbox = [];
    try {
      const order = await this.db.tx(async (t) => {
        await lockAccount(t, snapshot.userId);
        const [row] = await t.q(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 FOR UPDATE`, [snapshot.id]);
        const o = mapOrder(row);
        if (o.status !== 'OPEN' && o.status !== 'TRIGGER_PENDING') return o; // someone else got there first
        const res = await this.matchInTx(t, o, ltp, out);
        if (res.status !== o.status) out.push({ userId: o.userId, msg: { type: 'order', data: strip(res) } });
        return res;
      });
      this.syncBook(order);
      this.publish(out);
      if (order.product === 'MIS') await this.refreshMisKeys();
    } catch (err) {
      console.error('[engine] processOrder', snapshot.id, err);
    } finally {
      this.processing.delete(snapshot.id);
    }
  }

  // ───────────────────────── GTT ─────────────────────────

  async createGtt(userId: string, raw: unknown): Promise<Gtt> {
    const parsed = createGttSchema.safeParse(raw);
    if (!parsed.success) throw new EngineError(400, parsed.error.issues[0]?.message ?? 'Invalid GTT');
    const g: CreateGttInput = parsed.data;
    const quote = await this.getQuoteOrThrow(makeKey(g.exchange, g.symbol));
    const ltp = quote.ltp;
    for (const l of g.legs) {
      if (Math.abs(l.triggerPrice - ltp) / ltp < 0.0025) throw new EngineError(400, 'Trigger price must be at least 0.25% away from the last traded price');
      if (outsideBand(l.price, l.triggerPrice)) throw new EngineError(400, 'Limit price must be within 20% of its trigger price');
    }
    if (g.type === 'oco') {
      const above = g.legs.filter((l) => l.triggerPrice > ltp).length;
      if (above !== 1) throw new EngineError(400, 'OCO needs one trigger above (target) and one below (stop-loss) the current price');
    }
    const [{ c }] = await this.db.q(`SELECT COUNT(*)::int AS c FROM gtts WHERE user_id = $1 AND status = 'ACTIVE'`, [userId]);
    if (num(c) >= MAX_ACTIVE_GTT) throw new EngineError(400, `You can have at most ${MAX_ACTIVE_GTT} active GTTs`);
    const now = this.clock.now();
    const [row] = await this.db.q(
      `INSERT INTO gtts(user_id, symbol, exchange, type, status, last_price, legs, created_at, updated_at, expires_at)
       VALUES ($1,$2,$3,$4,'ACTIVE',$5,$6::jsonb,$7,$7,$8) RETURNING *`,
      [userId, g.symbol, g.exchange, g.type, ltp, JSON.stringify(g.legs), now, new Date(now.getTime() + 365 * 86_400_000)],
    );
    const gtt = mapGtt(row);
    this.syncGtt(gtt);
    this.publish([{ userId, msg: { type: 'gtt', data: gtt } }]);
    return gtt;
  }

  async listGtts(userId: string): Promise<Gtt[]> {
    const rows = await this.db.q(`SELECT * FROM gtts WHERE user_id = $1 ORDER BY id DESC LIMIT 200`, [userId]);
    return rows.map(mapGtt);
  }

  async deleteGtt(userId: string, id: string): Promise<Gtt> {
    const [row] = await this.db.q(
      `UPDATE gtts SET status = 'CANCELLED', updated_at = $3 WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE' RETURNING *`,
      [id, userId, this.clock.now()],
    );
    if (!row) throw new EngineError(404, 'Active GTT not found');
    const gtt = mapGtt(row);
    this.syncGtt(gtt);
    this.publish([{ userId, msg: { type: 'gtt', data: gtt } }]);
    return gtt;
  }

  private async triggerGtt(g: Gtt & { userId: string }, leg: number) {
    if (this.processing.has(`gtt:${g.id}`)) return;
    this.processing.add(`gtt:${g.id}`);
    try {
      // Atomic claim: only one tick can flip ACTIVE -> TRIGGERED.
      const [row] = await this.db.q(
        `UPDATE gtts SET status = 'TRIGGERED', triggered_leg = $2, updated_at = $3 WHERE id = $1 AND status = 'ACTIVE' RETURNING *`,
        [g.id, leg, this.clock.now()],
      );
      if (!row) return;
      this.syncGtt(mapGtt(row));
      const l = g.legs[leg];
      let orderId: string | null = null;
      try {
        const { order } = await this.placeOrder(
          g.userId,
          { symbol: g.symbol, exchange: g.exchange, side: l.side, orderType: 'LIMIT', product: 'CNC', qty: l.qty, price: l.price, tag: 'GTT' },
          { gttId: g.id },
        );
        orderId = order.id;
      } catch (err) {
        console.error('[gtt] order placement failed', g.id, err);
      }
      const [u] = await this.db.q(`UPDATE gtts SET order_id = $2 WHERE id = $1 RETURNING *`, [g.id, orderId]);
      this.publish([{ userId: g.userId, msg: { type: 'gtt', data: mapGtt(u) } }]);
    } finally {
      this.processing.delete(`gtt:${g.id}`);
    }
  }

  // ───────────────────────── scheduled jobs ─────────────────────────

  /**
   * All jobs are state-driven and idempotent: they look at what *should* be
   * true for the current time and fix anything that isn't. Running them twice
   * is harmless, and after downtime (e.g. a sleeping free-tier server) the
   * first tick catches up on everything that was missed.
   */
  async runScheduledJobs() {
    const now = this.clock.now();
    const { date: today, minutes } = istParts(now);
    const phase = marketPhase(now);
    if (phase === 'OPEN') await this.activateAmos(today);
    await this.squareOffIntraday(now);
    await this.expireOrders(today, minutes);
    await this.db.q(`UPDATE gtts SET status = 'EXPIRED', updated_at = $1 WHERE status = 'ACTIVE' AND expires_at < $1`, [now]);
  }

  private async activateAmos(today: string) {
    const rows = await this.db.q(`SELECT ${ORDER_COLS} FROM orders WHERE status = 'AMO' AND session_date <= $1::date ORDER BY id`, [today]);
    for (const r of rows) {
      const snap = mapOrder(r);
      const quote = await this.hub.get(makeKey(snap.exchange, snap.symbol), 2_000);
      if (!quote) continue; // retry next tick
      const out: Outbox = [];
      const order = await this.db.tx(async (t) => {
        await lockAccount(t, snap.userId);
        const [row] = await t.q(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 FOR UPDATE`, [snap.id]);
        const o = mapOrder(row);
        if (o.status !== 'AMO') return o;
        const isStop = o.orderType === 'SL' || o.orderType === 'SL-M';
        const [u] = await t.q(
          `UPDATE orders SET status = $2, updated_at = $3 WHERE id = $1 RETURNING ${ORDER_COLS}`,
          [o.id, isStop ? 'TRIGGER_PENDING' : 'OPEN', this.clock.now()],
        );
        const res = await this.matchInTx(t, mapOrder(u), quote.ltp, out);
        out.push({ userId: o.userId, msg: { type: 'order', data: strip(res) } });
        return res;
      });
      this.syncBook(order);
      this.publish(out);
    }
  }

  private async squareOffIntraday(now: Date) {
    const { date: today } = istParts(now);
    const pastCutoff = isMisCutoffPassed(now);
    // 1) cancel pending intraday orders that can no longer be honoured
    const pending = await this.db.q(
      `SELECT ${ORDER_COLS} FROM orders WHERE product = 'MIS' AND status IN ('OPEN','TRIGGER_PENDING','AMO')
       AND (session_date < $1::date OR (session_date = $1::date AND $2::boolean))`,
      [today, pastCutoff],
    );
    for (const r of pending) {
      const o = mapOrder(r);
      const done = await this.db.tx(async (t) => {
        await lockAccount(t, o.userId);
        const [row] = await t.q(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [o.id]);
        if (!OPEN_STATUSES.includes(row.status)) return null;
        return this.closeOrderInTx(t, o.id, 'CANCELLED', 'Cancelled by intraday auto square-off (3:20 PM)');
      });
      if (done) {
        this.syncBook(done);
        this.publish([{ userId: o.userId, msg: { type: 'order', data: strip(done) } }]);
      }
    }
    // 2) close open intraday positions
    const open = await this.db.q(
      `SELECT user_id::text, symbol, exchange, trade_date::text AS trade_date, net_qty FROM positions
       WHERE product = 'MIS' AND net_qty <> 0 AND (trade_date < $1::date OR (trade_date = $1::date AND $2::boolean))`,
      [today, pastCutoff],
    );
    if (open.length === 0) return;
    const sessionStartedToday = isTradingDay(today) && istParts(now).minutes >= SESSION.open;
    for (const p of open) {
      const key = makeKey(p.exchange, p.symbol);
      const quote = await this.hub.get(key, 10_000);
      if (!quote) continue;
      const tradeDate: string = p.trade_date;
      // A stale position from an earlier day is closed at that day's close
      // (prevClose once today's session has started, otherwise the last price).
      const price = tradeDate < today && sessionStartedToday ? quote.prevClose || quote.ltp : quote.ltp;
      await this.forceClose(p.user_id, p.symbol, p.exchange, tradeDate, num(p.net_qty), price);
    }
    await this.refreshMisKeys();
  }

  private async forceClose(userId: string, symbol: string, exchange: 'NSE' | 'BSE', tradeDate: string, expectedNet: number, price: number) {
    const out: Outbox = [];
    const now = this.clock.now();
    await this.db.tx(async (t) => {
      await lockAccount(t, userId);
      const [p] = await t.q(
        `SELECT net_qty FROM positions WHERE user_id = $1 AND symbol = $2 AND exchange = $3 AND product = 'MIS' AND trade_date = $4::date FOR UPDATE`,
        [userId, symbol, exchange, tradeDate],
      );
      const net = num(p?.net_qty);
      if (net === 0 || Math.sign(net) !== Math.sign(expectedNet)) return;
      const [row] = await t.q(
        `INSERT INTO orders(user_id, symbol, exchange, side, order_type, product, variety, validity, qty, status, tag, session_date, placed_at, updated_at, status_message)
         VALUES ($1,$2,$3,$4,'MARKET','MIS','regular','DAY',$5,'OPEN','AUTO_SQOFF',$6::date,$7,$7,'Auto square-off') RETURNING ${ORDER_COLS}`,
        [userId, symbol, exchange, net > 0 ? 'SELL' : 'BUY', Math.abs(net), tradeDate, now],
      );
      const filled = await this.fillInTx(t, mapOrder(row), price, out, { tradeDate, skipFundsCheck: true });
      await postLedger(t, userId, -RATES.autoSquareOffFee, 'CHARGES', `Auto square-off charge: ${symbol} (₹50 + GST)`, filled.id);
      out.push({ userId, msg: { type: 'order', data: strip(filled) } });
      out.push({ userId, msg: { type: 'notice', level: 'warn', message: `${symbol} intraday position auto squared-off at ₹${formatINR(price)}` } });
    });
    this.publish(out);
  }

  private async expireOrders(today: string, minutes: number) {
    const afterClose = minutes >= SESSION.close;
    const rows = await this.db.q(
      `SELECT ${ORDER_COLS} FROM orders WHERE status IN ('OPEN','TRIGGER_PENDING','AMO')
       AND (session_date < $1::date OR (session_date = $1::date AND $2::boolean))`,
      [today, afterClose],
    );
    for (const r of rows) {
      const o = mapOrder(r);
      const done = await this.db.tx(async (t) => {
        await lockAccount(t, o.userId);
        const [row] = await t.q(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [o.id]);
        if (!OPEN_STATUSES.includes(row.status)) return null;
        return this.closeOrderInTx(t, o.id, 'CANCELLED', 'Order expired at end of trading day');
      });
      if (done) {
        this.syncBook(done);
        this.publish([{ userId: o.userId, msg: { type: 'order', data: strip(done) } }, { userId: o.userId, msg: { type: 'portfolio' } }]);
      }
    }
  }

  // ───────────────────────── reads ─────────────────────────

  async listOrders(userId: string, scope: 'today' | 'all' = 'today'): Promise<Order[]> {
    const session = currentOrLastSessionDate(this.clock.now());
    const rows =
      scope === 'all'
        ? await this.db.q(`SELECT ${ORDER_COLS} FROM orders WHERE user_id = $1 ORDER BY id DESC LIMIT 500`, [userId])
        : await this.db.q(
            `SELECT ${ORDER_COLS} FROM orders WHERE user_id = $1 AND (session_date >= $2::date OR status IN ('OPEN','TRIGGER_PENDING','AMO')) ORDER BY id DESC LIMIT 500`,
            [userId, session],
          );
    return rows.map((r) => strip(mapOrder(r)));
  }

  async listTrades(userId: string): Promise<Trade[]> {
    const rows = await this.db.q(`SELECT * FROM trades WHERE user_id = $1 ORDER BY id DESC LIMIT 500`, [userId]);
    return rows.map(mapTrade);
  }

  async listPositions(userId: string): Promise<Position[]> {
    const session = currentOrLastSessionDate(this.clock.now());
    const rows = await this.db.q(
      `SELECT symbol, exchange, product, trade_date::text AS trade_date, net_qty, avg_price, buy_qty, buy_value, sell_qty, sell_value, realized
       FROM positions WHERE user_id = $1 AND (trade_date = $2::date OR (product = 'MIS' AND net_qty <> 0))
       ORDER BY 4 DESC, symbol`,
      [userId, session],
    );
    return rows.map(mapPosition);
  }

  async listHoldings(userId: string): Promise<Holding[]> {
    const session = currentOrLastSessionDate(this.clock.now());
    const rows = await this.db.q(`SELECT symbol, exchange, qty, avg_price, t1_qty, t1_date::text AS t1_date, realized FROM holdings WHERE user_id = $1 AND qty > 0 ORDER BY symbol`, [userId]);
    return rows.map((r) => mapHolding(r, session));
  }

  async listLedger(userId: string) {
    const rows = await this.db.q(`SELECT * FROM ledger WHERE user_id = $1 ORDER BY id DESC LIMIT 500`, [userId]);
    return rows.map(mapLedger);
  }
}
