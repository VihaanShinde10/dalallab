import type { ClientMessage, MarketStatus, ServerMessage } from '@dl/shared';
import { useQuoteStore } from '../stores/quotes';

// One WebSocket per tab, shared by every component.
//  - reference-counted subscriptions (10 rows showing RELIANCE = 1 subscription)
//  - auto-reconnect with exponential backoff + jitter
//  - re-subscribes everything after reconnect
//  - heartbeat so dead connections are detected quickly
type Handler = (m: ServerMessage) => void;

class SocketManager {
  private ws: WebSocket | null = null;
  private refs = new Map<string, number>();
  private handlers = new Set<Handler>();
  private retry = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lastPong = Date.now();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  status: 'connecting' | 'open' | 'closed' = 'closed';
  private statusListeners = new Set<(s: SocketManager['status']) => void>();
  market: MarketStatus | null = null;

  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    this.setStatus('connecting');
    ws.onopen = () => {
      this.retry = 0;
      this.lastPong = Date.now();
      this.setStatus('open');
      const keys = [...this.refs.keys()];
      if (keys.length) this.send({ type: 'subscribe', keys });
      this.heartbeat = setInterval(() => {
        if (Date.now() - this.lastPong > 45_000) ws.close();
        else this.send({ type: 'ping' });
      }, 20_000);
    };
    ws.onmessage = (ev) => {
      let m: ServerMessage;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      this.lastPong = Date.now();
      if (m.type === 'quotes') useQuoteStore.getState().apply(m.data);
      if (m.type === 'market') this.market = m.data;
      this.handlers.forEach((h) => h(m));
    };
    ws.onclose = () => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      this.setStatus('closed');
      if (this.ws !== ws) return;
      const delay = Math.min(15_000, 500 * 2 ** this.retry++) * (0.8 + Math.random() * 0.4);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    };
  }

  /** Reconnect so the server re-reads the session cookie (after login/logout). */
  reconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const old = this.ws;
    this.ws = null;
    old?.close();
    this.connect();
  }

  private setStatus(s: SocketManager['status']) {
    this.status = s;
    this.statusListeners.forEach((l) => l(s));
  }

  onStatus(l: (s: SocketManager['status']) => void) {
    this.statusListeners.add(l);
    return () => void this.statusListeners.delete(l);
  }

  private send(m: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  subscribe(keys: string[]) {
    const fresh: string[] = [];
    for (const k of keys) {
      const c = this.refs.get(k) ?? 0;
      this.refs.set(k, c + 1);
      if (c === 0) fresh.push(k);
    }
    if (fresh.length) this.send({ type: 'subscribe', keys: fresh });
  }

  unsubscribe(keys: string[]) {
    const gone: string[] = [];
    for (const k of keys) {
      const c = (this.refs.get(k) ?? 0) - 1;
      if (c <= 0) {
        this.refs.delete(k);
        gone.push(k);
      } else this.refs.set(k, c);
    }
    if (gone.length) this.send({ type: 'unsubscribe', keys: gone });
  }

  on(h: Handler) {
    this.handlers.add(h);
    return () => void this.handlers.delete(h);
  }
}

export const socket = new SocketManager();
