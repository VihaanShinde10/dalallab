import { describe, expect, it } from 'vitest';
import { createGttSchema, placeOrderSchema, requiredMargin, signupSchema } from '../src/index.ts';

const base = { symbol: 'reliance', exchange: 'NSE', side: 'BUY', orderType: 'LIMIT', product: 'CNC', qty: 10, price: 100 };

describe('order schema', () => {
  it('normalises symbol and applies defaults', () => {
    const r = placeOrderSchema.parse(base);
    expect(r.symbol).toBe('RELIANCE');
    expect(r.validity).toBe('DAY');
  });
  it.each([
    [{ qty: 0 }, 'at least 1'],
    [{ qty: 2.5 }, 'whole number'],
    [{ price: 0 }, 'Price is required'],
    [{ price: 100.03 }, '0.05'],
    [{ orderType: 'SL', triggerPrice: 0 }, 'Trigger price is required'],
    [{ orderType: 'SL', price: 99, triggerPrice: 100 }, 'price must be ≥ trigger'],
    [{ orderType: 'SL', side: 'SELL', price: 101, triggerPrice: 100 }, 'price must be ≤ trigger'],
    [{ orderType: 'SL-M', triggerPrice: 100, validity: 'IOC' }, 'IOC'],
    [{ symbol: 'BAD SYMBOL!' }, 'Invalid symbol'],
  ])('rejects %j', (patch, msg) => {
    const r = placeOrderSchema.safeParse({ ...base, ...patch });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.message).join(' ')).toContain(msg);
  });
  it('market orders need no price', () => {
    expect(placeOrderSchema.safeParse({ ...base, orderType: 'MARKET', price: undefined }).success).toBe(true);
  });
});

describe('margin', () => {
  const m = { side: 'BUY' as const, product: 'CNC' as const, orderType: 'LIMIT' as const, exchange: 'NSE' as const, qty: 10, price: 100, triggerPrice: 0, ltp: 101 };
  it('CNC buy blocks full value + charges', () => {
    expect(requiredMargin(m)).toBeCloseTo(1000 + 1.18, 1);
  });
  it('CNC sell blocks nothing', () => {
    expect(requiredMargin({ ...m, side: 'SELL' })).toBe(0);
  });
  it('MIS blocks 20%', () => {
    expect(requiredMargin({ ...m, product: 'MIS' })).toBeCloseTo(200.42, 2);
  });
  it('MIS exit of an existing position needs no margin', () => {
    expect(requiredMargin({ ...m, product: 'MIS', side: 'SELL', existingMisNet: 10 })).toBe(0);
    expect(requiredMargin({ ...m, product: 'MIS', side: 'SELL', existingMisNet: 4 })).toBeGreaterThan(0);
  });
  it('market orders value at LTP', () => {
    expect(requiredMargin({ ...m, orderType: 'MARKET', price: 0 })).toBeCloseTo(1010 + 1.19, 1);
  });
});

describe('gtt + auth schemas', () => {
  it('OCO requires two SELL legs', () => {
    const leg = { triggerPrice: 110, price: 110, side: 'SELL', qty: 1 };
    expect(createGttSchema.safeParse({ symbol: 'TCS', exchange: 'NSE', type: 'oco', legs: [leg] }).success).toBe(false);
    expect(createGttSchema.safeParse({ symbol: 'TCS', exchange: 'NSE', type: 'oco', legs: [leg, { ...leg, triggerPrice: 90, price: 90 }] }).success).toBe(true);
    expect(createGttSchema.safeParse({ symbol: 'TCS', exchange: 'NSE', type: 'oco', legs: [leg, { ...leg, side: 'BUY', triggerPrice: 90 }] }).success).toBe(false);
  });
  it('signup validation', () => {
    expect(signupSchema.safeParse({ name: 'A', email: 'x@y.com', password: 'longenough' }).success).toBe(false);
    expect(signupSchema.safeParse({ name: 'Asha', email: 'nope', password: 'longenough' }).success).toBe(false);
    expect(signupSchema.safeParse({ name: 'Asha', email: 'X@Y.com', password: 'short' }).success).toBe(false);
    expect(signupSchema.parse({ name: 'Asha', email: ' X@Y.com ', password: 'longenough' }).email).toBe('x@y.com');
  });
});
