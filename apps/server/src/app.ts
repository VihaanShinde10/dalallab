import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import {
  INDICES,
  isValidKey,
  loginSchema,
  makeKey,
  marketStatus,
  modifyOrderSchema,
  signupSchema,
  watchlistItemSchema,
  type ChartInterval,
  type ClientMessage,
  type ServerMessage,
} from '@dl/shared';
import { Auth, COOKIE } from './auth.ts';
import type { Clock } from './clock.ts';
import type { Db } from './db/index.ts';
import { EngineError, TradingEngine } from './engine/engine.ts';
import type { EventBus } from './events.ts';
import type { IpoService } from './market/ipo.ts';
import type { NewsService } from './market/news.ts';
import type { MarketDataProvider } from './market/provider.ts';
import type { QuoteHub } from './market/quoteHub.ts';
import type { SymbolMaster } from './market/symbols.ts';

export interface AppDeps {
  db: Db;
  bus: EventBus;
  clock: Clock;
  hub: QuoteHub;
  engine: TradingEngine;
  provider: MarketDataProvider;
  symbols: SymbolMaster;
  ipos: IpoService;
  news: NewsService;
  jwtSecret: string;
  secureCookies: boolean;
  allowedOrigins?: string[];
  webDist?: string;
  logger?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
  }
}

const INTERVALS: ChartInterval[] = ['1m', '5m', '15m', '30m', '1h', '1d', '1wk', '1mo'];
const MAX_WATCHLIST_ITEMS = 50;

