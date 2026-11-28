import { EventEmitter } from 'node:events';
import type { Quote, ServerMessage } from '@dl/shared';

// In-process event bus. Producers (quote hub, engine) don't know about
// sockets; the WebSocket layer subscribes and fans out. To scale to several
// server instances you'd swap this for Redis pub/sub without touching producers.
export interface BusEvents {
  quotes: (quotes: Quote[]) => void;
  user: (userId: string, msg: ServerMessage) => void;
  broadcast: (msg: ServerMessage) => void;
}

export class EventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
  }
  override on<K extends keyof BusEvents>(e: K, l: BusEvents[K]): this {
    return super.on(e, l);
  }
  override off<K extends keyof BusEvents>(e: K, l: BusEvents[K]): this {
    return super.off(e, l);
  }
  override emit<K extends keyof BusEvents>(e: K, ...args: Parameters<BusEvents[K]>): boolean {
    return super.emit(e, ...args);
  }
}
