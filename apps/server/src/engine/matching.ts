import type { OrderStatus, OrderType, Side, GttLeg, GttType } from '@dl/shared';

// Pure matching rules: "given this order and this last traded price, what
// happens?" No I/O, so every branch is covered by unit tests.

export interface Matchable {
  side: Side;
  orderType: OrderType;
  status: OrderStatus;
  price: number;
  triggerPrice: number;
}

export type MatchResult = { action: 'fill'; price: number } | { action: 'trigger' } | { action: 'none' };

export function evaluate(o: Matchable, ltp: number): MatchResult {
  if (!(ltp > 0)) return { action: 'none' };
  if (o.status === 'TRIGGER_PENDING') {
    const hit = o.side === 'BUY' ? ltp >= o.triggerPrice : ltp <= o.triggerPrice;
    if (!hit) return { action: 'none' };
    // SL-M becomes a market order; SL becomes a limit order at `price`.
    if (o.orderType === 'SL-M') return { action: 'fill', price: ltp };
    return limitCheck(o.side, o.price, ltp) ?? { action: 'trigger' };
  }
  if (o.status !== 'OPEN') return { action: 'none' };
  if (o.orderType === 'MARKET' || o.orderType === 'SL-M') return { action: 'fill', price: ltp };
  return limitCheck(o.side, o.price, ltp) ?? { action: 'none' };
}

/** A limit order is marketable when LTP is at or better than its price; it fills at LTP. */
function limitCheck(side: Side, price: number, ltp: number): MatchResult | null {
  if (side === 'BUY' && ltp <= price) return { action: 'fill', price: ltp };
  if (side === 'SELL' && ltp >= price) return { action: 'fill', price: ltp };
  return null;
}

/** Validates the trigger of a fresh stop order against the current LTP. */
export function stopTriggerError(side: Side, triggerPrice: number, ltp: number): string | null {
  if (side === 'BUY' && triggerPrice <= ltp) return 'Trigger price for a stop-loss buy must be above the last traded price';
  if (side === 'SELL' && triggerPrice >= ltp) return 'Trigger price for a stop-loss sell must be below the last traded price';
  return null;
}

/** Price band check (approximation of exchange circuit limits). */
export const PRICE_BAND = 0.2;
export function outsideBand(price: number, reference: number): boolean {
  if (!(reference > 0) || !(price > 0)) return false;
  return price > reference * (1 + PRICE_BAND) || price < reference * (1 - PRICE_BAND);
}

/**
 * GTT trigger rule. Each leg triggers when price crosses its trigger in the
 * direction away from the price at creation. Returns the leg index or -1.
 */
export function gttTriggeredLeg(type: GttType, legs: GttLeg[], lastPriceAtCreation: number, ltp: number): number {
  if (!(ltp > 0)) return -1;
  if (type === 'single') {
    const l = legs[0];
    const up = l.triggerPrice >= lastPriceAtCreation;
    return (up ? ltp >= l.triggerPrice : ltp <= l.triggerPrice) ? 0 : -1;
  }
  // OCO: one leg above (target), one below (stop-loss).
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    const up = l.triggerPrice >= lastPriceAtCreation;
    if (up ? ltp >= l.triggerPrice : ltp <= l.triggerPrice) return i;
  }
  return -1;
}
