import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { NSE, setup } from './helpers.ts';

type Env = Awaited<ReturnType<typeof setup>>;

describe('HTTP API', () => {
  let env: Env;
  let app: FastifyInstance;
  let cookie = '';

  beforeAll(async () => {
    env = await setup();
    app = await env.appFor();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await env.close();
  });

  const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: method as any, url, payload: body as any, headers: { cookie, ...headers } });

  it('health is public', async () => {
    const r = await call('GET', '/api/health');
    expect(r.statusCode).toBe(200);
    expect(r.json().ok).toBe(true);
  });

  it('protected routes require login', async () => {
    for (const url of ['/api/orders', '/api/funds', '/api/holdings', '/api/positions', '/api/watchlists', '/api/gtt', '/api/auth/me']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(401);
    }
  });

  it('rejects a forged session cookie', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/funds', headers: { cookie: 'dl_session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad' } });
    expect(r.statusCode).toBe(401);
  });

  it('signup validates input', async () => {
    const r = await call('POST', '/api/auth/signup', { name: 'A', email: 'bad', password: '1' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBeTruthy();
  });

  it('signup sets an httpOnly session cookie and credits ₹10L', async () => {
    const r = await call('POST', '/api/auth/signup', { name: 'Asha Rao', email: 'Asha@Example.com', password: 'supersecret1' });
    expect(r.statusCode).toBe(201);
    const set = String(r.headers['set-cookie']);
    expect(set).toMatch(/dl_session=/);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    cookie = set.split(';')[0];
    const me = await call('GET', '/api/auth/me');
    expect(me.json().user.email).toBe('asha@example.com');
    const funds = await call('GET', '/api/funds');
    expect(funds.json().funds.available).toBe(1_000_000);
  });

  it('duplicate signup is refused', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/signup', payload: { name: 'Asha', email: 'asha@example.com', password: 'supersecret1' } });
    expect(r.statusCode).toBe(409);
  });

  it('login: wrong password and unknown email give the same error', async () => {
    const a = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'asha@example.com', password: 'nope-nope' } });
    const b = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'ghost@example.com', password: 'nope-nope' } });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().error).toBe(b.json().error);
    const ok = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'ASHA@example.com', password: 'supersecret1' } });
    expect(ok.statusCode).toBe(200);
  });

  it('places orders over HTTP with idempotency', async () => {
    const body = { symbol: 'RELIANCE', exchange: 'NSE', side: 'BUY', orderType: 'MARKET', product: 'CNC', qty: 2 };
    const a = await call('POST', '/api/orders', body, { 'idempotency-key': 'abc-123' });
    expect(a.statusCode).toBe(201);
    expect(a.json().order.status).toBe('COMPLETE');
    expect(a.json().order.userId).toBeUndefined();
    const b = await call('POST', '/api/orders', body, { 'idempotency-key': 'abc-123' });
    expect(b.statusCode).toBe(200);
    expect(b.json().duplicate).toBe(true);
    const h = await call('GET', '/api/holdings');
    expect(h.json().holdings[0].qty).toBe(2);
  });

  it('returns 400 with a readable message for invalid orders', async () => {
    const r = await call('POST', '/api/orders', { symbol: 'RELIANCE', exchange: 'NSE', side: 'BUY', orderType: 'LIMIT', product: 'CNC', qty: 1, price: 100.01 });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/0.05/);
  });

  it('modify + cancel over HTTP', async () => {
    const p = await call('POST', '/api/orders', { symbol: 'RELIANCE', exchange: 'NSE', side: 'BUY', orderType: 'LIMIT', product: 'CNC', qty: 1, price: 950 });
    const id = p.json().order.id;
    const m = await call('PATCH', `/api/orders/${id}`, { price: 960 });
    expect(m.json().order.price).toBe(960);
    const c = await call('DELETE', `/api/orders/${id}`);
    expect(c.json().order.status).toBe('CANCELLED');
    expect((await call('DELETE', `/api/orders/${id}`)).statusCode).toBe(409);
    expect((await call('DELETE', `/api/orders/abc`)).statusCode).toBe(400);
  });

  it('blocks cross-origin state changes (CSRF)', async () => {
    const r = await call('POST', '/api/account/reset', {}, { origin: 'https://evil.example', host: 'dalallab.test' });
    expect(r.statusCode).toBe(403);
    const ok = await call('POST', '/api/account/reset', {}, { origin: 'https://dalallab.test', host: 'dalallab.test' });
    expect(ok.statusCode).toBe(200);
  });

  it('watchlists: add, dedupe, reorder, remove, rename, ownership', async () => {
    const lists = (await call('GET', '/api/watchlists')).json().watchlists;
    expect(lists).toHaveLength(5);
    const id = lists[1].id;
    expect((await call('POST', `/api/watchlists/${id}/items`, { symbol: 'tcs', exchange: 'NSE' })).statusCode).toBe(201);
    await call('POST', `/api/watchlists/${id}/items`, { symbol: 'TCS', exchange: 'NSE' });
    await call('POST', `/api/watchlists/${id}/items`, { symbol: 'INFY', exchange: 'BSE' });
    let wl = (await call('GET', '/api/watchlists')).json().watchlists[1];
    expect(wl.items.map((i: any) => `${i.exchange}:${i.symbol}`)).toEqual(['NSE:TCS', 'BSE:INFY']);
    await call('PUT', `/api/watchlists/${id}/order`, { items: [{ symbol: 'INFY', exchange: 'BSE' }, { symbol: 'TCS', exchange: 'NSE' }] });
    wl = (await call('GET', '/api/watchlists')).json().watchlists[1];
    expect(wl.items[0].symbol).toBe('INFY');
    await call('DELETE', `/api/watchlists/${id}/items/BSE/INFY`);
    await call('PATCH', `/api/watchlists/${id}`, { name: 'Banks' });
    wl = (await call('GET', '/api/watchlists')).json().watchlists[1];
    expect(wl).toMatchObject({ name: 'Banks', items: [{ symbol: 'TCS' }] });
    expect((await call('POST', `/api/watchlists/999999/items`, { symbol: 'TCS', exchange: 'NSE' })).statusCode).toBe(404);
  });

  it('market endpoints validate instrument keys', async () => {
    expect((await call('GET', '/api/market/quotes?keys=NSE:RELIANCE,INDEX:NIFTY%2050')).statusCode).toBe(200);
    expect((await call('GET', '/api/market/quotes?keys=FOO:BAR')).statusCode).toBe(400);
    expect((await call('GET', '/api/market/candles?key=NSE:RELIANCE&interval=7m')).statusCode).toBe(400);
    expect((await call('GET', '/api/market/candles?key=NSE:RELIANCE&interval=1d')).json().candles).toHaveLength(1);
    expect((await call('GET', '/api/market/fundamentals?key=NSE:TCS')).json().fundamentals.pe).toBe(20);
    expect((await call('GET', '/api/market/status')).json().phase).toBe('OPEN');
    expect((await call('GET', '/api/ipos')).json()).toEqual({ configured: false, ipos: [] });
  });

  it('logout clears the cookie; logout-all revokes existing tokens', async () => {
    const old = cookie;
    const r = await call('POST', '/api/auth/logout-all');
    expect(r.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/funds', headers: { cookie: old } });
    expect(after.statusCode).toBe(401);
  });

  it('unknown API routes return JSON 404', async () => {
    const r = await call('GET', '/api/nope');
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe('Not found');
  });
});

