import { z } from 'zod';
import { isOnTick } from './money.ts';
import { SYMBOL_RE } from './instruments.ts';

// Request schemas shared by the order window (client-side validation) and
// the API (authoritative validation). One definition, two enforcement points.

export const MAX_ORDER_QTY = 100_000;
export const MAX_PRICE = 10_00_000;

const price = z.number().finite().min(0).max(MAX_PRICE);

export const placeOrderSchema = z
  .object({
    symbol: z.string().trim().toUpperCase().regex(SYMBOL_RE, 'Invalid symbol'),
    exchange: z.enum(['NSE', 'BSE']),
    side: z.enum(['BUY', 'SELL']),
    orderType: z.enum(['MARKET', 'LIMIT', 'SL', 'SL-M']),
    product: z.enum(['CNC', 'MIS']),
    validity: z.enum(['DAY', 'IOC']).default('DAY'),
    qty: z.number().int('Quantity must be a whole number').min(1, 'Quantity must be at least 1').max(MAX_ORDER_QTY),
    price: price.default(0),
    triggerPrice: price.default(0),
    tag: z.string().trim().max(20).optional(),
  })
  .superRefine((o, ctx) => {
    const needsPrice = o.orderType === 'LIMIT' || o.orderType === 'SL';
    const needsTrigger = o.orderType === 'SL' || o.orderType === 'SL-M';
    if (needsPrice) {
      if (o.price <= 0) ctx.addIssue({ code: 'custom', path: ['price'], message: 'Price is required' });
      else if (!isOnTick(o.price)) ctx.addIssue({ code: 'custom', path: ['price'], message: 'Price must be a multiple of 0.05' });
    }
    if (needsTrigger) {
      if (o.triggerPrice <= 0) ctx.addIssue({ code: 'custom', path: ['triggerPrice'], message: 'Trigger price is required' });
      else if (!isOnTick(o.triggerPrice)) ctx.addIssue({ code: 'custom', path: ['triggerPrice'], message: 'Trigger price must be a multiple of 0.05' });
    }
    if (o.orderType === 'SL' && o.price > 0 && o.triggerPrice > 0) {
      if (o.side === 'BUY' && o.price < o.triggerPrice)
        ctx.addIssue({ code: 'custom', path: ['price'], message: 'For a stop-loss buy, price must be ≥ trigger price' });
      if (o.side === 'SELL' && o.price > o.triggerPrice)
        ctx.addIssue({ code: 'custom', path: ['price'], message: 'For a stop-loss sell, price must be ≤ trigger price' });
    }
    if (o.validity === 'IOC' && (o.orderType === 'SL' || o.orderType === 'SL-M'))
      ctx.addIssue({ code: 'custom', path: ['validity'], message: 'IOC is not allowed for stop-loss orders' });
  });

export type PlaceOrderInput = z.infer<typeof placeOrderSchema>;

export const modifyOrderSchema = z.object({
  qty: z.number().int().min(1).max(MAX_ORDER_QTY).optional(),
  price: price.optional(),
  triggerPrice: price.optional(),
  orderType: z.enum(['MARKET', 'LIMIT', 'SL', 'SL-M']).optional(),
});
export type ModifyOrderInput = z.infer<typeof modifyOrderSchema>;

const gttLeg = z.object({
  triggerPrice: price.refine((p) => p > 0 && isOnTick(p), 'Trigger must be a positive multiple of 0.05'),
  price: price.refine((p) => p > 0 && isOnTick(p), 'Price must be a positive multiple of 0.05'),
  side: z.enum(['BUY', 'SELL']),
  qty: z.number().int().min(1).max(MAX_ORDER_QTY),
});

export const createGttSchema = z
  .object({
    symbol: z.string().trim().toUpperCase().regex(SYMBOL_RE),
    exchange: z.enum(['NSE', 'BSE']),
    type: z.enum(['single', 'oco']),
    legs: z.array(gttLeg).min(1).max(2),
  })
  .superRefine((g, ctx) => {
    if (g.type === 'single' && g.legs.length !== 1) ctx.addIssue({ code: 'custom', path: ['legs'], message: 'Single GTT needs exactly one leg' });
    if (g.type === 'oco') {
      if (g.legs.length !== 2) ctx.addIssue({ code: 'custom', path: ['legs'], message: 'OCO GTT needs two legs' });
      else {
        if (g.legs.some((l) => l.side !== 'SELL')) ctx.addIssue({ code: 'custom', path: ['legs'], message: 'OCO legs must both be SELL (target + stop-loss)' });
        if (g.legs[0].triggerPrice === g.legs[1].triggerPrice) ctx.addIssue({ code: 'custom', path: ['legs'], message: 'OCO triggers must differ' });
      }
    }
  });
export type CreateGttInput = z.infer<typeof createGttSchema>;

export const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name is too short').max(60),
  email: z.string().trim().toLowerCase().max(120).pipe(z.email('Enter a valid email')),
  password: z.string().min(8, 'Use at least 8 characters').max(128),
});
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email')),
  password: z.string().min(1, 'Password is required').max(128),
});

export const watchlistItemSchema = z.object({
  symbol: z.string().trim().toUpperCase().regex(SYMBOL_RE),
  exchange: z.enum(['NSE', 'BSE']),
});

export function firstIssue(err: z.ZodError): string {
  const i = err.issues[0];
  return i ? i.message : 'Invalid input';
}
