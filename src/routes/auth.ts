import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';

const COOKIE_NAME = 'sk_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function parseCookies(header?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function signToken(exp: number, secret: string): string {
  const payload = String(exp);
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyToken(token: string | undefined, secret: string): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, providedSig] = parts;
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;

  const expectedSig = crypto.createHmac('sha256', secret).update(expStr).digest('hex');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function timingSafePasswordEquals(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function createAuthLayer(adminPassword?: string) {
  const authEnabled = Boolean(adminPassword && adminPassword.length > 0);
  const sessionSecret = crypto
    .createHash('sha256')
    .update(`signkeeper-session:${adminPassword || 'disabled'}`)
    .digest('hex');

  const router = Router();

  router.get('/auth/status', (req: Request, res: Response) => {
    if (!authEnabled) {
      res.json({ authEnabled: false, authenticated: true });
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const authenticated = verifyToken(cookies[COOKIE_NAME], sessionSecret);
    res.json({ authEnabled: true, authenticated });
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    if (!authEnabled || !adminPassword) {
      res.json({ ok: true, authEnabled: false });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!timingSafePasswordEquals(password, adminPassword)) {
      res.status(401).json({ error: '管理密码不正确' });
      return;
    }

    const exp = Date.now() + SESSION_TTL_MS;
    const token = signToken(exp, sessionSecret);
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
    );
    res.json({ ok: true, authEnabled: true });
  });

  router.post('/auth/logout', (_req: Request, res: Response) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  const requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    if (!authEnabled) {
      next();
      return;
    }
    if (req.path === '/health' || req.path.startsWith('/auth/')) {
      next();
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    if (!verifyToken(cookies[COOKIE_NAME], sessionSecret)) {
      res.status(401).json({ error: '请先输入管理密码登录' });
      return;
    }
    next();
  };

  return { router, requireAuth, authEnabled };
}
