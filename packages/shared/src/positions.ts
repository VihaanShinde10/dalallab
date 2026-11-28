import type { Side } from './types.ts';
import { round2, round4 } from './money.ts';

// Pure position accounting (average-cost method). Kept free of I/O so it can
// be exhaustively unit tested: every fill in the system goes through here.

export interface NetPosition {
  netQty: number; // signed: + long, - short
  avgPrice: number; // average price of the open quantity
}

export interface TradeEffect extends NetPosition {
  realized: number; // P&L realised by this trade
}

export function applyTrade(pos: NetPosition, side: Side, qty: number, price: number): TradeEffect {
  if (!Number.isInteger(qty) || qty <= 0) throw new Error('qty must be a positive integer');
  if (!(price > 0)) throw new Error('price must be positive');
  const signed = side === 'BUY' ? qty : -qty;
  const { netQty, avgPrice } = pos;

  // Opening or adding to a position in the same direction.
  if (netQty === 0 || Math.sign(netQty) === Math.sign(signed)) {
    const newNet = netQty + signed;
    const newAvg = (Math.abs(netQty) * avgPrice + qty * price) / Math.abs(newNet);
    return { netQty: newNet, avgPrice: round4(newAvg), realized: 0 };
  }

  // Reducing, closing or flipping.
  const closeQty = Math.min(qty, Math.abs(netQty));
  const realized = closeQty * (price - avgPrice) * Math.sign(netQty);
  const newNet = netQty + signed;
  let newAvg: number;
  if (newNet === 0) newAvg = 0;
  else if (Math.sign(newNet) !== Math.sign(netQty)) newAvg = price; // flipped: remainder opened at this price
  else newAvg = avgPrice; // partial close keeps cost basis
  return { netQty: newNet, avgPrice: round4(newAvg), realized: round2(realized) };
}

/** Day P&L of a position the way brokers show it: realised + mark-to-market. */
export function positionPnl(p: { buyValue: number; sellValue: number; netQty: number }, ltp: number): number {
  return round2(p.sellValue - p.buyValue + p.netQty * ltp);
}

export function unrealizedPnl(netQty: number, avgPrice: number, ltp: number): number {
  return round2(netQty * (ltp - avgPrice));
}
