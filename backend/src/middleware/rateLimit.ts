import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // Keep the high test ceiling so the existing lockout/rate-limit suites stay deterministic.
  max: env.isTest ? 200 : env.AUTH_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Please try again later.',
    },
  },
});

export const reportRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: env.REPORT_RATE_LIMIT_MAX,
  keyGenerator: (req) => (req.user ? `user:${req.user.id}` : req.ip || 'anon'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: `Rate limit exceeded: maximum ${env.REPORT_RATE_LIMIT_MAX} reports per hour.`,
    },
  },
});

export const apiRateLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: env.isTest ? 1000 : env.API_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please slow down.',
    },
  },
});
