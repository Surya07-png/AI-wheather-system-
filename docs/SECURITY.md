# CivicPulse Security Audit

Scope: `backend/src`, `backend/prisma`, `frontend/`, Docker/Compose configuration and environment handling. This is a practical application-level audit, not a formal penetration test.

## Summary

| Area | Finding | Action taken | Status |
| --- | --- | --- | --- |
| Password storage | Argon2id with `memoryCost=19496`, `timeCost=2`, `parallelism=1` | Verified in `utils/crypto.ts`, `seed.ts` and admin password reset | Hardened / verified |
| JWT secrets | Weak or short secrets would be accepted | `config/env.ts` requires both secrets to be >= 32 chars and fails fast | Fixed |
| Production cookies | `COOKIE_SECURE=false` could leak session cookies over HTTP | `env.cookieSecure` forces `Secure` whenever `NODE_ENV=production`; all issue/clear paths use it | Fixed |
| Cookie configuration | `COOKIE_SAME_SITE=none` without `Secure` is invalid | Env validation rejects that combination | Fixed |
| CSRF | Mutating requests could be forged | Double-submit `cp_csrf` cookie + `X-CSRF-Token`, `crypto.timingSafeEqual`; public auth routes exempt only when no session cookies are present | Verified |
| Refresh tokens | Token theft/reuse | Random 256-bit token stored as SHA-256, rotating refresh JWT, reuse detection revokes all active sessions | Verified |
| Account lockout | Unlimited login attempts | 5 failures lock for 15 minutes with audit events; auth rate limit also applied | Verified |
| Password reset | Token replay | One-time hashed token, 1h expiry, used-at flag and refresh-session revocation in one transaction | Verified |
| Input validation | Untrusted request bodies/params/query | Zod schemas with `.strict()` where appropriate; params/page/limit coerced and bounded | Verified |
| SQL injection | Raw SQL risk | All data access uses Prisma's parameterized query builder; only raw query is `$queryRaw\`SELECT 1\`` for health checks | Verified |
| Rate limiting | Fixed hard-coded limits, no configurability | `API_RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`, `REPORT_RATE_LIMIT_MAX` added; test ceilings kept deterministic | Fixed |
| CORS | Wildcard origin with credentials | Explicit allowlist; wildcard rejected in production | Fixed/hardened |
| Uploads | Oversized or fake images | Multer memory limit (default 5 MB), 1 file, magic-byte detection, EXIF/text stripping, random UUID filenames, `nosniff` on static uploads | Verified |
| Admin authorization | Role escalation on admin routes | `authenticate` + `requireRole('ADMIN')` on all admin routers; citizen role enforced server-side on register; tests assert 403 | Verified |
| Report ownership | Citizen could read others' reports | `/me/reports/:id` scopes by authenticated user and returns 404 for non-owners | Verified |
| Secret leakage | Passwords/tokens in logs or error responses | Pino redaction for cookies, auth headers, password/hash/token fields; production 500 responses are generic | Verified |
| Demo credentials | Default passwords in production | Seed skips unless `SEED_DEMO_DATA=true`; production refuses default demo passwords unless explicitly allowed; seed passwords overridable via env | Fixed |
| Env examples | Real-looking secrets in examples | `.env.example` contains placeholders only; `.env` is gitignored and excluded from Docker build context | Fixed |
| CSV exports | Spreadsheet formula injection | `escapeCsvCell` neutralizes leading `= + - @ tab CR` and quotes cells correctly | Verified |
| Error handling | Multer error text hardcoded to 5 MB | Message now reflects configured `MAX_UPLOAD_BYTES` | Fixed |

## Detailed notes

### Authentication and sessions

- Access JWT: `type=access`, `sub`, `role`, 15m by default (`JWT_ACCESS_EXPIRES_IN`).
- Refresh JWT: `type=refresh`, `sub`, random `jti`, 7 days by default. The same random value is hashed (SHA-256) into `refresh_tokens` so a database leak does not reveal usable tokens.
- `POST /auth/refresh` validates the JWT signature and payload, checks the hashed record, rejects revoked/expired/inactive sessions, rotates the token and detects reuse.
- `POST /auth/logout` revokes the current refresh record and clears cookies with matching `Secure`/`SameSite` options.
- Password reset tokens follow the same hash-only pattern and are single-use.

### CSRF model

`requireCsrf` is mounted on `/api/v1` for all methods. Safe methods (`GET`, `HEAD`, `OPTIONS`) pass through. Unauthenticated public auth endpoints (`login`, `register`, `forgot-password`, `reset-password`) are exempt **only** when no session cookie is present. Every other mutating request must present a cookie/header pair that matches in constant time.

### Authorization boundaries

- `reportsRouter` requires authentication and applies a per-user hourly report limit.
- `/me/*` routes always derive ownership from `req.user.id`.
- All `admin*` routers chain `authenticate` and `requireRole('ADMIN')`.
- `admin/users` cannot be reached by citizens; the Phase 1 and Phase 5 tests assert `403`.

### Uploads and file handling

Multer stores files in memory so nothing is written before validation. `imageSanitizer` inspects magic bytes for JPEG/PNG/WebP, strips EXIF/text chunks and rejects polyglots/fakes. Stored names are random UUIDs with a fixed extension derived from the validated type, not from user input. Local static serving denies dotfiles and sets `X-Content-Type-Options: nosniff`.

### Configuration and containers

- `config/env.ts` is the single validation gateway; invalid config stops startup.
- `.env.example` has placeholder JWT/DB/SMTP/Twilio/S3 values.
- Root `.dockerignore` excludes `.env`, databases, uploads, dependencies and build artifacts from the image context.
- Compose uses an internal bridge network; PostgreSQL is not published to the host by default.
- Database data and uploads use named volumes with restart policy `unless-stopped`.

## Residual risks / operational requirements

These are deployment responsibilities rather than unfixed application bugs:

1. Run behind HTTPS. Production cookies are forced `Secure`; without TLS, browsers will not send them.
2. Keep one API replica for in-process rate limits/overview cache, or externalize both. `JobLock` prevents duplicate weekly/cleanup work but does not distribute `node-cron` schedules.
3. Use S3 (or a shared volume) if multiple API replicas accept uploads.
4. Configure SMTP if password-reset and weekly-report emails are expected; otherwise the mailer uses a local JSON transport and silently captures messages.
5. Rotate secrets and database credentials on a schedule and keep encrypted backups.
6. Use explicit `CORS_ORIGINS` entries when hosting the frontend separately from the API; set `FRONTEND_API_URL` so `/config.js` points clients at the API.
7. Add a WAF/reverse-proxy body limit and monitor 429/403 rates at the edge for public deployments.
