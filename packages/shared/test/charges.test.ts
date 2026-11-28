import { describe, expect, it } from 'vitest';
import { calculateCharges } from '../src/index.ts';

describe('charges', () => {
  it('delivery buy: zero brokerage, 0.1% STT, stamp duty 0.015%', () => {
    const c = calculateCharges({ side: 'BUY', product: 'CNC', exchange: 'NSE', qty: 100, price: 1000 });
    expect(c.turnover).toBe(100000);
    expect(c.brokerage).toBe(0);
    expect(c.stt).toBe(100);
    expect(c.stampDuty).toBe(15);
    expect(c.exchangeTxn).toBe(2.97);
    expect(c.sebi).toBe(0.1);
    expect(c.gst).toBe(0.55); // 18% of (2.97 + 0.10)
    expect(c.dp).toBe(0);
    expect(c.total).toBe(118.62);
  });
  it('delivery sell adds DP charge and no stamp duty', () => {
    const c = calculateCharges({ side: 'SELL', product: 'CNC', exchange: 'NSE', qty: 100, price: 1000 });
    expect(c.stampDuty).toBe(0);
    expect(c.dp).toBe(15.93);
    expect(c.stt).toBe(100);
  });
  it('intraday brokerage is 0.03% capped at ₹20', () => {
    const small = calculateCharges({ side: 'BUY', product: 'MIS', exchange: 'NSE', qty: 10, price: 100 });
    expect(small.brokerage).toBe(0.3);
    const big = calculateCharges({ side: 'BUY', product: 'MIS', exchange: 'NSE', qty: 1000, price: 1000 });
    expect(big.brokerage).toBe(20);
  });
  it('intraday STT only on sell side', () => {
    expect(calculateCharges({ side: 'BUY', product: 'MIS', exchange: 'NSE', qty: 100, price: 1000 }).stt).toBe(0);
    expect(calculateCharges({ side: 'SELL', product: 'MIS', exchange: 'NSE', qty: 100, price: 1000 }).stt).toBe(25);
  });
  it('BSE has a higher transaction charge than NSE', () => {
    const n = calculateCharges({ side: 'BUY', product: 'CNC', exchange: 'NSE', qty: 100, price: 1000 });
    const b = calculateCharges({ side: 'BUY', product: 'CNC', exchange: 'BSE', qty: 100, price: 1000 });
    expect(b.exchangeTxn).toBeGreaterThan(n.exchangeTxn);
  });
});
