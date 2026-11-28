import type { Gtt, Holding, LedgerEntry, Order, Position, Trade } from '@dl/shared';
import { dateStr, iso, num, str, type Queryable } from '../db/index.ts';

// Row <-> domain mapping lives here so SQL column names never leak upward.

export const ORDER_COLS = `id::text, user_id::text, symbol, exchange, side, order_type, product, variety, validity, qty, price, trigger_price,
  status, filled_qty, avg_price, blocked, status_message, tag, session_date::text AS session_date, gtt_id::text, placed_at, updated_at`;

export function mapOrder(r: any): Order & { userId: string } {
  return {
    id: str(r.id),
    userId: str(r.user_id),
    symbol: r.symbol,
    exchange: r.exchange,
    side: r.side,
    orderType: r.order_type,
    product: r.product,
    variety: r.variety,
    validity: r.validity,
    qty: num(r.qty),
    price: num(r.price),
    triggerPrice: num(r.trigger_price),
    status: r.status,
    filledQty: num(r.filled_qty),
    avgPrice: num(r.avg_price),
    blocked: num(r.blocked),
    statusMessage: r.status_message ?? null,
    tag: r.tag ?? null,
    sessionDate: dateStr(r.session_date),
    gttId: r.gtt_id ? str(r.gtt_id) : null,
    placedAt: iso(r.placed_at),
    updatedAt: iso(r.updated_at),
  };
}

export function mapTrade(r: any): Trade {
  return {
    id: str(r.id),
    orderId: str(r.order_id),
    symbol: r.symbol,
    exchange: r.exchange,
    side: r.side,
    product: r.product,
    qty: num(r.qty),
    price: num(r.price),
    charges: num(r.charges),
    executedAt: iso(r.executed_at),
  };
}

export function mapPosition(r: any): Position {
  return {
    symbol: r.symbol,
    exchange: r.exchange,
    product: r.product,
    tradeDate: dateStr(r.trade_date),
    netQty: num(r.net_qty),
    avgPrice: num(r.avg_price),
    buyQty: num(r.buy_qty),
    buyValue: num(r.buy_value),
    sellQty: num(r.sell_qty),
    sellValue: num(r.sell_value),
    realized: num(r.realized),
  };
}

export function mapHolding(r: any, sessionDate: string): Holding {
  const t1Date = r.t1_date ? dateStr(r.t1_date) : null;
  return {
    symbol: r.symbol,
    exchange: r.exchange,
    qty: num(r.qty),
    avgPrice: num(r.avg_price),
    t1Qty: t1Date === sessionDate ? Math.min(num(r.t1_qty), num(r.qty)) : 0,
    realized: num(r.realized),
  };
}

export function mapLedger(r: any): LedgerEntry {
  return {
    id: str(r.id),
    amount: num(r.amount),
    balanceAfter: num(r.balance_after),
    kind: r.kind,
    description: r.description,
    createdAt: iso(r.created_at),
  };
}

export function mapGtt(r: any): Gtt & { userId: string } {
  const legs = typeof r.legs === 'string' ? JSON.parse(r.legs) : r.legs;
  return {
    id: str(r.id),
    userId: str(r.user_id),
    symbol: r.symbol,
    exchange: r.exchange,
    type: r.type,
    status: r.status,
    lastPriceAtCreation: num(r.last_price),
    legs,
    triggeredLeg: r.triggered_leg === null || r.triggered_leg === undefined ? null : num(r.triggered_leg),
    orderId: r.order_id ? str(r.order_id) : null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    expiresAt: iso(r.expires_at),
  };
}

/** Lock the user's account row. Every money-moving transaction starts here,
 *  which serialises all writes for one user and makes double-spends impossible. */
export async function lockAccount(t: Queryable, userId: string): Promise<{ cash: number; openingBalance: number }> {
  const rows = await t.q(`SELECT cash, opening_balance FROM accounts WHERE user_id = $1 FOR UPDATE`, [userId]);
  if (!rows[0]) throw new Error('Account not found');
  return { cash: num(rows[0].cash), openingBalance: num(rows[0].opening_balance) };
}

export async function postLedger(
  t: Queryable,
  userId: string,
  amount: number,
  kind: string,
  description: string,
  refId: string | null,
): Promise<number> {
  const rows = await t.q(
    `UPDATE accounts SET cash = cash + $2, updated_at = now() WHERE user_id = $1 RETURNING cash`,
    [userId, amount],
  );
  const balance = num(rows[0].cash);
  await t.q(
    `INSERT INTO ledger(user_id, amount, balance_after, kind, description, ref_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [userId, amount, balance, kind, description, refId],
  );
  return balance;
}
