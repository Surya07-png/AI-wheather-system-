import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import { authenticate, signAccessToken, UserRole } from '../../middleware/auth.js';
import { issueCsrfCookie } from '../../middleware/csrf.js';
import { authRateLimiter } from '../../middleware/rateLimit.js';
import { validateBody } from '../../middleware/validate.js';
import { writeAuditLog } from '../../services/audit.js';
import { sendEmail } from '../../services/mailer.js';
import { hashPassword, randomToken, sha256, verifyPassword } from '../../utils/crypto.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  LockedError,
  UnauthorizedError,
} from '../../utils/errors.js';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from './auth.schemas.js';

export const authRouter = Router();

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

interface RefreshJwtPayload {
  sub: string;
  jti: string;
  type: 'refresh';
}

function setAuthCookies(res: Response, accessToken: string, refreshToken: string): string {
  res.cookie('cp_access', accessToken, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/',
    maxAge: 15 * 60 * 1000,
  });

  res.cookie('cp_refresh', refreshToken, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/v1/auth',
    maxAge: env.JWT_REFRESH_EXPIRES_DAYS * 24 * 60 * 60 * 1000,
  });

  return issueCsrfCookie(res);
}

function clearAuthCookies(res: Response): void {
  res.clearCookie('cp_access', { path: '/', secure: env.cookieSecure, sameSite: env.COOKIE_SAME_SITE });
  res.clearCookie('cp_refresh', {
    path: '/api/v1/auth',
    secure: env.cookieSecure,
    sameSite: env.COOKIE_SAME_SITE,
  });
  res.clearCookie('cp_csrf', { path: '/', secure: env.cookieSecure, sameSite: env.COOKIE_SAME_SITE });
}

async function createSessionTokens(
  user: { id: number; role: UserRole },
  req: Request,
  res: Response,
): Promise<string> {
  const rawRefresh = randomToken(32);
  const tokenHash = sha256(rawRefresh);
  const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 24 * 60 * 60 * 1000);

  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt,
      ip: req.ip ?? null,
      userAgent: req.get('user-agent')?.slice(0, 255) ?? null,
    },
  });

  const accessToken = signAccessToken(user);
  const refreshJwt = jwt.sign(
    { sub: String(user.id), jti: rawRefresh, type: 'refresh' },
    env.JWT_REFRESH_SECRET,
    { expiresIn: `${env.JWT_REFRESH_EXPIRES_DAYS}d` },
  );

  return setAuthCookies(res, accessToken, refreshJwt);
}

function serializeUser(u: {
  id: number;
  name: string;
  email: string;
  role: string;
  wardId: number | null;
  phone: string | null;
  ward?: { id: number; name: string; elevationM: number; lat: number; lng: number } | null;
}) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    wardId: u.wardId,
    wardName: u.ward?.name ?? null,
    phone: u.phone,
  };
}

authRouter.get('/csrf', (_req, res) => {
  const csrfToken = issueCsrfCookie(res);
  res.json({ csrfToken });
});

