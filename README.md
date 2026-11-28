# DalalLab: paper trading for NSE & BSE

**Live:** https://dalallab.onrender.com (free tier: the first visit after ~15 idle minutes takes ~50 s to wake)

Practise trading Indian equities with **₹10,00,000 of virtual money per account**. It uses live market prices, a real order lifecycle (market, limit, SL and SL-M orders; CNC and MIS products; AMO, IOC and GTT) and the same charges a discount broker would deduct.

> Built for learning. No real money, orders or securities are involved. Nothing here is investment advice.

---

## Features

| Area | What you get |
|---|---|
| **Market data** | Live NSE & BSE quotes streamed over WebSocket, plus NIFTY 50, SENSEX, BANK NIFTY, NIFTY IT, MIDCAP 100 and INDIA VIX. Search covers the full NSE equity list |
| **Orders** | MARKET, LIMIT, SL, SL-M · CNC (delivery) and MIS (intraday, 5× leverage) · DAY and IOC validity · After-Market Orders · modify and cancel |
| **Risk checks** | Margin and funds checks, holdings checks for delivery sells, price band (±20%), stop-trigger sanity, MIS blocked after 3:20 PM |
| **Automation** | Intraday auto square-off at 3:20 PM (₹50 + GST fee), end-of-day expiry, AMO execution at 9:15 AM, GTT single and OCO (target + stop-loss) |
| **Portfolio** | Holdings (T1 tracking, P&L, day change), positions (MTM), funds (margin breakdown), full ledger statement, tradebook with per-trade charges |
| **Charges** | STT, exchange transaction charges, SEBI fee, stamp duty, GST, DP charges and intraday brokerage, itemised per trade |
| **Charts** | Candles, bars, line and area · 1m to 1M timeframes · SMA, EMA, Bollinger, VWAP, Supertrend, RSI, MACD · your trades shown as markers and your open orders as price lines |
| **Drawing tools** | Trend line, ray, horizontal and vertical lines, parallel channel, rectangle, Fibonacci retracement, price/percent measure, text notes · select, drag, recolour, delete, undo · magnet snaps to candle OHLC · saved per stock and anchored to time/price, so they survive zoom and timeframe changes · Alt+T/R/H/V/C/B/F/M/N shortcuts |
| **Fundamentals** | Market cap, P/E, P/B, ROE, D/E, margins, growth, quarterly and yearly financials, shareholding, analyst consensus, company profile |
| **News** | Market headlines (Economic Times, Mint) · latest news on every stock page · a "My stocks" feed covering all holdings and watchlists, tagged by stock · relevance filtering removes loose matches, quote pages and social posts · headlines link to the original publisher |
| **IPOs** | Ongoing, upcoming, closed and listed issues (needs an Upstox API token, see below) |
| **UX** | Dark and light themes, keyboard shortcuts (`/` search, `B`/`S` on a hovered row, `Enter`/`Esc` in the order window), draggable order window, drag-to-reorder watchlists, mobile layout |

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React 19 + Vite SPA]
    WSC[Socket manager<br/>ref-counted subs, auto-reconnect]
    QS[(Quote store<br/>zustand)]
    RQ[(Server-state cache<br/>TanStack Query)]
  end
  subgraph Server["Node server (Fastify) — one origin"]
    API[REST API<br/>auth · orders · portfolio]
    WSS[WebSocket gateway]
    BUS{{Event bus}}
    HUB[QuoteHub<br/>fan-in poller + cache]
    ENG[Trading engine<br/>OMS · matching · scheduler]
  end
  DB[(PostgreSQL)]
  YF[(Market data provider<br/>Yahoo Finance)]
  UP[(Upstox IPO API)]

  UI -- HTTPS JSON --> API
  WSC <-- quotes / order events --> WSS
  WSC --> QS
  API --> RQ
  API --> ENG
  ENG <--> DB
  HUB -- batched polls --> YF
  HUB -- changed quotes --> BUS
  BUS --> ENG
  BUS --> WSS
  ENG -- post-commit events --> BUS
  API --> UP
```

**Monorepo layout**

```
packages/shared   domain core: types, charges, margin, position maths, market calendar,
                  indicators, request schemas (used by BOTH client and server)
