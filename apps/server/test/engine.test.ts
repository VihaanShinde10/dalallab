import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calculateCharges, makeKey, round2, STARTING_CAPITAL } from '@dl/shared';
import { mon, NSE, sat, setup, tue } from './helpers.ts';

type Env = Awaited<ReturnType<typeof setup>>;

describe('order engine — live session (Mon 10:00 IST)', () => {
  let env: Env;
  beforeAll(async () => {
    env = await setup(mon(10));
  });
  afterAll(() => env.close());

  it('new accounts start with ₹10,00,000 and a seeded watchlist', async () => {
    const u = await env.user();
    const f = await env.engine.getFunds(u);
    expect(f.cash).toBe(STARTING_CAPITAL);
    expect(f.available).toBe(STARTING_CAPITAL);
    const [{ c }] = await env.db.q(`SELECT COUNT(*)::int c FROM watchlist_items i JOIN watchlists w ON w.id=i.watchlist_id WHERE w.user_id=$1`, [u]);
    expect(Number(c)).toBeGreaterThan(5);
  });

  it('CNC market buy fills at LTP, debits value + charges, creates holding', async () => {
    const u = await env.user();
    const o = await env.order(u, { qty: 10 });
    expect(o.status).toBe('COMPLETE');
    expect(o.avgPrice).toBe(1000);
    const ch = calculateCharges({ side: 'BUY', product: 'CNC', exchange: 'NSE', qty: 10, price: 1000 }).total;
    const f = await env.engine.getFunds(u);
    expect(f.cash).toBe(round2(STARTING_CAPITAL - 10_000 - ch));
    expect(f.chargesToday).toBe(ch);
    const [h] = await env.engine.listHoldings(u);
    expect(h).toMatchObject({ symbol: 'RELIANCE', qty: 10, avgPrice: 1000, t1Qty: 10 });
    const [p] = await env.engine.listPositions(u);
    expect(p).toMatchObject({ product: 'CNC', netQty: 10, buyQty: 10 });
    expect((await env.engine.listTrades(u))).toHaveLength(1);
  });

  it('ledger balance always equals account cash', async () => {
    const u = await env.user();
    await env.order(u, { qty: 3 });
    await env.order(u, { qty: 2, side: 'SELL' });
    await env.order(u, { product: 'MIS', qty: 5, side: 'SELL' });
    const [{ s }] = await env.db.q(`SELECT SUM(amount) s FROM ledger WHERE user_id = $1`, [u]);
    const f = await env.engine.getFunds(u);
    expect(round2(Number(s))).toBe(f.cash);
    const [last] = await env.engine.listLedger(u);
    expect(last.balanceAfter).toBe(f.cash);
  });

  it('CNC sell without holdings is rejected and recorded', async () => {
    const u = await env.user();
    const o = await env.order(u, { side: 'SELL', symbol: 'TCS', qty: 1 });
    expect(o.status).toBe('REJECTED');
    expect(o.statusMessage).toMatch(/don't hold TCS/);
    expect((await env.engine.listOrders(u))[0].status).toBe('REJECTED');
  });

  it('cannot sell more than held, including shares reserved by open sell orders', async () => {
    const u = await env.user();
    await env.order(u, { qty: 5 });
    const resting = await env.order(u, { side: 'SELL', orderType: 'LIMIT', price: 1100, qty: 4 });
    expect(resting.status).toBe('OPEN');
    const over = await env.order(u, { side: 'SELL', qty: 2 });
    expect(over.status).toBe('REJECTED');
    expect(over.statusMessage).toMatch(/up to 1 share/);
    const ok = await env.order(u, { side: 'SELL', qty: 1 });
    expect(ok.status).toBe('COMPLETE');
  });

  it('rejects when funds are insufficient', async () => {
    const u = await env.user();
    const o = await env.order(u, { qty: 1001 }); // ₹10.01L > ₹10L
    expect(o.status).toBe('REJECTED');
    expect(o.statusMessage).toMatch(/Insufficient funds/);
    expect((await env.engine.getFunds(u)).cash).toBe(STARTING_CAPITAL);
  });

  it('limit buy rests, blocks funds, then fills when price drops to it', async () => {
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 950, qty: 10, symbol: 'INFY' });
    // INFY LTP is 1500, limit 950 is outside the 20% band → rejected
    expect(o.status).toBe('REJECTED');
    const ok = await env.order(u, { orderType: 'LIMIT', price: 990, qty: 10 });
    expect(ok.status).toBe('OPEN');
    const f = await env.engine.getFunds(u);
    expect(f.blockedForOrders).toBeGreaterThan(9900);
    expect(f.available).toBeCloseTo(STARTING_CAPITAL - f.blockedForOrders, 2);
    await env.tick(NSE('RELIANCE'), 995);
    expect((await env.engine.listOrders(u)).find((x) => x.id === ok.id)!.status).toBe('OPEN');
    await env.tick(NSE('RELIANCE'), 988);
    const filled = (await env.engine.listOrders(u)).find((x) => x.id === ok.id)!;
    expect(filled.status).toBe('COMPLETE');
    expect(filled.avgPrice).toBe(988); // filled at LTP, better than the limit
    expect((await env.engine.getFunds(u)).blockedForOrders).toBe(0);
    await env.tick(NSE('RELIANCE'), 1000);
  });

  it('marketable limit order fills immediately at LTP', async () => {
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 1050, qty: 1 });
    expect(o.status).toBe('COMPLETE');
    expect(o.avgPrice).toBe(1000);
  });

  it('SL-M sell triggers below trigger and fills at market', async () => {
    const u = await env.user();
    await env.order(u, { qty: 10 });
    const sl = await env.order(u, { side: 'SELL', orderType: 'SL-M', triggerPrice: 980, qty: 10 });
    expect(sl.status).toBe('TRIGGER_PENDING');
    await env.tick(NSE('RELIANCE'), 985);
    expect((await env.engine.listOrders(u)).find((x) => x.id === sl.id)!.status).toBe('TRIGGER_PENDING');
    await env.tick(NSE('RELIANCE'), 979);
    const done = (await env.engine.listOrders(u)).find((x) => x.id === sl.id)!;
    expect(done.status).toBe('COMPLETE');
    expect(done.avgPrice).toBe(979);
    expect(await env.engine.listHoldings(u)).toHaveLength(0);
    await env.tick(NSE('RELIANCE'), 1000);
  });

  it('SL buy: triggers, then waits as a limit if price runs past the limit', async () => {
    const u = await env.user();
    const sl = await env.order(u, { orderType: 'SL', triggerPrice: 1010, price: 1012, qty: 2 });
    expect(sl.status).toBe('TRIGGER_PENDING');
    await env.tick(NSE('RELIANCE'), 1015); // triggered, but 1015 > limit 1012
    let o = (await env.engine.listOrders(u)).find((x) => x.id === sl.id)!;
    expect(o.status).toBe('OPEN');
    await env.tick(NSE('RELIANCE'), 1011);
    o = (await env.engine.listOrders(u)).find((x) => x.id === sl.id)!;
    expect(o.status).toBe('COMPLETE');
    expect(o.avgPrice).toBe(1011);
    await env.tick(NSE('RELIANCE'), 1000);
  });

  it('rejects stop orders whose trigger is already crossed', async () => {
    const u = await env.user();
    const b = await env.order(u, { orderType: 'SL-M', triggerPrice: 990, qty: 1 });
    expect(b.status).toBe('REJECTED');
    expect(b.statusMessage).toMatch(/above the last traded price/);
  });

  it('IOC limit that cannot fill is cancelled immediately', async () => {
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 990, validity: 'IOC' });
    expect(o.status).toBe('CANCELLED');
    expect(o.statusMessage).toMatch(/IOC/);
    expect((await env.engine.getFunds(u)).blockedForOrders).toBe(0);
  });

  it('MIS short sell and cover realises P&L into cash with 5x leverage', async () => {
    const u = await env.user();
    const s = await env.order(u, { product: 'MIS', side: 'SELL', qty: 100 });
    expect(s.status).toBe('COMPLETE');
    let f = await env.engine.getFunds(u);
    expect(f.intradayMargin).toBe(20_000); // 20% of ₹1L
    await env.tick(NSE('RELIANCE'), 990);
    f = await env.engine.getFunds(u);
    expect(f.intradayMtm).toBe(1000);
    const c = await env.order(u, { product: 'MIS', side: 'BUY', qty: 100 });
    expect(c.status).toBe('COMPLETE');
    f = await env.engine.getFunds(u);
    expect(f.intradayMargin).toBe(0);
    expect(f.realizedToday).toBe(1000);
    const charges =
      calculateCharges({ side: 'SELL', product: 'MIS', exchange: 'NSE', qty: 100, price: 1000 }).total +
      calculateCharges({ side: 'BUY', product: 'MIS', exchange: 'NSE', qty: 100, price: 990 }).total;
    expect(f.cash).toBe(round2(STARTING_CAPITAL + 1000 - charges));
    await env.tick(NSE('RELIANCE'), 1000);
  });

  it('MIS leverage lets you take 5x exposure but not more', async () => {
    const u = await env.user();
    const ok = await env.order(u, { product: 'MIS', qty: 4900 }); // ₹49L exposure, ~₹9.8L margin
    expect(ok.status).toBe('COMPLETE');
    const no = await env.order(u, { product: 'MIS', qty: 200 });
    expect(no.status).toBe('REJECTED');
    // exiting needs no margin even when available is nearly zero
    const exit = await env.order(u, { product: 'MIS', side: 'SELL', qty: 4900 });
    expect(exit.status).toBe('COMPLETE');
  });

  it('modify re-validates margin and can make an order marketable', async () => {
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 900, qty: 1 });
    expect(o.status).toBe('OPEN');
    await expect(env.engine.modifyOrder(u, o.id, { qty: 5000 })).rejects.toThrow(/Insufficient funds/);
    const m = await env.engine.modifyOrder(u, o.id, { price: 1005 });
    expect(m.status).toBe('COMPLETE');
    await expect(env.engine.modifyOrder(u, o.id, { price: 1000 })).rejects.toThrow(/already COMPLETE/);
  });

  it('cancel releases blocked funds; double cancel is refused', async () => {
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 900, qty: 100 });
    expect((await env.engine.getFunds(u)).blockedForOrders).toBeGreaterThan(90_000);
    const c = await env.engine.cancelOrder(u, o.id);
    expect(c.status).toBe('CANCELLED');
    expect((await env.engine.getFunds(u)).blockedForOrders).toBe(0);
    await expect(env.engine.cancelOrder(u, o.id)).rejects.toThrow(/already CANCELLED/);
  });

  it("users cannot touch each other's orders", async () => {
    const a = await env.user();
    const b = await env.user();
    const o = await env.order(a, { orderType: 'LIMIT', price: 900 });
    await expect(env.engine.cancelOrder(b, o.id)).rejects.toThrow(/not found/);
    await expect(env.engine.modifyOrder(b, o.id, { price: 905 })).rejects.toThrow(/not found/);
  });

  it('idempotency key prevents duplicate orders on retries', async () => {
    const u = await env.user();
    const a = await env.engine.placeOrder(u, { symbol: 'RELIANCE', exchange: 'NSE', side: 'BUY', orderType: 'MARKET', product: 'CNC', qty: 1 }, { idempotencyKey: 'k-1' });
    const b = await env.engine.placeOrder(u, { symbol: 'RELIANCE', exchange: 'NSE', side: 'BUY', orderType: 'MARKET', product: 'CNC', qty: 1 }, { idempotencyKey: 'k-1' });
    expect(b.duplicate).toBe(true);
    expect(b.order.id).toBe(a.order.id);
    expect(await env.engine.listTrades(u)).toHaveLength(1);
  });

  it('concurrent orders never overspend (account row lock)', async () => {
    const u = await env.user();
    // each ≈ ₹3L; only 3 of 5 can fit in ₹10L
    const results = await Promise.all(Array.from({ length: 5 }, () => env.order(u, { qty: 300 })));
    const done = results.filter((r) => r.status === 'COMPLETE').length;
    expect(done).toBe(3);
    expect((await env.engine.getFunds(u)).cash).toBeGreaterThanOrEqual(0);
  });

  it('holdings average correctly across buys and realise on sells', async () => {
    const u = await env.user();
    await env.order(u, { qty: 10 });
    await env.tick(NSE('RELIANCE'), 1100);
    await env.order(u, { qty: 10 });
    let [h] = await env.engine.listHoldings(u);
    expect(h.avgPrice).toBe(1050);
    await env.order(u, { side: 'SELL', qty: 5 });
    [h] = await env.engine.listHoldings(u);
    expect(h.qty).toBe(15);
    expect(h.realized).toBe(250);
    await env.tick(NSE('RELIANCE'), 1000);
  });

  it('buying on BSE and selling on NSE works (holdings are exchange-agnostic)', async () => {
    const u = await env.user();
    const b = await env.order(u, { exchange: 'BSE', qty: 2 });
    expect(b.status).toBe('COMPLETE');
    expect(b.avgPrice).toBe(1001);
    const s = await env.order(u, { exchange: 'NSE', side: 'SELL', qty: 2 });
    expect(s.status).toBe('COMPLETE');
  });

  it('exitPosition closes an intraday position', async () => {
    const u = await env.user();
    await env.order(u, { product: 'MIS', qty: 7 });
    const { order } = await env.engine.exitPosition(u, 'RELIANCE', 'NSE', 'MIS');
    expect(order).toMatchObject({ side: 'SELL', qty: 7, status: 'COMPLETE' });
    await expect(env.engine.exitPosition(u, 'RELIANCE', 'NSE', 'MIS')).rejects.toThrow(/No open position/);
  });

  it('pushes order + trade + portfolio events to the owner only', async () => {
    const u = await env.user();
    env.events.length = 0;
    await env.order(u, { qty: 1 });
    expect(env.events.every((e) => e.userId === u)).toBe(true);
    const types = env.events.map((e) => e.msg.type);
    expect(types).toEqual(expect.arrayContaining(['order', 'trade', 'portfolio']));
    expect(env.events.find((e) => e.msg.type === 'order')!.msg.data.userId).toBeUndefined();
  });

  it('fails cleanly (503) when no live price exists', async () => {
    const u = await env.user();
    await expect(env.order(u, { symbol: 'UNKNOWNCO' })).rejects.toMatchObject({ status: 503 });
  });

  it('reset restores ₹10L and clears everything', async () => {
    const u = await env.user();
    await env.order(u, { qty: 10 });
    await env.order(u, { orderType: 'LIMIT', price: 900 });
    await env.engine.resetAccount(u);
    const f = await env.engine.getFunds(u);
    expect(f).toMatchObject({ cash: STARTING_CAPITAL, blockedForOrders: 0, holdingsValue: 0 });
    expect(await env.engine.listOrders(u)).toHaveLength(0);
    expect(await env.engine.listHoldings(u)).toHaveLength(0);
  });
});

