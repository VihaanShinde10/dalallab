import type { Exchange, Product, Side } from './types.ts';
import { round2 } from './money.ts';

// Statutory charges for Indian equity, modelled on the published rate card of
// a typical zero-brokerage discount broker (rates as of 2025-26).
// Every number lives here so it can be audited and unit-tested in one place.
export const RATES = {
  brokerage: {
    CNC: { pct: 0, cap: 0 },
    MIS: { pct: 0.0003, cap: 20 }, // 0.03% or ₹20 per executed order, whichever is lower
  },
  stt: {
    CNC: { BUY: 0.001, SELL: 0.001 }, // 0.1% on both sides for delivery
    MIS: { BUY: 0, SELL: 0.00025 }, // 0.025% on sell side for intraday
  },
  exchangeTxn: { NSE: 0.0000297, BSE: 0.0000375 },
  sebiPerCrore: 10, // ₹10 per crore of turnover
  stampDuty: {
    CNC: { BUY: 0.00015, SELL: 0 }, // 0.015% on buy
    MIS: { BUY: 0.00003, SELL: 0 }, // 0.003% on buy
  },
  gst: 0.18, // on brokerage + exchange txn + SEBI fees
  dpChargePerSell: 15.93, // ₹13.50 + GST, debited when delivery shares leave demat
  autoSquareOffFee: 59, // ₹50 + GST for broker-initiated MIS square-off
} as const;

export interface ChargeInput {
  side: Side;
  product: Product;
  exchange: Exchange;
  qty: number;
  price: number;
}

export interface ChargeBreakdown {
  turnover: number;
  brokerage: number;
  stt: number;
  exchangeTxn: number;
  sebi: number;
  stampDuty: number;
  gst: number;
  dp: number;
  total: number;
}

export function calculateCharges({ side, product, exchange, qty, price }: ChargeInput): ChargeBreakdown {
  const turnover = qty * price;
  const b = RATES.brokerage[product];
  const brokerage = b.pct === 0 ? 0 : Math.min(turnover * b.pct, b.cap);
  const stt = turnover * RATES.stt[product][side];
  const exchangeTxn = turnover * RATES.exchangeTxn[exchange];
  const sebi = (turnover / 1e7) * RATES.sebiPerCrore;
  const stampDuty = turnover * RATES.stampDuty[product][side];
  const gst = (brokerage + exchangeTxn + sebi) * RATES.gst;
  const dp = product === 'CNC' && side === 'SELL' ? RATES.dpChargePerSell : 0;
  const total = brokerage + stt + exchangeTxn + sebi + stampDuty + gst + dp;
  return {
    turnover: round2(turnover),
    brokerage: round2(brokerage),
    stt: round2(stt),
    exchangeTxn: round2(exchangeTxn),
    sebi: round2(sebi),
    stampDuty: round2(stampDuty),
    gst: round2(gst),
    dp: round2(dp),
    total: round2(total),
  };
}
