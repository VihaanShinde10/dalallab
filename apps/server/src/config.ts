import { fileURLToPath } from 'node:url';
import { setExtraHolidays } from '@dl/shared';

const env = process.env;
export const config = {
  port: Number(env.PORT ?? 8787),
  host: env.HOST ?? '0.0.0.0',
  isProd: env.NODE_ENV === 'production',
  databaseUrl: env.DATABASE_URL || undefined,
  pgliteDir: env.PGLITE_DIR ?? './.data/pglite',
  /** Optional override. In production, when unset, a secret is generated once and kept in the database. */
  jwtSecret: env.JWT_SECRET || undefined,
  upstoxToken: env.UPSTOX_ACCESS_TOKEN || undefined,
  webDist: env.WEB_DIST ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
  allowedOrigins: (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
};

if (env.EXTRA_HOLIDAYS) setExtraHolidays(env.EXTRA_HOLIDAYS.split(','));
