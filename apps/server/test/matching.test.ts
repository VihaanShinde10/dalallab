import { describe, expect, it } from 'vitest';
import { evaluate, gttTriggeredLeg, outsideBand, stopTriggerError } from '../src/engine/matching.ts';
import { QuoteHub } from '../src/market/quoteHub.ts';
import { parseEquityCsv, SymbolMaster } from '../src/market/symbols.ts';
import { TtlCache } from '../src/market/provider.ts';
import { EventBus } from '../src/events.ts';
import { ManualClock } from '../src/clock.ts';
import { MockProvider, mon, NSE } from './helpers.ts';

const o = (p: Partial<Parameters<typeof evaluate>[0]>) => ({ side: 'BUY' as const, orderType: 'LIMIT' as const, status: 'OPEN' as const, price: 100, triggerPrice: 0, ...p });

describe('matching rules', () => {
  it.each([
    [o({}), 101, 'none'],
    [o({}), 100, 'fill'],
    [o({}), 99, 'fill'],
    [o({ side: 'SELL' }), 99, 'none'],
    [o({ side: 'SELL' }), 100, 'fill'],
    [o({ orderType: 'MARKET' }), 123, 'fill'],
    [o({ status: 'TRIGGER_PENDING', orderType: 'SL-M', triggerPrice: 105 }), 104, 'none'],
    [o({ status: 'TRIGGER_PENDING', orderType: 'SL-M', triggerPrice: 105 }), 105, 'fill'],
    [o({ status: 'TRIGGER_PENDING', orderType: 'SL', triggerPrice: 105, price: 106 }), 107, 'trigger'],
    [o({ status: 'TRIGGER_PENDING', orderType: 'SL', triggerPrice: 105, price: 106 }), 105.5, 'fill'],
    [o({ status: 'TRIGGER_PENDING', side: 'SELL', orderType: 'SL', triggerPrice: 95, price: 94 }), 93, 'trigger'],
    [o({ status: 'TRIGGER_PENDING', side: 'SELL', orderType: 'SL-M', triggerPrice: 95 }), 95, 'fill'],
    [o({ status: 'COMPLETE' }), 50, 'none'],
    [o({ status: 'AMO' }), 50, 'none'],
    [o({}), 0, 'none'],
  ])('%j @ %d -> %s', (order, ltp, action) => {
    expect(evaluate(order as any, ltp).action).toBe(action);
  });

  it('fills at LTP (price improvement)', () => {
    expect(evaluate(o({ price: 100 }), 97)).toEqual({ action: 'fill', price: 97 });
  });

  it('stop trigger validation and price band', () => {
    expect(stopTriggerError('BUY', 101, 100)).toBeNull();
    expect(stopTriggerError('BUY', 100, 100)).toMatch(/above/);
    expect(stopTriggerError('SELL', 99, 100)).toBeNull();
    expect(stopTriggerError('SELL', 100, 100)).toMatch(/below/);
    expect(outsideBand(121, 100)).toBe(true);
    expect(outsideBand(120, 100)).toBe(false);
    expect(outsideBand(79, 100)).toBe(true);
  });

  it('GTT leg direction is relative to price at creation', () => {
    const legs = [{ triggerPrice: 110, price: 110, side: 'SELL' as const, qty: 1 }, { triggerPrice: 90, price: 90, side: 'SELL' as const, qty: 1 }];
    expect(gttTriggeredLeg('oco', legs, 100, 105)).toBe(-1);
    expect(gttTriggeredLeg('oco', legs, 100, 111)).toBe(0);
    expect(gttTriggeredLeg('oco', legs, 100, 89)).toBe(1);
    expect(gttTriggeredLeg('single', [legs[1]], 100, 91)).toBe(-1);
    expect(gttTriggeredLeg('single', [legs[1]], 100, 90)).toBe(0);
  });
});

describe('quote hub', () => {
  it('de-duplicates concurrent fetches and emits only changes', async () => {
    const p = new MockProvider();
    p.set(NSE('A'), 10);
    const bus = new EventBus();
    const seen: number[] = [];
    bus.on('quotes', (qs) => seen.push(qs.length));
    const hub = new QuoteHub(p, bus, new ManualClock(mon(10)));
    await Promise.all([hub.get(NSE('A'), 0), hub.get(NSE('A'), 0), hub.get(NSE('A'), 0)]);
    expect(p.calls).toBe(1);
    await hub.refresh([NSE('A')]); // unchanged price
    expect(seen).toEqual([1]);
    p.set(NSE('A'), 11);
    await hub.refresh([NSE('A')]);
    expect(seen).toEqual([1, 1]);
  });

  it('serves stale data when the upstream fails', async () => {
    const p = new MockProvider();
    p.set(NSE('A'), 10);
    const hub = new QuoteHub(p, new EventBus(), new ManualClock(mon(10)));
    await hub.get(NSE('A'), 0);
    p.fail = true;
    expect((await hub.get(NSE('A'), 0))?.ltp).toBe(10);
  });

  it('reference-counts subscriptions', () => {
    const hub = new QuoteHub(new MockProvider(), new EventBus(), new ManualClock(mon(10)));
    hub.subscribe([NSE('A'), NSE('A'), NSE('B')]);
    hub.unsubscribe([NSE('A')]);
    expect(hub.stats().watched).toBe(2);
    hub.unsubscribe([NSE('A'), NSE('B')]);
    expect(hub.stats().watched).toBe(0);
  });
});

describe('symbol master + cache', () => {
  const csv = `SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE
RELIANCE,Reliance Industries Limited,EQ,29-NOV-1995,10,1,INE002A01018,10
RELINFRA,Reliance Infrastructure Limited,EQ,01-JAN-2000,10,1,INE036A01016,10
TCS,Tata Consultancy Services Limited,EQ,25-AUG-2004,1,1,INE467B01029,1
SOMEBOND,Some Bond,N1,01-JAN-2020,10,1,INX,10`;
  it('parses the NSE equity list and skips non-equity series', () => {
    const list = parseEquityCsv(csv);
    expect(list.map((l) => l.symbol)).toEqual(['RELIANCE', 'RELINFRA', 'TCS']);
    expect(list[0].isin).toBe('INE002A01018');
  });
  it('ranks exact > prefix > name matches', async () => {
    const sm = new SymbolMaster(new MockProvider());
    sm.set(parseEquityCsv(csv));
    expect(sm.localSearch('reliance')[0].symbol).toBe('RELIANCE');
    expect(sm.localSearch('rel').map((r) => r.symbol)).toEqual(['RELIANCE', 'RELINFRA']) // equal score → shorter, then alphabetical;
    expect(sm.localSearch('consultancy')[0].symbol).toBe('TCS');
    expect(sm.localSearch('')).toEqual([]);
    const remote = await sm.search('zzz');
    expect(remote[0].exchange).toBe('BSE');
  });
  it('TtlCache single-flights loads', async () => {
    const c = new TtlCache<number>();
    let n = 0;
    const load = async () => ++n;
    const [a, b] = await Promise.all([c.get('k', 1000, load), c.get('k', 1000, load)]);
    expect([a, b, n]).toEqual([1, 1, 1]);
  });
});
