import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import path from 'path';
import type {NextFunction, Request, Response} from 'express';
import {
  DatabaseNotConfiguredError,
  getDb,
  withTransaction,
} from './src/server/db.ts';

interface AuthenticatedUser {
  id: number;
  username: string;
  email: string;
  balanceSyp: number;
  createdAt: string;
}

interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
  tokenHash?: string;
}

const USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,30}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SESSION_DAYS = 7;

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function mapUserRow(row: {
  id: number;
  username: string;
  email: string;
  balance_syp: string | number;
  created_at: Date | string;
}): AuthenticatedUser {
  return {
    id: Number(row.id),
    username: row.username,
    email: row.email,
    balanceSyp: Number(row.balance_syp),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

async function sendResetEmailIfConfigured(
  toEmail: string,
  code: string,
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return false;

  const fromAddress =
    process.env.RESEND_FROM_EMAIL?.trim() || 'Nexin-Store <onboarding@resend.dev>';

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromAddress,
      to: [toEmail],
      subject: 'رمز إعادة تعيين كلمة المرور - Nexin-Store',
      text: `رمز إعادة تعيين كلمة المرور الخاص بك في Nexin-Store هو: ${code}\nهذا الرمز صالح لمدة 15 دقيقة.`,
    }),
  });

  return response.ok;
}

