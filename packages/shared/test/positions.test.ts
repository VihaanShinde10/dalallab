import { describe, expect, it } from 'vitest';
import { applyTrade, positionPnl } from '../src/index.ts';

describe('applyTrade (average cost)', () => {
  const flat = { netQty: 0, avgPrice: 0 };
  it('opens a long', () => {
    expect(applyTrade(flat, 'BUY', 10, 100)).toEqual({ netQty: 10, avgPrice: 100, realized: 0 });
  });
  it('averages when adding', () => {
    const p = applyTrade({ netQty: 10, avgPrice: 100 }, 'BUY', 10, 110);
    expect(p).toEqual({ netQty: 20, avgPrice: 105, realized: 0 });
  });
  it('realises on partial close and keeps cost basis', () => {
    expect(applyTrade({ netQty: 20, avgPrice: 105 }, 'SELL', 5, 115)).toEqual({ netQty: 15, avgPrice: 105, realized: 50 });
  });
  it('closes fully', () => {
    expect(applyTrade({ netQty: 10, avgPrice: 100 }, 'SELL', 10, 90)).toEqual({ netQty: 0, avgPrice: 0, realized: -100 });
  });
  it('flips long to short', () => {
    expect(applyTrade({ netQty: 10, avgPrice: 100 }, 'SELL', 15, 120)).toEqual({ netQty: -5, avgPrice: 120, realized: 200 });
  });
  it('short profits when price falls', () => {
    const s = applyTrade(flat, 'SELL', 10, 200);
    expect(s).toEqual({ netQty: -10, avgPrice: 200, realized: 0 });
    expect(applyTrade(s, 'BUY', 10, 180)).toEqual({ netQty: 0, avgPrice: 0, realized: 200 });
  });
  it('flips short to long', () => {
    expect(applyTrade({ netQty: -4, avgPrice: 50 }, 'BUY', 10, 45)).toEqual({ netQty: 6, avgPrice: 45, realized: 20 });
  });
  it('rejects invalid input', () => {
    expect(() => applyTrade(flat, 'BUY', 0, 100)).toThrow();
    expect(() => applyTrade(flat, 'BUY', 1.5, 100)).toThrow();
    expect(() => applyTrade(flat, 'BUY', 1, 0)).toThrow();
  });
  it('day P&L = sell value - buy value + net * ltp', () => {
    expect(positionPnl({ buyValue: 1000, sellValue: 600, netQty: 4 }, 110)).toBe(40);
  });
  it('sum of realized across a random sequence equals cash P&L once flat', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let run = 0; run < 200; run++) {
      let pos = { netQty: 0, avgPrice: 0 };
      let realized = 0;
      let cash = 0;
      for (let i = 0; i < 20; i++) {
        const side = rnd() > 0.5 ? 'BUY' : 'SELL';
        const qty = 1 + Math.floor(rnd() * 20);
        const price = Math.round((50 + rnd() * 100) * 20) / 20;
        const r = applyTrade(pos, side, qty, price);
        realized += r.realized;
        cash += side === 'BUY' ? -qty * price : qty * price;
        pos = r;
      }
      if (pos.netQty !== 0) {
        const price = 100;
        const r = applyTrade(pos, pos.netQty > 0 ? 'SELL' : 'BUY', Math.abs(pos.netQty), price);
        realized += r.realized;
        cash += pos.netQty > 0 ? Math.abs(pos.netQty) * price : -Math.abs(pos.netQty) * price;
      }
      expect(Math.abs(realized - cash)).toBeLessThan(0.05);
    }
  });
});
