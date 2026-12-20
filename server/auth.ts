import { createHmac, timingSafeEqual } from 'node:crypto';

const TTL_MS = 14 * 24 * 60 * 60 * 1000;

export class Auth {
  private password: string;
  private secret: string;
  constructor(password: string, secret: string) {
    this.password = password;
    this.secret = secret;
  }

  check(password: unknown): boolean {
    if (typeof password !== 'string' || !this.password) return false;
    const a = Buffer.from(createHmac('sha256', this.secret).update(password).digest());
    const b = Buffer.from(createHmac('sha256', this.secret).update(this.password).digest());
    return timingSafeEqual(a, b);
  }

  issue(now = Date.now()): string {
    const body = Buffer.from(JSON.stringify({ exp: now + TTL_MS })).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  verify(token: string | undefined, now = Date.now()): boolean {
    if (!token) return false;
    const [body, sig] = token.split('.');
    if (!body || !sig) return false;
    const expected = this.sign(body);
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
    try {
      return JSON.parse(Buffer.from(body, 'base64url').toString()).exp > now;
    } catch {
      return false;
    }
  }

  private sign(body: string) {
    // Changing the password invalidates every token.
    return createHmac('sha256', `${this.secret}:${this.password}`).update(body).digest('base64url');
  }
}