async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawToken = extractBearerToken(req);
    if (!rawToken) {
      res.status(401).json({error: 'يرجى تسجيل الدخول أولاً'});
      return;
    }

    const tokenHash = hashToken(rawToken);
    const db = await getDb();
    const result = await db.query(
      `
      SELECT u.id, u.username, u.email, u.balance_syp, u.created_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > NOW()
      LIMIT 1
      `,
      [tokenHash],
    );

    if (result.rows.length === 0) {
      res.status(401).json({error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول'});
      return;
    }

    req.user = mapUserRow(result.rows[0]);
    req.tokenHash = tokenHash;
    next();
  } catch (err) {
    next(err);
  }
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(import.meta.dirname, 'dist');

  app.set('trust proxy', 1);
  app.use(express.json({limit: '64kb'}));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      dbConfigured: Boolean(process.env.DATABASE_URL?.trim()),
    });
  });

  app.post('/api/auth/register', async (req, res, next) => {
    try {
      const username =
        typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : '';
      const password =
        typeof req.body?.password === 'string' ? req.body.password : '';

      if (!USERNAME_REGEX.test(username)) {
        res.status(400).json({
          error:
            'اسم المستخدم يجب أن يكون بين 3 و30 حرفاً (أحرف إنجليزية، أرقام، أو _ . - فقط)',
        });
        return;
      }

      if (!EMAIL_REGEX.test(email) || email.length > 254) {
        res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
        return;
      }

      if (password.length < 8 || password.length > 128) {
        res.status(400).json({
          error: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل',
        });
        return;
      }

      const usernameLower = username.toLowerCase();
      const passwordHash = hashPassword(password);
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(
        Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000,
      );

      const user = await withTransaction(async (client) => {
        const existing = await client.query(
          `SELECT username_lower, email FROM users WHERE username_lower = $1 OR email = $2 LIMIT 1`,
          [usernameLower, email],
        );

        if (existing.rows.length > 0) {
          const match = existing.rows[0];
          if (match.username_lower === usernameLower) {
            throw Object.assign(new Error('اسم المستخدم مستخدم بالفعل'), {
              statusCode: 409,
            });
          }
          throw Object.assign(new Error('البريد الإلكتروني مسجل مسبقاً'), {
            statusCode: 409,
          });
        }

        const inserted = await client.query(
          `
          INSERT INTO users (username, username_lower, email, password_hash, balance_syp)
          VALUES ($1, $2, $3, $4, 0)
          RETURNING id, username, email, balance_syp, created_at
          `,
          [username, usernameLower, email, passwordHash],
        );

        const createdUser = mapUserRow(inserted.rows[0]);

        await client.query(
          `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
          [tokenHash, createdUser.id, expiresAt],
        );

        await client.query(
          `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
          [
            createdUser.id,
            'مرحباً بك في Nexin-Store',
            'تم إنشاء حسابك بنجاح وحفظ بياناتك بأمان.',
          ],
        );

        return createdUser;
      });

      res.status(201).json({token: rawToken, user});
    } catch (err) {
      const statusCode = (err as {statusCode?: number})?.statusCode;
      if (statusCode === 409) {
        res.status(409).json({error: (err as Error).message});
        return;
      }
      const pgCode = (err as {code?: string; constraint?: string})?.code;
      const constraint = (err as {constraint?: string})?.constraint ?? '';
      if (pgCode === '23505') {
        const message = constraint.includes('username')
          ? 'اسم المستخدم مستخدم بالفعل'
          : 'البريد الإلكتروني مسجل مسبقاً';
        res.status(409).json({error: message});
        return;
      }
      next(err);
    }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const identifier =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier.trim().toLowerCase()
          : '';
      const password =
        typeof req.body?.password === 'string' ? req.body.password : '';

      if (!identifier || !password) {
        res.status(400).json({
          error: 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور',
        });
        return;
      }

      const db = await getDb();
      const result = await db.query(
        `
        SELECT id, username, email, password_hash, balance_syp, created_at
        FROM users
        WHERE username_lower = $1 OR email = $1
        LIMIT 1
        `,
        [identifier],
      );

      if (result.rows.length === 0) {
        crypto.scryptSync(password, 'dummy_salt_nexin_store', 64);
        res.status(401).json({error: 'بيانات الدخول غير صحيحة'});
        return;
      }

      const row = result.rows[0];
      if (!verifyPassword(password, row.password_hash)) {
        res.status(401).json({error: 'بيانات الدخول غير صحيحة'});
        return;
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(
        Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000,
      );

      await db.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
        [tokenHash, row.id, expiresAt],
      );

      res.json({token: rawToken, user: mapUserRow(row)});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const db = await getDb();
      if (req.tokenHash) {
        await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [
          req.tokenHash,
        ]);
      }
      res.json({ok: true});
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({user: req.user});
  });

  app.post('/api/auth/forgot-password', async (req, res, next) => {
    try {
      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : '';

      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
        return;
      }

      const db = await getDb();
      const userResult = await db.query(
        `SELECT id, email FROM users WHERE email = $1 LIMIT 1`,
        [email],
      );

      if (userResult.rows.length > 0) {
        const userId = userResult.rows[0].id;
        const resetCode = crypto.randomBytes(4).toString('hex').toUpperCase();
        const codeHash = hashToken(resetCode);
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

        await withTransaction(async (client) => {
          await client.query(
            `UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
            [userId],
          );
          await client.query(
            `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
            [userId, codeHash, expiresAt],
          );
        });

        await sendResetEmailIfConfigured(email, resetCode).catch((mailErr) => {
          console.error('Failed to send password reset email:', mailErr);
        });
      }

      res.json({
        message:
          'إذا كان البريد الإلكتروني مسجلاً لدينا، تم إرسال رمز إعادة تعيين كلمة المرور.',
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/reset-password', async (req, res, next) => {
    try {
      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : '';
      const code =
        typeof req.body?.code === 'string'
          ? req.body.code.trim().toUpperCase()
          : '';
      const newPassword =
        typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
        return;
      }

      if (!code || code.length < 6) {
        res.status(400).json({error: 'يرجى إدخال رمز التحقق'});
        return;
      }

      if (newPassword.length < 8 || newPassword.length > 128) {
        res.status(400).json({
          error: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل',
        });
        return;
      }

      const codeHash = hashToken(code);
      const newPasswordHash = hashPassword(newPassword);

      const updated = await withTransaction(async (client) => {
        const tokenRes = await client.query(
          `
          SELECT prt.id AS token_id, u.id AS user_id
          FROM password_reset_tokens prt
          JOIN users u ON u.id = prt.user_id
          WHERE u.email = $1
            AND prt.token_hash = $2
            AND prt.used_at IS NULL
            AND prt.expires_at > NOW()
          ORDER BY prt.created_at DESC
          LIMIT 1
          `,
          [email, codeHash],
        );

        if (tokenRes.rows.length === 0) {
          return false;
        }

        const {token_id: tokenId, user_id: userId} = tokenRes.rows[0];

        await client.query(
          `UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1`,
          [tokenId],
        );
        await client.query(
          `UPDATE users SET password_hash = $1 WHERE id = $2`,
          [newPasswordHash, userId],
        );
        await client.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);

        return true;
      });

      if (!updated) {
        res.status(400).json({error: 'رمز الاستعادة غير صحيح أو منتهي الصلاحية'});
        return;
      }

      res.json({
        message: 'تم تحديث كلمة المرور بنجاح، يمكنك تسجيل الدخول الآن.',
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/account/summary', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const db = await getDb();
      const userId = req.user!.id;

      const [txRes, ordersRes, notifRes] = await Promise.all([
        db.query(
          `SELECT id, amount_syp, type, note, created_at FROM transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [userId],
        ),
        db.query(
          `SELECT id, title, amount_syp, status, created_at FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [userId],
        ),
        db.query(
          `SELECT id, title, body, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [userId],
        ),
      ]);

      res.json({
        user: req.user,
        transactions: txRes.rows.map((r) => ({
          id: Number(r.id),
          amountSyp: Number(r.amount_syp),
          type: r.type,
          note: r.note,
          createdAt: new Date(r.created_at).toISOString(),
        })),
        orders: ordersRes.rows.map((r) => ({
          id: Number(r.id),
          title: r.title,
          amountSyp: Number(r.amount_syp),
          status: r.status,
          createdAt: new Date(r.created_at).toISOString(),
        })),
        notifications: notifRes.rows.map((r) => ({
          id: Number(r.id),
          title: r.title,
          body: r.body,
          isRead: Boolean(r.is_read),
          createdAt: new Date(r.created_at).toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/wallet/deposit', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const rawAmount = Number(req.body?.amount);
      if (
        !Number.isSafeInteger(rawAmount) ||
        rawAmount <= 0 ||
        rawAmount > 100_000_000
      ) {
        res.status(400).json({error: 'يرجى إدخال مبلغ إيداع صحيح بالليرة السورية'});
        return;
      }

      const userId = req.user!.id;

      const result = await withTransaction(async (client) => {
        const updatedUser = await client.query(
          `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2 RETURNING balance_syp`,
          [rawAmount, userId],
        );

        const tx = await client.query(
          `INSERT INTO transactions (user_id, amount_syp, type, note) VALUES ($1, $2, 'deposit', 'إيداع رصيد') RETURNING id, amount_syp, type, note, created_at`,
          [userId, rawAmount],
        );

        const notif = await client.query(
          `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3) RETURNING id, title, body, is_read, created_at`,
          [
            userId,
            'تم شحن الرصيد',
            `تمت إضافة ${rawAmount.toLocaleString('en-US')} SYP إلى رصيدك.`,
          ],
        );

        return {
          balanceSyp: Number(updatedUser.rows[0].balance_syp),
          transaction: {
            id: Number(tx.rows[0].id),
            amountSyp: Number(tx.rows[0].amount_syp),
            type: tx.rows[0].type,
            note: tx.rows[0].note,
            createdAt: new Date(tx.rows[0].created_at).toISOString(),
          },
          notification: {
            id: Number(notif.rows[0].id),
            title: notif.rows[0].title,
            body: notif.rows[0].body,
            isRead: Boolean(notif.rows[0].is_read),
            createdAt: new Date(notif.rows[0].created_at).toISOString(),
          },
        };
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.patch(
    '/api/notifications/:id/read',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) {
          res.status(400).json({error: 'معرّف الإشعار غير صالح'});
          return;
        }

        const db = await getDb();
        await db.query(
          `UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2`,
          [id, req.user!.id],
        );

        res.json({ok: true});
      } catch (err) {
        next(err);
      }
    },
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'المسار غير موجود'});
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DatabaseNotConfiguredError) {
      res.status(503).json({
        error: 'قاعدة البيانات غير متصلة بعد. يرجى ضبط DATABASE_URL في متغيرات البيئة.',
      });
      return;
    }
    console.error('Server error:', err);
    res.status(500).json({error: 'حدث خطأ في الخادم، يرجى المحاولة لاحقاً'});
  });

  const isDev =
    process.env.NODE_ENV !== 'production' &&
    process.env.npm_lifecycle_event !== 'start';

  if (isDev) {
    const {createServer} = await import('vite');
    const vite = await createServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Nexin-Store server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
