import { useEffect, useMemo } from 'react';
import type { Quote } from '@dl/shared';
import { socket } from '../lib/ws';
import { useQuoteStore } from '../stores/quotes';

/** Subscribe to live quotes for the given keys while the component is mounted. */
export function useLiveKeys(keys: string[]) {
  const sig = keys.join('|');
  useEffect(() => {
    const list = sig ? sig.split('|') : [];
    if (!list.length) return;
    socket.subscribe(list);
    return () => socket.unsubscribe(list);
  }, [sig]);
}

export function useQuote(key: string | null | undefined): Quote | undefined {
  useLiveKeys(key ? [key] : []);
  return useQuoteStore((s) => (key ? s.quotes[key] : undefined));
}

export function useQuotes(keys: string[]): Record<string, Quote | undefined> {
  useLiveKeys(keys);
  const sig = keys.join('|');
  const quotes = useQuoteStore((s) => s.quotes);
  return useMemo(() => {
    const out: Record<string, Quote | undefined> = {};
    for (const k of sig ? sig.split('|') : []) out[k] = quotes[k];
    return out;
  }, [quotes, sig]);
}
