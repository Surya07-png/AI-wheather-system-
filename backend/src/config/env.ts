import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_DAYS: z.coerce.number().int().positive().default(7),
  CORS_ORIGINS: z.string().default('http://localhost:4000,http://localhost:5173,http://127.0.0.1:4000'),
  CORS_ORIGIN: z.string().optional(),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  FRONTEND_API_URL: z.string().default(''),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  S3_ENDPOINT: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PUBLIC_URL: z.string().optional(),
  ENABLE_EMAIL: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().default('CivicPulse <noreply@civicpulse.in>'),
  ENABLE_TWILIO: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM: z.string().optional(),
  CRON_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  CRON_TIMEZONE: z.string().min(1).default('Asia/Kolkata'),
  WEATHER_SYNC_CRON: z.string().min(1).default('*/30 * * * *'),
  NIGHTLY_CLEANUP_CRON: z.string().min(1).default('30 2 * * *'),
  WEEKLY_REPORT_CRON: z.string().min(1).default('0 6 * * 1'),
  CLEANUP_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  RISK_MODEL: z.enum(['rules', 'external']).default('rules'),
  // An empty assignment (RISK_MODEL_URL=) is the conventional way to leave an
  // optional value unset in .env files. Normalise it (and surrounding whitespace)
  // to `undefined` before URL validation; any non-empty value must still be a
  // syntactically valid URL.
  RISK_MODEL_URL: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || undefined : value),
    z.string().url().optional(),
  ),
  // Optional OSM-based tile provider. Empty means the standard OSM tile server.
  // A provider API key, if any, belongs in this URL as required by that provider's
  // client-side terms; no key is bundled with the application.
  MAP_TILE_URL: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || undefined : value),
    z
      .string()
      .url()
      .refine((value) => value.startsWith('https://'), 'MAP_TILE_URL must use HTTPS')
      .optional(),
  ),
  MAP_TILE_ATTRIBUTION: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || undefined : value),
    z.string().optional(),
  ),
  OPEN_METEO_URL: z.string().url().default('https://api.open-meteo.com/v1/forecast'),
  WEATHER_STALE_MINUTES: z.coerce.number().int().positive().default(60),
  FRONTEND_URL: z.string().default('http://localhost:4000'),
  SEED_DEMO_DATA: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  SEED_ADMIN_PASSWORD: z.string().optional(),
  SEED_CITIZEN_PASSWORD: z.string().optional(),
  ALLOW_DEFAULT_DEMO_PASSWORDS: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  LOG_LEVEL: z.string().default('info'),
  API_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(180),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  REPORT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment variables');
}

const isProd = parsed.data.NODE_ENV === 'production';
// Cookies must always be Secure in production, even if COOKIE_SECURE is omitted or false.
const cookieSecure = isProd || parsed.data.COOKIE_SECURE === true;
const corsOriginsList = (parsed.data.CORS_ORIGIN || parsed.data.CORS_ORIGINS)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (parsed.data.COOKIE_SAME_SITE === 'none' && !cookieSecure) {
  throw new Error('COOKIE_SAME_SITE=none requires Secure cookies (set COOKIE_SECURE=true or NODE_ENV=production)');
}

if (isProd && corsOriginsList.includes('*')) {
  throw new Error('CORS_ORIGINS cannot be "*" in production when credentials are enabled');
}

export const env = {
  ...parsed.data,
  cookieSecure,
  corsOriginsList,
  isProd,
  isTest: parsed.data.NODE_ENV === 'test',
};
