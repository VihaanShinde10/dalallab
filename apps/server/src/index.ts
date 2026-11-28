import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { buildApp } from './app.ts';
import { systemClock } from './clock.ts';
import { config } from './config.ts';
import { createDb } from './db/index.ts';
import { TradingEngine } from './engine/engine.ts';
import { EventBus } from './events.ts';
import { IpoService } from './market/ipo.ts';
import { NewsService } from './market/news.ts';
import { QuoteHub } from './market/quoteHub.ts';
import { SymbolMaster } from './market/symbols.ts';
import { YahooProvider } from './market/yahoo.ts';

// Composition root: the only place concrete implementations are chosen.
async function main() {
  if (!config.databaseUrl) mkdirSync(config.pgliteDir, { recursive: true });
  const db = await createDb(config.databaseUrl, config.pgliteDir);
  const jwtSecret = config.jwtSecret ?? (await loadOrCreateSecret(db, 'jwt'));
  const bus = new EventBus();
  const provider = new YahooProvider();
  const hub = new QuoteHub(provider, bus, systemClock);
  const engine = new TradingEngine(db, hub, bus, systemClock);
  const symbols = new SymbolMaster(provider);
  const ipos = new IpoService(config.upstoxToken);
  const news = new NewsService();
  // Keep market headlines warm so the first visitor never waits on publishers.
  const warmNews = () => void news.market().catch(() => {});
  warmNews();
  setInterval(warmNews, 4 * 60_000).unref();

  await engine.init();
  void symbols.load();
  hub.start();
  engine.startScheduler();

  const app = await buildApp({
    db,
    bus,
    clock: systemClock,
    hub,
    engine,
    provider,
    symbols,
    ipos,
    news,
    jwtSecret,
    secureCookies: config.isProd,
    allowedOrigins: config.allowedOrigins,
    webDist: config.webDist,
    logger: config.isProd,
  });
  await app.listen({ port: config.port, host: config.host });
  console.log(`DalalLab server on http://localhost:${config.port} (db: ${db.kind})`);

  const shutdown = async () => {
    hub.stop();
    engine.stop();
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

/**
 * Signing secret generated on first boot and stored in the database, so it
 * survives restarts and is shared by every instance without being copied
 * through deploy tooling. ON CONFLICT makes concurrent first boots safe.
 */
async function loadOrCreateSecret(db: Awaited<ReturnType<typeof createDb>>, name: string): Promise<string> {
  await db.q(`INSERT INTO app_secrets(name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`, [name, randomBytes(48).toString('hex')]);
  const [row] = await db.q<{ value: string }>(`SELECT value FROM app_secrets WHERE name = $1`, [name]);
  return row.value;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