export async function buildApp(d: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: d.logger ?? false, trustProxy: true, bodyLimit: 64 * 1024 });
  const auth = new Auth(d.jwtSecret, d.db, d.secureCookies);

  await app.register(cookie);
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute', allowList: ['127.0.0.1'] });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  // Uniform error shape: { error: string }.
  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof EngineError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid input' });
    if (err.statusCode === 429) return reply.status(429).send({ error: 'Too many requests. Slow down a little.' });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong on our side. Please try again.' });
  });

  // CSRF defence in depth: state-changing requests must come from our own origin.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const origin = req.headers.origin;
    if (!origin) return; // non-browser clients (curl, tests) don't send Origin; cookies still required
    const host = req.headers['x-forwarded-host'] ?? req.headers.host;
    const ok = (() => {
      try {
        return new URL(origin).host === host || (d.allowedOrigins ?? []).includes(origin);
      } catch {
        return false;
      }
    })();
    if (!ok) return reply.status(403).send({ error: 'Cross-origin request blocked' });
  });

  const requireUser = async (req: FastifyRequest, reply: FastifyReply) => {
    const id = await auth.userIdFrom(req);
    if (!id) return reply.status(401).send({ error: 'Please log in to continue' });
    req.userId = id;
  };

  const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => {
    const r = schema.safeParse(data);
    if (!r.success) throw new EngineError(400, r.error.issues[0]?.message ?? 'Invalid input');
    return r.data;
  };

  // ───────────── health ─────────────
  app.get('/api/health', async () => ({
    ok: true,
    db: d.db.kind,
    provider: d.provider.name,
    quotes: d.hub.stats(),
    symbols: d.symbols.loadedFrom,
    time: d.clock.now().toISOString(),
  }));

  // ───────────── auth ─────────────
  const authLimit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  app.post('/api/auth/signup', authLimit, async (req, reply) => {
    const body = parse(signupSchema, req.body);
    const hash = await auth.hash(body.password);
    const user = await d.db.tx(async (t) => {
      const [exists] = await t.q(`SELECT 1 FROM users WHERE email = $1`, [body.email]);
      if (exists) throw new EngineError(409, 'An account with this email already exists. Log in instead.');
      const [u] = await t.q(
        `INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3) RETURNING id::text, email, name, token_version, created_at`,
        [body.email, body.name, hash],
      );
      await d.engine.createAccount(t, u.id);
      return u;
    });
    auth.setCookie(reply, await auth.sign(user.id, Number(user.token_version)));
    return reply.status(201).send({ user: { id: user.id, email: user.email, name: user.name, createdAt: new Date(user.created_at).toISOString() } });
  });

  app.post('/api/auth/login', authLimit, async (req, reply) => {
    const body = parse(loginSchema, req.body);
    const [u] = await d.db.q(`SELECT id::text, email, name, password_hash, token_version, created_at FROM users WHERE email = $1`, [body.email]);
    // Same message (and still run bcrypt) whether the email exists or not: no account enumeration.
    const ok = await auth.verifyPassword(body.password, u?.password_hash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva');
    if (!u || !ok) throw new EngineError(401, 'Incorrect email or password');
    auth.setCookie(reply, await auth.sign(u.id, Number(u.token_version)));
    return { user: { id: u.id, email: u.email, name: u.name, createdAt: new Date(u.created_at).toISOString() } };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    auth.clearCookie(reply);
    return { ok: true };
  });

  app.post('/api/auth/logout-all', { preHandler: requireUser }, async (req, reply) => {
    await d.db.q(`UPDATE users SET token_version = token_version + 1 WHERE id = $1`, [req.userId]);
    auth.clearCookie(reply);
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireUser }, async (req) => {
    const [u] = await d.db.q(`SELECT id::text, email, name, created_at FROM users WHERE id = $1`, [req.userId]);
    return { user: { id: u.id, email: u.email, name: u.name, createdAt: new Date(u.created_at).toISOString() } };
  });

  // ───────────── market data (public) ─────────────
  app.get('/api/market/status', async () => marketStatus(d.clock.now()));

  app.get('/api/market/quotes', async (req) => {
    const { keys } = parse(z.object({ keys: z.string().max(4000) }), req.query);
    const list = [...new Set(keys.split(',').map((k) => k.trim()).filter(Boolean))].slice(0, 100);
    const bad = list.find((k) => !isValidKey(k));
    if (bad) throw new EngineError(400, `Invalid instrument ${bad}`);
    const quotes = await d.hub.getMany(list, 5_000);
    return { quotes: quotes.map((q) => ({ ...q, name: q.name ?? d.symbols.name(q.symbol) })) };
  });

  app.get('/api/market/indices', async () => {
    const quotes = await d.hub.getMany(INDICES.map((i) => makeKey('INDEX', i.name)), 5_000);
    return { quotes };
  });

  app.get('/api/market/search', async (req) => {
    const { q } = parse(z.object({ q: z.string().trim().min(1).max(40) }), req.query);
    return { results: await d.symbols.search(q) };
  });

  app.get('/api/market/candles', async (req) => {
    const { key, interval } = parse(z.object({ key: z.string(), interval: z.enum(INTERVALS as [ChartInterval, ...ChartInterval[]]) }), req.query);
    if (!isValidKey(key)) throw new EngineError(400, 'Invalid instrument');
    try {
      return { candles: await d.provider.getCandles(key, interval) };
    } catch (err) {
      req.log.warn({ err: (err as Error).message, key, interval }, 'candles upstream failed');
      throw new EngineError(502, 'Chart data is temporarily unavailable');
    }
  });

  app.get('/api/market/fundamentals', async (req) => {
    const { key } = parse(z.object({ key: z.string() }), req.query);
    if (!isValidKey(key) || key.startsWith('INDEX:')) throw new EngineError(400, 'Invalid instrument');
    try {
      return { fundamentals: await d.provider.getFundamentals(key) };
    } catch (err) {
      req.log.warn({ err: (err as Error).message, key }, 'fundamentals upstream failed');
      throw new EngineError(502, 'Fundamentals are temporarily unavailable for this stock');
    }
  });

  app.get('/api/market/movers', async () => {
    const keys = d.symbols.nifty50.map((s) => makeKey('NSE', s));
    const quotes = (await d.hub.getMany(keys, 30_000)).map((q) => ({ ...q, name: q.name ?? d.symbols.name(q.symbol) }));
    const byChange = [...quotes].sort((a, b) => b.changePct - a.changePct);
    return {
      gainers: byChange.slice(0, 6),
      losers: byChange.slice(-6).reverse(),
      active: [...quotes].sort((a, b) => b.volume * b.ltp - a.volume * a.ltp).slice(0, 6),
      breadth: { advances: quotes.filter((q) => q.change > 0).length, declines: quotes.filter((q) => q.change < 0).length, total: quotes.length },
    };
  });

  app.get('/api/ipos', async (req) => {
    const { status } = parse(z.object({ status: z.enum(['open', 'upcoming', 'closed', 'listed']).default('open') }), req.query);
    if (!d.ipos.configured) return { configured: false, ipos: [] };
    try {
      return { configured: true, ipos: await d.ipos.list(status) };
    } catch (err) {
      throw new EngineError(502, `IPO data source unavailable: ${(err as Error).message}`);
    }
  });

  // ───────────── news ─────────────
  app.get('/api/news/market', async (req) => {
    try {
      return { items: await d.news.market() };
    } catch (err) {
      req.log.warn({ err: (err as Error).message }, 'market news failed');
      throw new EngineError(502, 'News is temporarily unavailable');
    }
  });

  app.get('/api/news/stock', async (req) => {
    const { key } = parse(z.object({ key: z.string() }), req.query);
    if (!isValidKey(key) || key.startsWith('INDEX:')) throw new EngineError(400, 'Invalid instrument');
    const symbol = key.slice(key.indexOf(':') + 1);
    try {
      return { items: await d.news.forStock(symbol, d.symbols.name(symbol)) };
    } catch (err) {
      req.log.warn({ err: (err as Error).message, key }, 'stock news failed');
      throw new EngineError(502, 'News is temporarily unavailable for this stock');
    }
  });

  app.get('/api/news/mine', { preHandler: requireUser }, async (req) => {
    const rows = await d.db.q<{ symbol: string }>(
      `SELECT symbol FROM holdings WHERE user_id = $1 AND qty > 0
       UNION
       SELECT i.symbol FROM watchlist_items i JOIN watchlists w ON w.id = i.watchlist_id WHERE w.user_id = $1`,
      [req.userId],
    );
    const symbols = [...new Set(rows.map((r) => r.symbol))].slice(0, 20);
    const items = await d.news.forMany(symbols.map((symbol) => ({ symbol, name: d.symbols.name(symbol) })));
    return { items, symbols };
  });

  // ───────────── trading (authenticated) ─────────────
  app.register(async (r) => {
    r.addHook('preHandler', requireUser);

    r.get('/api/orders', async (req) => {
      const { scope } = parse(z.object({ scope: z.enum(['today', 'all']).default('today') }), req.query);
      return { orders: await d.engine.listOrders(req.userId, scope) };
    });

    r.post('/api/orders', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
      const idem = req.headers['idempotency-key'];
      const key = typeof idem === 'string' && idem.length <= 64 ? idem : undefined;
      const { order, duplicate } = await d.engine.placeOrder(req.userId, req.body, { idempotencyKey: key });
      return reply.status(duplicate ? 200 : 201).send({ order, duplicate });
    });

    r.patch('/api/orders/:id', async (req) => {
      const { id } = parse(z.object({ id: z.string().regex(/^\d+$/) }), req.params);
      return { order: await d.engine.modifyOrder(req.userId, id, parse(modifyOrderSchema, req.body)) };
    });

    r.delete('/api/orders/:id', async (req) => {
      const { id } = parse(z.object({ id: z.string().regex(/^\d+$/) }), req.params);
      return { order: await d.engine.cancelOrder(req.userId, id) };
    });

    r.get('/api/trades', async (req) => ({ trades: await d.engine.listTrades(req.userId) }));
    r.get('/api/positions', async (req) => ({ positions: await d.engine.listPositions(req.userId) }));
    r.post('/api/positions/exit', async (req) => {
      const b = parse(z.object({ symbol: z.string().toUpperCase(), exchange: z.enum(['NSE', 'BSE']), product: z.enum(['CNC', 'MIS']) }), req.body);
      return d.engine.exitPosition(req.userId, b.symbol, b.exchange, b.product);
    });
    r.get('/api/holdings', async (req) => ({ holdings: await d.engine.listHoldings(req.userId) }));
    r.get('/api/funds', async (req) => ({ funds: await d.engine.getFunds(req.userId) }));
    r.get('/api/ledger', async (req) => ({ entries: await d.engine.listLedger(req.userId) }));
    r.post('/api/account/reset', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
      await d.engine.resetAccount(req.userId);
      return { ok: true };
    });

    r.get('/api/gtt', async (req) => ({ gtts: await d.engine.listGtts(req.userId) }));
    r.post('/api/gtt', async (req, reply) => reply.status(201).send({ gtt: await d.engine.createGtt(req.userId, req.body) }));
    r.delete('/api/gtt/:id', async (req) => {
      const { id } = parse(z.object({ id: z.string().regex(/^\d+$/) }), req.params);
      return { gtt: await d.engine.deleteGtt(req.userId, id) };
    });

    // Watchlists
    r.get('/api/watchlists', async (req) => {
      const lists = await d.db.q(`SELECT id::text, name, sort FROM watchlists WHERE user_id = $1 ORDER BY sort`, [req.userId]);
      const items = await d.db.q(
        `SELECT i.watchlist_id::text AS wid, i.symbol, i.exchange FROM watchlist_items i JOIN watchlists w ON w.id = i.watchlist_id
         WHERE w.user_id = $1 ORDER BY i.sort, i.symbol`,
        [req.userId],
      );
      return {
        watchlists: lists.map((l: any) => ({
          id: l.id,
          name: l.name,
          items: items.filter((i: any) => i.wid === l.id).map((i: any) => ({ symbol: i.symbol, exchange: i.exchange, name: d.symbols.name(i.symbol) })),
        })),
      };
    });

    const ownList = async (userId: string, id: string) => {
      const [w] = await d.db.q(`SELECT id FROM watchlists WHERE id = $1 AND user_id = $2`, [id, userId]);
      if (!w) throw new EngineError(404, 'Watchlist not found');
    };

    r.post('/api/watchlists/:id/items', async (req, reply) => {
      const { id } = parse(z.object({ id: z.string().regex(/^\d+$/) }), req.params);
      const item = parse(watchlistItemSchema, req.body);
      await ownList(req.userId, id);
      const [{ c, mx }] = await d.db.q(`SELECT COUNT(*)::int AS c, COALESCE(MAX(sort), -1) AS mx FROM watchlist_items WHERE watchlist_id = $1`, [id]);
      if (Number(c) >= MAX_WATCHLIST_ITEMS) throw new EngineError(400, `A watchlist can hold up to ${MAX_WATCHLIST_ITEMS} instruments`);
      await d.db.q(
        `INSERT INTO watchlist_items(watchlist_id, symbol, exchange, sort) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [id, item.symbol, item.exchange, Number(mx) + 1],
      );
      return reply.status(201).send({ ok: true });
    });

    r.delete('/api/watchlists/:id/items/:exchange/:symbol', async (req) => {
      const p = parse(z.object({ id: z.string().regex(/^\d+$/), exchange: z.enum(['NSE', 'BSE']), symbol: z.string().toUpperCase() }), req.params);
      await ownList(req.userId, p.id);
      await d.db.q(`DELETE FROM watchlist_items WHERE watchlist_id = $1 AND symbol = $2 AND exchange = $3`, [p.id, p.symbol, p.exchange]);
      return { ok: true };
    });

    r.put('/api/watchlists/:id/order', async (req) => {
      const { id } = parse(z.object({ id: z.string().regex(/^\d+$/) }), req.params);
      const { items } = parse(z.object({ items: z.array(watchlistItemSchema).max(MAX_WATCHLIST_ITEMS) }), req.body);
      await ownList(req.userId, id);
      await d.db.tx(async (t) => {
        for (let i = 0; i < items.length; i++) {
          await t.q(`UPDATE watchlist_items SET sort = $4 WHERE watchlist_id = $1 AND symbol = $2 AND exchange = $3`, [id, items[i].symbol, items[i].exchange, i]);
        }
      });
      return { ok: true };
    });

    r.patch('/api/watchlists/:id', async (req) => {
      const { id } = parse(z.object({ id: z.string().regex(/^\d+$/) }), req.params);
      const { name } = parse(z.object({ name: z.string().trim().min(1).max(24) }), req.body);
      await ownList(req.userId, id);
      await d.db.q(`UPDATE watchlists SET name = $2 WHERE id = $1`, [id, name]);
      return { ok: true };
    });
  });

  // ───────────── WebSocket: live quotes + private order events ─────────────
  const sockets = new Map<string, Set<{ send: (m: ServerMessage) => void }>>();
  d.bus.on('user', (userId, msg) => sockets.get(userId)?.forEach((s) => s.send(msg)));

  app.get('/ws', { websocket: true, config: { rateLimit: false } }, async (socket, req) => {
    const userId = await auth.verify(req.cookies?.[COOKIE]);
    const subs = new Set<string>();
    const send = (m: ServerMessage) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(m));
    };
    const client = { send };
    const onQuotes = (qs: { key: string }[]) => {
      const mine = qs.filter((q) => subs.has(q.key));
      if (mine.length) send({ type: 'quotes', data: mine as any });
    };
    d.bus.on('quotes', onQuotes as any);
    if (userId) {
      let set = sockets.get(userId);
      if (!set) sockets.set(userId, (set = new Set()));
      set.add(client);
    }
    send({ type: 'market', data: marketStatus(d.clock.now()) });

    socket.on('message', (raw: Buffer) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type === 'ping') return send({ type: 'pong' });
      if (msg.type !== 'subscribe' && msg.type !== 'unsubscribe') return;
      const keys = (Array.isArray(msg.keys) ? msg.keys : []).filter((k) => typeof k === 'string' && isValidKey(k)).slice(0, 200);
      if (msg.type === 'subscribe') {
        const fresh = keys.filter((k) => !subs.has(k));
        if (subs.size + fresh.length > 300) return send({ type: 'notice', level: 'warn', message: 'Subscription limit reached' });
        fresh.forEach((k) => subs.add(k));
        d.hub.subscribe(fresh);
        const cached = d.hub.peekMany(fresh);
        if (cached.length) send({ type: 'quotes', data: cached });
      } else {
        const gone = keys.filter((k) => subs.delete(k));
        d.hub.unsubscribe(gone);
      }
    });

    socket.on('close', () => {
      d.bus.off('quotes', onQuotes as any);
      d.hub.unsubscribe([...subs]);
      if (userId) {
        const set = sockets.get(userId);
        set?.delete(client);
        if (set && set.size === 0) sockets.delete(userId);
      }
    });
  });

  // Market-phase broadcast every minute so clients flip OPEN/CLOSED on time.
  let lastPhase = marketStatus(d.clock.now()).phase;
  const phaseTimer = setInterval(() => {
    const s = marketStatus(d.clock.now());
    if (s.phase !== lastPhase) {
      lastPhase = s.phase;
      for (const set of sockets.values()) set.forEach((c) => c.send({ type: 'market', data: s }));
    }
  }, 15_000);
  app.addHook('onClose', async () => clearInterval(phaseTimer));

  // ───────────── static SPA ─────────────
  if (d.webDist && existsSync(d.webDist)) {
    // Hashed build assets never change -> cache forever. index.html must always
    // be revalidated so a new deploy is picked up immediately.
    await app.register(fastifyStatic, {
      root: d.webDist,
      wildcard: false,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        res.header('cache-control', /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws') || req.url.startsWith('/assets/')) return reply.status(404).send({ error: 'Not found' });
      return reply.header('cache-control', 'no-cache').sendFile('index.html', { cacheControl: false });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'Not found' }));
  }

  return app;
}