describe('GTT', () => {
  let env: Env;
  beforeAll(async () => {
    env = await setup(mon(11));
  });
  afterAll(() => env.close());

  it('single GTT buy triggers when price falls to trigger and places a limit order', async () => {
    const u = await env.user();
    const g = await env.engine.createGtt(u, { symbol: 'TCS', exchange: 'NSE', type: 'single', legs: [{ triggerPrice: 2900, price: 2905, side: 'BUY', qty: 3 }] });
    expect(g.status).toBe('ACTIVE');
    await env.tick(NSE('TCS'), 2950);
    expect((await env.engine.listGtts(u))[0].status).toBe('ACTIVE');
    await env.tick(NSE('TCS'), 2899);
    const [after] = await env.engine.listGtts(u);
    expect(after.status).toBe('TRIGGERED');
    expect(after.orderId).toBeTruthy();
    const o = (await env.engine.listOrders(u)).find((x) => x.id === after.orderId)!;
    expect(o).toMatchObject({ status: 'COMPLETE', qty: 3, tag: 'GTT', avgPrice: 2899 });
    await env.tick(NSE('TCS'), 3000);
  });

  it('OCO: first leg to hit wins, the other never fires', async () => {
    const u = await env.user();
    await env.order(u, { symbol: 'INFY', qty: 10 });
    await env.engine.createGtt(u, {
      symbol: 'INFY', exchange: 'NSE', type: 'oco',
      legs: [{ triggerPrice: 1650, price: 1645, side: 'SELL', qty: 10 }, { triggerPrice: 1400, price: 1395, side: 'SELL', qty: 10 }],
    });
    await env.tick(NSE('INFY'), 1660);
    const [g] = await env.engine.listGtts(u);
    expect(g.status).toBe('TRIGGERED');
    expect(g.triggeredLeg).toBe(0);
    await env.tick(NSE('INFY'), 1390);
    expect((await env.engine.listOrders(u)).filter((o) => o.tag === 'GTT')).toHaveLength(1);
    expect(await env.engine.listHoldings(u)).toHaveLength(0);
    await env.tick(NSE('INFY'), 1500);
  });

  it('validates GTT inputs', async () => {
    const u = await env.user();
    await expect(env.engine.createGtt(u, { symbol: 'TCS', exchange: 'NSE', type: 'single', legs: [{ triggerPrice: 3001, price: 3001, side: 'BUY', qty: 1 }] })).rejects.toThrow(/0.25%/);
    await expect(
      env.engine.createGtt(u, { symbol: 'TCS', exchange: 'NSE', type: 'oco', legs: [{ triggerPrice: 3100, price: 3100, side: 'SELL', qty: 1 }, { triggerPrice: 3200, price: 3200, side: 'SELL', qty: 1 }] }),
    ).rejects.toThrow(/one trigger above/);
    const g = await env.engine.createGtt(u, { symbol: 'TCS', exchange: 'NSE', type: 'single', legs: [{ triggerPrice: 3200, price: 3200, side: 'BUY', qty: 1 }] });
    await env.engine.deleteGtt(u, g.id);
    await expect(env.engine.deleteGtt(u, g.id)).rejects.toThrow(/not found/);
  });
});

