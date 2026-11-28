import { create } from 'zustand';
import type { Quote } from '@dl/shared';

// Quotes live outside React Query: they update many times a second and each
// component subscribes to exactly the key it renders, so a tick for RELIANCE
// re-renders only RELIANCE rows.
interface QuoteState {
  quotes: Record<string, Quote>;
  apply: (qs: Quote[]) => void;
}

export const useQuoteStore = create<QuoteState>((set) => ({
  quotes: {},
  apply: (qs) =>
    set((s) => {
      const next = { ...s.quotes };
      for (const q of qs) next[q.key] = q;
      return { quotes: next };
    }),
}));
