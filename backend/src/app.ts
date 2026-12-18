import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { openApiSpec } from './config/swagger.js';
import { prisma } from './db/prisma.js';
import { requireCsrf } from './middleware/csrf.js';
import { errorHandler } from './middleware/errorHandler.js';
import { apiRateLimiter } from './middleware/rateLimit.js';
import { adminActivityRouter } from './modules/admin/activity.routes.js';
import { adminOverviewRouter } from './modules/admin/overview.routes.js';
import { adminReportsRouter } from './modules/admin/reports.routes.js';
import { adminRiskRouter } from './modules/admin/risk.routes.js';
import { adminUsersRouter } from './modules/admin/users.routes.js';
import { adminWeeklyRouter } from './modules/admin/weekly.routes.js';
import { alertsRouter } from './modules/alerts/alerts.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { meRouter } from './modules/reports/me.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';
import { wardsRouter } from './modules/wards/wards.routes.js';
import { NotFoundError } from './utils/errors.js';

const DEFAULT_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

/**
 * CSP may contain only the configured tile origin. `{s}` is treated as a
 * leftmost subdomain wildcard so providers using a/b/c subdomains still work
 * without opening CSP to unrelated hosts.
 */
function allowedTileOrigins(): string[] {
  if (!env.MAP_TILE_URL) return ['https://tile.openstreetmap.org'];
  try {
    const parsed = new URL(env.MAP_TILE_URL);
    if (parsed.protocol !== 'https:') return ['https://tile.openstreetmap.org'];
    const hostname =
      parsed.hostname === '{s}'
        ? '*'
        : parsed.hostname.startsWith('{s}.')
          ? `*.${parsed.hostname.slice(3)}`
          : parsed.hostname;
    return [`${parsed.protocol}//${hostname}`];
  } catch {
    return ['https://tile.openstreetmap.org'];
  }
}

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          // Only the configured tile origin; standard OSM is the default.
          imgSrc: ["'self'", 'data:', 'blob:', ...allowedTileOrigins()],
          mediaSrc: ["'self'", 'blob:'],
          connectSrc: ["'self'"],
        },
      },
      // Cross-origin map tile requests need the site origin as Referer so
      // public tile providers can identify the calling application.
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || env.corsOriginsList.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error('CORS origin not allowed'));
        }
      },
      credentials: true,
    }),
  );

  app.use(pinoHttp({ logger }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(cookieParser());

  app.get('/healthz', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ok', timestamp: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'unreachable' });
    }
  });

  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  if (env.STORAGE_DRIVER === 'local') {
    app.use(
      '/uploads',
      express.static(path.resolve(env.UPLOAD_DIR), {
        dotfiles: 'deny',
        index: false,
        setHeaders: (res) => {
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Cache-Control', 'public, max-age=86400');
        },
      }),
    );
  }

  const apiV1 = express.Router();
  apiV1.use(apiRateLimiter);
  apiV1.use(requireCsrf);
  apiV1.use('/auth', authRouter);
  apiV1.use('/wards', wardsRouter);
  apiV1.use('/alerts', alertsRouter);
  apiV1.use('/notifications', notificationsRouter);
  apiV1.use('/reports', reportsRouter);
  apiV1.use('/me', meRouter);
  apiV1.use('/admin/overview', adminOverviewRouter);
  apiV1.use('/admin/activity', adminActivityRouter);
  apiV1.use('/admin/reports/weekly', adminWeeklyRouter);
  apiV1.use('/admin/reports', adminReportsRouter);
  apiV1.use('/admin/users', adminUsersRouter);
  apiV1.use('/admin', adminRiskRouter);

  app.use('/api/v1', apiV1);

  app.use('/api', (_req, _res, next) => {
    next(new NotFoundError('API route not found'));
  });

  const frontendDir = path.resolve(process.cwd(), '..', 'frontend');
  if (fs.existsSync(frontendDir)) {
    // Serve runtime configuration so FRONTEND_API_URL can point a separately hosted
    // static frontend at this API without rebuilding frontend assets.
    app.get('/config.js', (_req, res) => {
      const API_BASE = env.FRONTEND_API_URL.replace(/\/$/, '');
      res.setHeader('Cache-Control', 'no-store');
      res.type('application/javascript').send(
        `window.__CIVICPULSE_CONFIG__ = ${JSON.stringify({
          API_BASE,
          TILE_URL: env.MAP_TILE_URL || DEFAULT_TILE_URL,
          TILE_ATTRIBUTION: env.MAP_TILE_ATTRIBUTION || '',
        })};\n`,
      );
    });

    app.use(express.static(frontendDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/uploads') || req.path === '/healthz') {
        next();
        return;
      }
      res.sendFile(path.join(frontendDir, 'index.html'));
    });
  }

  app.use(errorHandler);

  return app;
}