apps/server       Fastify API + WebSocket + trading engine + market data
apps/web          React UI
```

### System design concepts used, and where to find them

1. **Shared domain core** (`packages/shared`). The order schema, margin formula and charge calculator are one codebase. The order window's estimate always matches what the server charges, and validation can't drift between client and server.

2. **Fan-in / fan-out market data** (`apps/server/src/market/quoteHub.ts`). A thousand users watching RELIANCE cause one upstream poll per cycle. The hub reference-counts subscriptions, polls the union in batches of 50, diffs against its cache and publishes only the quotes that changed. Concurrent requests for the same symbol share one in-flight fetch (the "single-flight" pattern). When the upstream fails it backs off exponentially with jitter and serves stale data rather than nothing.

3. **Provider abstraction** (`market/provider.ts`). The engine depends on a `MarketDataProvider` interface, not on Yahoo. A licensed tick feed (Kite Connect, Upstox, TrueData) can plug in without touching the engine or the UI. This is the dependency-inversion principle.

4. **Pessimistic locking for money** (`engine/engine.ts`). Every write for a user runs in one transaction that first runs `SELECT … FOR UPDATE` on that user's account row. Locks are always taken in the same order (account, then order), so deadlocks can't happen, and two simultaneous orders can never spend the same rupee. A regression test fires 5 parallel orders that can only afford 3.

5. **Never hold locks across the network.** Quotes are fetched *before* the transaction opens. Holding a row lock while waiting on an HTTP call is a classic way to take a system down.

6. **Idempotency keys.** The order window generates one key per ticket and sends it as an `Idempotency-Key` header. A double click, a retry after a timeout or a flaky network can't create two orders, because of the unique index `(user_id, idempotency_key)`.

7. **Transactional outbox (lite).** WebSocket events are collected during a transaction and published only after `COMMIT`, so a client never sees an order fill that later rolls back.

8. **Ledger-based accounting.** Cash is never "set". Every movement (trade value, charges, intraday P&L, fees) is an append-only ledger row carrying the running balance. A test asserts `SUM(ledger) == account cash`.

9. **Idempotent, state-driven schedulers.** Square-off, expiry and AMO activation don't run "at 15:20". They ask what should be true right now and fix whatever isn't. Running a job twice is a no-op, and after downtime (for example a sleeping free-tier server) the first tick catches up. Tests pin the clock with an injectable `Clock`.

10. **In-memory order book index.** Open orders are indexed by instrument in memory, so each tick checks only the orders for that symbol (O(k), not O(all orders)). The database stays the source of truth: every fill re-reads the order `FOR UPDATE` before acting.

11. **Stateless auth.** A signed JWT sits in an `httpOnly`, `SameSite=Lax` cookie, so XSS can't read it. An Origin check on mutating requests blocks CSRF. A `token_version` column enables "log out of all devices". Login runs bcrypt even for unknown emails, so attackers can't enumerate accounts.

12. **Resilient client.** A single WebSocket per tab with reference-counted subscriptions, exponential-backoff reconnect, heartbeat and automatic re-subscribe. Optimistic watchlist updates roll back on error. Lazy-loaded routes recover from stale chunks after a deploy.

### Scaling path (beyond one instance)

- Replace the in-process `EventBus` with Redis pub/sub so several web nodes share quotes and user events.
- Run the matching engine as its own worker, partitioned by symbol. A Postgres advisory lock (or a lease) makes sure exactly one worker runs the scheduler.
- Move quotes to a push-based licensed feed. `QuoteHub.ingest()` already accepts pushed quotes.
- Add read replicas for portfolio and statement queries, and keep writes on the primary.

---

## Data sources and honest limitations

- **Prices, charts and fundamentals** come from Yahoo Finance's public endpoints, polled every 2 seconds during market hours. They are near-real-time, not exchange tick-by-tick. Truly real-time NSE/BSE data needs a paid licence; plug a licensed feed into `MarketDataProvider` to get it.
- **Market depth (bid/ask ladder)** isn't available from free sources, so orders fill at the last traded price, and limit orders fill at LTP when it is at or better than your limit. Orders fill completely (no partial fills).
- **News** comes from publisher RSS feeds and Google News search. Only headlines, publisher summaries and links are shown, never article text. Publishers that reject identified (non-browser) clients are left out rather than worked around.
- **IPOs:** NSE's IPO endpoints sit behind bot protection and are deliberately not scraped. The IPO page uses Upstox's official IPO API. Set `UPSTOX_ACCESS_TOKEN` to enable it.
- **Holidays:** the 2026 NSE calendar is built in. Add future years with `EXTRA_HOLIDAYS`.
- F&O (futures and options) is not simulated yet.

---

## Running locally

```bash
npm install
npm run build -w @dl/web      # build the UI once
npm start                     # http://localhost:8787 (uses an embedded Postgres in ./.data)
```

For UI development with hot reload, run the server (`npm run dev -w @dl/server`) and Vite (`npm run dev -w @dl/web`, then open http://localhost:5173).

## Tests

```bash
npm test
```

There are 206 regression tests:
- **Domain maths:** charges, average-cost P&L (including a 200-run randomised property test), market calendar, indicators against textbook values, and validation.
- **Engine:** run against a real Postgres (PGlite) with a pinned clock and a scripted price feed. Covers every order type, margin and leverage, concurrency, idempotency, GTT, AMO, square-off, expiry, downtime catch-up and T1 settlement.
- **HTTP API and WebSocket:** auth, CSRF, validation, ownership, watchlists, streaming and private events.
- **News:** feed parsing (RSS/Atom, CDATA, entities), sanitising hostile feeds (script and `javascript:` links), de-duplication, relevance and source filters, rate-limit backoff and partial-outage resilience.
- **Chart drawings:** time-to-bar mapping (including gaps and future space), fractional bar positions, hit-testing, Fibonacci levels, the measure tool and magnet snapping.

## Deploying

Production runs as **one Render web service** (API + WebSocket + static UI on one origin, Singapore) backed by **Supabase Postgres** (Singapore):

- The app connects through Supabase's IPv4 session pooler as a dedicated least-privilege role (`dalallab_app`). Its tables live in a private `dalallab` schema that Supabase's auto-generated REST API cannot see.
- The session-signing secret is generated on first boot and stored in the database (`app_secrets`), so no secret is copied through deploy tooling. `JWT_SECRET` overrides it if set.
- Every push to `main` auto-deploys. `render.yaml` describes the same setup as a Blueprint, and a `Dockerfile` is included for any other container host.
- Yahoo rate-limits its cookie/crumb handshake from cloud IPs, so the provider has a circuit breaker and crumb-free fallbacks for quotes (spark) and fundamentals (fundamentals-timeseries).