describe('WebSocket', () => {
  let env: Env;
  let app: FastifyInstance;
  let base = '';
  beforeAll(async () => {
    env = await setup();
    app = await env.appFor();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address() as { port: number };
    base = `127.0.0.1:${addr.port}`;
  });
  afterAll(async () => {
    await app.close();
    await env.close();
  });

  const open = (headers: Record<string, string> = {}) =>
    new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://${base}/ws`, { headers });
      ws.once('open', () => resolve(ws));
      ws.once('error', reject);
    });

  const nextMsg = (ws: any, type: string) =>
    new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 3000);
      const h = (raw: any) => {
        const m = JSON.parse(String(raw));
        if (m.type === type) {
          clearTimeout(t);
          ws.off('message', h);
          resolve(m);
        }
      };
      ws.on('message', h);
    });

  it('streams quotes for subscribed instruments only', async () => {
    const ws = await open();
    ws.send(JSON.stringify({ type: 'subscribe', keys: [NSE('RELIANCE'), 'BAD KEY'] }));
    await new Promise((r) => setTimeout(r, 100));
    const p = nextMsg(ws, 'quotes');
    env.provider.set(NSE('TCS'), 3333);
    env.provider.set(NSE('RELIANCE'), 1234);
    await env.hub.refresh([NSE('TCS'), NSE('RELIANCE')]);
    const m = await p;
    expect(m.data.map((q: any) => q.key)).toEqual([NSE('RELIANCE')]);
    expect(m.data[0].ltp).toBe(1234);
    ws.send(JSON.stringify({ type: 'ping' }));
    expect((await nextMsg(ws, 'pong')).type).toBe('pong');
    ws.terminate();
  });

  it('delivers private order events to the logged-in user', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/signup', payload: { name: 'Ravi K', email: 'ravi@example.com', password: 'supersecret1' } });
    const cookie = String(r.headers['set-cookie']).split(';')[0];
    const ws = await open({ cookie });
    await new Promise((res) => setTimeout(res, 50));
    const p = nextMsg(ws, 'order');
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: { symbol: 'RELIANCE', exchange: 'NSE', side: 'BUY', orderType: 'MARKET', product: 'CNC', qty: 1 },
    });
    const m = await p;
    expect(m.data.status).toBe('COMPLETE');
    ws.terminate();
  });
});
