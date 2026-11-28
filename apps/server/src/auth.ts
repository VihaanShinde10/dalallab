import bcrypt from 'bcryptjs';
import { jwtVerify, SignJWT } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db/index.ts';

// Stateless sessions: a signed JWT in an httpOnly, SameSite=Lax cookie.
// httpOnly keeps it away from JavaScript (XSS can't steal it); SameSite plus
// the Origin check in app.ts blocks cross-site request forgery.
// token_version lets us revoke every session for a user (e.g. "log out everywhere").

export const COOKIE = 'dl_session';
const TTL_SECONDS = 7 * 24 * 3600;

export class Auth {
  private key: Uint8Array;
  constructor(
    secret: string,
    private db: Db,
    private secureCookies: boolean,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  hash(password: string) {
    return bcrypt.hash(password, 10);
  }

  verifyPassword(password: string, hash: string) {
    return bcrypt.compare(password, hash);
  }

  async sign(userId: string, tokenVersion: number) {
    return new SignJWT({ v: tokenVersion })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(`${TTL_SECONDS}s`)
      .sign(this.key);
  }

  async verify(token: string | undefined): Promise<string | null> {
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      if (!payload.sub) return null;
      const [u] = await this.db.q(`SELECT token_version FROM users WHERE id = $1`, [payload.sub]);
      if (!u || Number(u.token_version) !== Number(payload.v)) return null;
      return payload.sub;
    } catch {
      return null;
    }
  }

  setCookie(reply: FastifyReply, token: string) {
    reply.setCookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secureCookies,
      path: '/',
      maxAge: TTL_SECONDS,
    });
  }

  clearCookie(reply: FastifyReply) {
    reply.clearCookie(COOKIE, { path: '/' });
  }

  userIdFrom(req: FastifyRequest): Promise<string | null> {
    return this.verify(req.cookies?.[COOKIE]);
  }
}
