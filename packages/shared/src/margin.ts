import type { Exchange, OrderType, Product, Side } from './types.ts';
import { calculateCharges } from './charges.ts';
import { round2 } from './money.ts';

export const MIS_LEVERAGE = 5; // intraday: 20% margin
export const MIS_MARGIN_RATE = 1 / MIS_LEVERAGE;
/** Buffer for stop-market buys whose fill price is unknown until trigger. */
export const SLM_BUFFER = 1.03;

export interface MarginInput {
  side: Side;
  product: Product;
  orderType: OrderType;
  exchange: Exchange;
  qty: number;
  price: number; // limit price (LIMIT/SL)
  triggerPrice: number;
  ltp: number;
  /** existing signed MIS net qty for this instrument (exit orders need no margin) */
  existingMisNet?: number;
}

/** The price used to value an order before it executes. */
export function referencePrice(i: Pick<MarginInput, 'orderType' | 'price' | 'triggerPrice' | 'ltp' | 'side'>): number {
  switch (i.orderType) {
    case 'MARKET':
      return i.ltp;
    case 'LIMIT':
    case 'SL':
      return i.price;
    case 'SL-M':
      return i.side === 'BUY' ? Math.max(i.triggerPrice, i.ltp) * SLM_BUFFER : i.triggerPrice;
  }
}

/**
 * Funds that must be blocked when an order is placed.
 *  - CNC BUY: full value + estimated charges.
 *  - CNC SELL: nothing (shares are reserved instead).
 *  - MIS: 20% of the value of the part that opens/increases exposure.
 */
export function requiredMargin(i: MarginInput): number {
  const ref = referencePrice(i);
  if (i.product === 'CNC') {
    if (i.side === 'SELL') return 0;
    const value = i.qty * ref;
    return round2(value + calculateCharges({ side: 'BUY', product: 'CNC', exchange: i.exchange, qty: i.qty, price: ref }).total);
  }
  const existing = i.existingMisNet ?? 0;
  const signed = i.side === 'BUY' ? i.qty : -i.qty;
  let openingQty = i.qty;
  if (existing !== 0 && Math.sign(existing) !== Math.sign(signed)) {
    openingQty = Math.max(0, i.qty - Math.abs(existing));
  }
  if (openingQty === 0) return 0;
  const value = openingQty * ref;
  const charges = calculateCharges({ side: i.side, product: 'MIS', exchange: i.exchange, qty: i.qty, price: ref }).total;
  return round2(value * MIS_MARGIN_RATE + charges);
}