describe('market calendar behaviour', () => {
  it('orders placed on a weekend become AMOs for Monday and execute at the open', async () => {
    const env = await setup(sat(12));
    const u = await env.user();
    const o = await env.order(u, { qty: 4 });
    expect(o).toMatchObject({ status: 'AMO', variety: 'amo', sessionDate: '2026-11-30' });
    expect((await env.engine.getFunds(u)).blockedForOrders).toBeGreaterThan(4000);
    await env.engine.runScheduledJobs(); // still Saturday: nothing happens
    expect((await env.engine.listOrders(u))[0].status).toBe('AMO');
    env.clock.set(mon(9, 16));
    env.provider.set(NSE('RELIANCE'), 1020);
    await env.hub.refresh([NSE('RELIANCE')]);
    await env.engine.runScheduledJobs();
    const [done] = await env.engine.listOrders(u);
    expect(done.status).toBe('COMPLETE');
    expect(done.avgPrice).toBe(1020);
    await env.close();
  });

  it('pre-open orders are AMOs for the same day', async () => {
    const env = await setup(mon(9, 5));
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 990 });
    expect(o).toMatchObject({ status: 'AMO', sessionDate: '2026-11-30' });
    await env.close();
  });

  it('auto squares-off MIS at 15:20, cancels pending MIS orders and charges the fee', async () => {
    const env = await setup(mon(14));
    const u = await env.user();
    await env.order(u, { product: 'MIS', qty: 50 });
    const pending = await env.order(u, { product: 'MIS', orderType: 'LIMIT', price: 950, qty: 10 });
    env.clock.set(mon(15, 19));
    await env.engine.runScheduledJobs();
    expect((await env.engine.listPositions(u))[0].netQty).toBe(50);
    env.clock.set(mon(15, 20));
    env.provider.set(NSE('RELIANCE'), 1010);
    await env.hub.refresh([NSE('RELIANCE')]);
    await env.engine.runScheduledJobs();
    const [p] = await env.engine.listPositions(u);
    expect(p.netQty).toBe(0);
    const orders = await env.engine.listOrders(u);
    expect(orders.find((o) => o.id === pending.id)!.status).toBe('CANCELLED');
    const sq = orders.find((o) => o.tag === 'AUTO_SQOFF')!;
    expect(sq).toMatchObject({ side: 'SELL', qty: 50, status: 'COMPLETE', avgPrice: 1010 });
    const ledger = await env.engine.listLedger(u);
    expect(ledger.some((l) => /Auto square-off charge/.test(l.description) && l.amount === -59)).toBe(true);
    // new MIS orders are blocked after cutoff
    const late = await env.order(u, { product: 'MIS', qty: 1 });
    expect(late.status).toBe('REJECTED');
    // running again is a no-op (idempotent)
    await env.engine.runScheduledJobs();
    expect((await env.engine.listOrders(u)).filter((o) => o.tag === 'AUTO_SQOFF')).toHaveLength(1);
    await env.close();
  });

  it('catches up after downtime: stale MIS positions from a previous day get closed', async () => {
    const env = await setup(mon(11));
    const u = await env.user();
    await env.order(u, { product: 'MIS', side: 'SELL', qty: 20 });
    // server "sleeps" through the afternoon and wakes Tuesday before open
    env.clock.set(tue(8, 30));
    env.provider.set(NSE('RELIANCE'), 995, 1000);
    await env.hub.refresh([NSE('RELIANCE')]);
    await env.engine.runScheduledJobs();
    const [{ net }] = await env.db.q(`SELECT SUM(net_qty)::int net FROM positions WHERE user_id = $1 AND product = 'MIS'`, [u]);
    expect(Number(net)).toBe(0);
    expect((await env.engine.listTrades(u)).length).toBe(2);
    await env.close();
  });

  it('expires unfilled DAY orders after the close and releases margin', async () => {
    const env = await setup(mon(12));
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 900, qty: 100 });
    env.clock.set(mon(15, 31));
    await env.engine.runScheduledJobs();
    const [x] = await env.engine.listOrders(u, 'all');
    expect(x.id).toBe(o.id);
    expect(x.status).toBe('CANCELLED');
    expect(x.statusMessage).toMatch(/expired/);
    expect((await env.engine.getFunds(u)).blockedForOrders).toBe(0);
    // an AMO for the next session must survive the same sweep
    const amo = await env.order(u, { orderType: 'LIMIT', price: 990 });
    expect(amo.status).toBe('AMO');
    await env.engine.runScheduledJobs();
    expect((await env.engine.listOrders(u)).find((y) => y.id === amo.id)!.status).toBe('AMO');
    await env.close();
  });

  it('T1 quantity settles on the next session', async () => {
    const env = await setup(mon(10));
    const u = await env.user();
    await env.order(u, { qty: 5 });
    expect((await env.engine.listHoldings(u))[0].t1Qty).toBe(5);
    env.clock.set(tue(10));
    expect((await env.engine.listHoldings(u))[0].t1Qty).toBe(0);
    await env.close();
  });

  it('matching is paused outside market hours', async () => {
    const env = await setup(mon(10));
    const u = await env.user();
    const o = await env.order(u, { orderType: 'LIMIT', price: 990 });
    env.clock.set(mon(15, 45));
    await env.tick(makeKey('NSE', 'RELIANCE'), 980);
    expect((await env.engine.listOrders(u, 'all')).find((x) => x.id === o.id)!.status).toBe('OPEN');
    await env.close();
  });
});