authRouter.get('/wards', async (_req, res, next) => {
  try {
    const rows = await prisma.ward.findMany({
      where: { isOfficial: true },
      orderBy: [{ kgisWardNo: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        officialName: true,
        kgisWardNo: true,
        elevationM: true,
      },
    });
    const items = rows.map((w) => ({ ...w, wardNo: w.kgisWardNo }));
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/register', authRateLimiter, validateBody(registerSchema), async (req, res, next) => {
  try {
    const { name, email, password, wardId, phone } = req.body as {
      name: string;
      email: string;
      password: string;
      wardId: number;
      phone?: string;
    };

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictError('That email is already registered');
    }

    const ward = await prisma.ward.findUnique({ where: { id: wardId } });
    if (!ward) {
      throw new BadRequestError('Selected ward does not exist');
    }

    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        role: 'CITIZEN', // Always enforced server-side
        wardId: ward.id,
        phone: phone || null,
        lastLoginAt: new Date(),
      },
      include: { ward: true },
    });

    const csrfToken = await createSessionTokens({ id: user.id, role: 'CITIZEN' }, req, res);

    await writeAuditLog({
      userId: user.id,
      role: user.role,
      action: 'SIGNUP',
      entity: 'user',
      entityId: user.id,
      metadata: { wardId: ward.id, wardName: ward.name },
      ip: req.ip,
    });

    res.status(201).json({
      user: serializeUser(user),
      csrfToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authRateLimiter, validateBody(loginSchema), async (req, res, next) => {
  try {
    const { email, password, portalRole } = req.body as {
      email: string;
      password: string;
      portalRole?: UserRole;
    };

    const user = await prisma.user.findUnique({
      where: { email },
      include: { ward: true },
    });

    if (!user) {
      await writeAuditLog({
        userId: null,
        role: 'ANONYMOUS',
        action: 'LOGIN_FAILED',
        entity: 'user',
        metadata: { email, reason: 'not_found' },
        ip: req.ip,
      });
      throw new UnauthorizedError('Invalid email or password');
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await writeAuditLog({
        userId: user.id,
        role: user.role,
        action: 'LOGIN_LOCKED',
        entity: 'user',
        entityId: user.id,
        ip: req.ip,
      });
      throw new LockedError(
        `Account temporarily locked due to repeated failed attempts. Try again after ${user.lockedUntil.toISOString()}`,
      );
    }

    const valid = await verifyPassword(user.passwordHash, password);
    if (!valid) {
      const nextAttempts = user.failedLoginAttempts + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
      const lockedUntil = shouldLock ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000) : null;

      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: shouldLock ? 0 : nextAttempts,
          lockedUntil,
        },
      });

      await writeAuditLog({
        userId: user.id,
        role: user.role,
        action: shouldLock ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
        entity: 'user',
        entityId: user.id,
        metadata: { attempts: nextAttempts },
        ip: req.ip,
      });

      if (shouldLock) {
        throw new LockedError(
          `Account locked for ${LOCKOUT_MINUTES} minutes after ${MAX_FAILED_ATTEMPTS} failed login attempts`,
        );
      }
      throw new UnauthorizedError('Invalid email or password');
    }

    if (!user.isActive) {
      throw new ForbiddenError('This account has been disabled by an administrator');
    }

    if (portalRole && user.role !== portalRole) {
      throw new ForbiddenError(
        user.role === 'ADMIN'
          ? 'Please use the Admin sign-in tab for administrator accounts'
          : 'This account does not have administrator access',
      );
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
      include: { ward: true },
    });

    const csrfToken = await createSessionTokens(
      { id: updated.id, role: updated.role as UserRole },
      req,
      res,
    );

    await writeAuditLog({
      userId: updated.id,
      role: updated.role,
      action: 'LOGIN',
      entity: 'user',
      entityId: updated.id,
      ip: req.ip,
    });

    res.json({
      user: serializeUser(updated),
      csrfToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', async (req, res, next) => {
  try {
    const rawJwt = req.cookies?.cp_refresh as string | undefined;
    if (!rawJwt) {
      throw new UnauthorizedError('Refresh token missing');
    }

    let decoded: RefreshJwtPayload;
    try {
      decoded = jwt.verify(rawJwt, env.JWT_REFRESH_SECRET) as RefreshJwtPayload;
    } catch {
      clearAuthCookies(res);
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    if (decoded.type !== 'refresh' || !decoded.jti || !decoded.sub) {
      clearAuthCookies(res);
      throw new UnauthorizedError('Invalid refresh token payload');
    }

    const tokenHash = sha256(decoded.jti);
    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: { include: { ward: true } } },
    });

    if (!stored) {
      clearAuthCookies(res);
      throw new UnauthorizedError('Refresh token not recognized');
    }

    if (stored.revokedAt) {
      // Reuse detection: revoke all active refresh tokens for this user
      await prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      clearAuthCookies(res);
      throw new UnauthorizedError('Refresh token has been revoked');
    }

    if (stored.expiresAt <= new Date() || !stored.user.isActive) {
      clearAuthCookies(res);
      throw new UnauthorizedError('Session expired or user inactive');
    }

    await prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });

    const csrfToken = await createSessionTokens(
      { id: stored.user.id, role: stored.user.role as UserRole },
      req,
      res,
    );

    res.json({
      user: serializeUser(stored.user),
      csrfToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    const rawJwt = req.cookies?.cp_refresh as string | undefined;
    let userId: number | null = req.user?.id ?? null;
    let role = req.user?.role ?? 'ANONYMOUS';

    if (rawJwt) {
      try {
        const decoded = jwt.verify(rawJwt, env.JWT_REFRESH_SECRET) as RefreshJwtPayload;
        if (decoded.jti) {
          const tokenHash = sha256(decoded.jti);
          const stored = await prisma.refreshToken.findUnique({
            where: { tokenHash },
            include: { user: { select: { id: true, role: true } } },
          });
          if (stored) {
            userId = stored.user.id;
            role = stored.user.role;
            await prisma.refreshToken.update({
              where: { id: stored.id },
              data: { revokedAt: new Date() },
            });
          }
        }
      } catch {
        // Ignore expired/invalid refresh cookie on logout
      }
    }

    clearAuthCookies(res);

    if (userId) {
      await writeAuditLog({
        userId,
        role,
        action: 'LOGOUT',
        entity: 'user',
        entityId: userId,
        ip: req.ip,
      });
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { ward: true },
    });
    if (!user) {
      throw new UnauthorizedError('User not found');
    }
    const csrfToken = req.cookies?.cp_csrf || issueCsrfCookie(res);
    res.json({ user: serializeUser(user), csrfToken });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/forgot-password', authRateLimiter, validateBody(forgotPasswordSchema), async (req, res, next) => {
  try {
    const { email } = req.body as { email: string };
    const user = await prisma.user.findUnique({ where: { email } });

    if (user && user.isActive) {
      const rawToken = randomToken(32);
      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: sha256(rawToken),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });

      const resetUrl = `${env.FRONTEND_URL}/?resetToken=${rawToken}`;
      await sendEmail({
        to: user.email,
        subject: 'CivicPulse Password Reset',
        text: `Hello ${user.name},\n\nUse this link within 1 hour to reset your CivicPulse password:\n${resetUrl}\n\nIf you did not request this, ignore this email.`,
      });

      await writeAuditLog({
        userId: user.id,
        role: user.role,
        action: 'PASSWORD_RESET_REQUEST',
        entity: 'user',
        entityId: user.id,
        ip: req.ip,
      });
    }

    res.json({
      message: 'If an active account with that email exists, a password reset link has been sent.',
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/reset-password', authRateLimiter, validateBody(resetPasswordSchema), async (req, res, next) => {
  try {
    const { token, newPassword } = req.body as { token: string; newPassword: string };
    const tokenHash = sha256(token);

    const record = await prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!record || record.usedAt || record.expiresAt <= new Date()) {
      throw new BadRequestError('Invalid or expired password reset token');
    }

    const passwordHash = await hashPassword(newPassword);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: record.userId },
        data: {
          passwordHash,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      }),
      prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
      prisma.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await writeAuditLog({
      userId: record.userId,
      role: record.user.role,
      action: 'PASSWORD_RESET',
      entity: 'user',
      entityId: record.userId,
      ip: req.ip,
    });

    res.json({ message: 'Password has been reset successfully. You may now sign in.' });
  } catch (err) {
    next(err);
  }
});
