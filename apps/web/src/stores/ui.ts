import { create } from 'zustand';
import type { Exchange, Order, OrderType, Product, Side } from '@dl/shared';

export interface OrderTicket {
  symbol: string;
  exchange: Exchange;
  side: Side;
  modify?: Order;
  preset?: { qty?: number; product?: Product; orderType?: OrderType; price?: number; triggerPrice?: number };
}

export interface GttTicket {
  symbol: string;
  exchange: Exchange;
  side: Side;
  qty?: number;
}

export interface Toast {
  id: number;
  kind: 'success' | 'error' | 'info' | 'warn';
  title: string;
  body?: string;
}

interface UiState {
  ticket: OrderTicket | null;
  gtt: GttTicket | null;
  toasts: Toast[];
  dark: boolean;
  openTicket: (t: OrderTicket) => void;
  closeTicket: () => void;
  openGtt: (t: GttTicket) => void;
  closeGtt: () => void;
  toast: (t: Omit<Toast, 'id'>) => void;
  dismiss: (id: number) => void;
  toggleTheme: () => void;
}

let toastId = 0;

export const useUi = create<UiState>((set, get) => ({
  ticket: null,
  gtt: null,
  toasts: [],
  dark: document.documentElement.classList.contains('dark'),
  openTicket: (ticket) => set({ ticket }),
  closeTicket: () => set({ ticket: null }),
  openGtt: (gtt) => set({ gtt }),
  closeGtt: () => set({ gtt: null }),
  toast: (t) => {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...t, id }] }));
    setTimeout(() => get().dismiss(id), t.kind === 'error' ? 7000 : 4500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
  toggleTheme: () => {
    const dark = !get().dark;
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('dl-theme', dark ? 'dark' : 'light');
    } catch {
      /* private mode */
    }
    set({ dark });
  },
}));
