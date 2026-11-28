import { mkdirSync } from 'node:fs';
import { buildApp } from './app.ts';
import { systemClock } from './clock.ts';
import { config } from './config.ts';
import { createDb } from './db/index.ts';
import { TradingEngine } from './engine/engine.ts';
import { EventBus } from './events.ts';
import { IpoService } from './market/ipo.ts';
import { QuoteHub } from './market/quoteHub.ts';
import { SymbolMaster } from './market/symbols.ts';
import { YahooProvider } from './market/yahoo.ts';

// Composition root: the only place concrete implementations are chosen.
async function main() {
  if (!config.databaseUrl) mkdirSync(config.pgliteDir, { recursive: true });
  const db = await createDb(config.databaseUrl, config.pgliteDir);
  const bus = new EventBus();
  const provider = new YahooProvider();
  const hub = new QuoteHub(provider, bus, systemClock);
  const engine = new TradingEngine(db, hub, bus, systemClock);
  const symbols = new SymbolMaster(provider);
  const ipos = new IpoService(config.upstoxToken);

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
    jwtSecret: config.jwtSecret,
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

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
