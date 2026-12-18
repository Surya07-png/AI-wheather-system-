# CivicPulse

**AI-powered urban waste and monsoon flood early-warning portal for Mangaluru.**

CivicPulse lets residents report overflowing bins, illegal dumping, blocked drains, waterlogging and fallen trees, while administrators track resolution, issue alerts and receive risk-driven flood forecasts for all eight Mangaluru wards. The portal combines a cookie-authenticated REST API, a PostgreSQL database, Open-Meteo rainfall ingestion, a transparent rule-based risk model, audit logging and automated weekly reporting.

---

## 1. Problem statement

Monsoon flooding in low-lying coastal wards is worsened by blocked drains and uncollected waste. Citizens often have no simple way to report local issues or see whether authorities acted, and administrators lack a single view that combines field reports, rainfall forecasts and historical risk. CivicPulse closes that gap by turning citizen reports and live weather into an operational dashboard with traceable status history and early warnings.

## 2. Objectives

- Provide a lightweight, mobile-friendly portal for citizen issue reporting with photo evidence.
- Give administrators a live dashboard for reports, KPIs, ward risk, alerts and activity.
- Compute explainable ward-level flood risk from rainfall, elevation, drainage backlog and flood history.
- Keep an auditable trail of authentication, report status changes and alert decisions.
- Automate weather refresh, cleanup and Monday weekly reporting in Asia/Kolkata time.
- Ship a reproducible Docker Compose stack backed by PostgreSQL.

## 3. Features

### Citizen portal
- Email/password registration with ward selection and strong password policy.
- Dashboard with ward risk, active alerts, report counts and unread notifications.
- Multi-part report submission with JPEG/PNG/WebP photo upload, EXIF/GPS stripping and random filenames.
- Personal report list, detail timeline and default ward switching.

### Admin portal
- KPI overview with 7-day trend and riskiest wards (short in-memory cache).
- Search, filter, sort, bulk-update and individually resolve reports with status history.
- User management: create users, change roles, disable/unlock accounts and reset passwords.
- Manual city-wide or ward alerts, rainfall simulation mode and on-demand risk recomputation.
- Weekly report generation with CSV and PDF exports.
- Filterable daily activity log backed by `audit_log`.

### Platform
- Cookie-based JWT access tokens (15m) and rotating refresh tokens (7d) stored as SHA-256 hashes.
- Double-submit CSRF protection with timing-safe comparison.
- Argon2id password hashing, account lockout, password reset flow and audit logging.
- Zod validation, Prisma parameterized queries, explicit CORS allowlist and configurable rate limits.
- Open-Meteo ingestion with timeout/retry, stale-data detection and cached fallback readings.
- Explainable rule-based risk model with optional external-model hook.
- PostgreSQL schema, baseline Prisma migration and idempotent demo seed.

## 4. Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | Vanilla JavaScript ES modules, HTML/CSS, Three.js background (CDN) |
| Backend | Node.js 20+, Express 4, TypeScript (ESM/NodeNext) |
| Database | PostgreSQL 16 via Prisma ORM 6 |
| Auth | `jsonwebtoken`, `argon2`, `cookie-parser`, CSRF double-submit |
| Validation | Zod |
| Security | Helmet, CORS, `express-rate-limit`, Multer + image sanitizer |
| Jobs | `node-cron` with `JobLock` DB locking |
| Reports | PDFKit, CSV helper with formula-injection escaping |
| Email/SMS | Nodemailer SMTP, optional Twilio REST |
| Storage | Local disk or S3-compatible object storage |
| Tests | Vitest + Supertest (SQLite test database) |
| Deployment | Docker Compose, PostgreSQL health checks, persistent volumes |

## 5. Repository layout

```text
Civicpulse/
├── backend/
│   ├── Dockerfile                 # Builds API image; also serves ../frontend
│   ├── package.json               # Scripts and dependencies
│   ├── prisma/
│   │   ├── schema.prisma          # PostgreSQL schema (source of truth)
│   │   ├── schema.sqlite.prisma   # Identical schema for fast tests/dev
│   │   ├── migrations/            # Baseline PostgreSQL migration
│   │   └── seed.ts                # Idempotent demo seed
│   ├── src/
│   │   ├── app.ts                 # Express app, middleware and route wiring
│   │   ├── server.ts              # Server startup and graceful shutdown
│   │   ├── config/                # Env, logger, OpenAPI spec
│   │   ├── middleware/            # Auth, CSRF, validation, rate limit, upload, errors
│   │   ├── modules/               # auth, reports, admin, wards, alerts, notifications
│   │   ├── services/              # cron, weekly report, risk engine, mailer, storage, audit
│   │   └── utils/                 # crypto, image sanitizer, timezone, errors
│   └── tests/                     # Phase 1–5 Vitest suites
├── frontend/                      # Static ES-module frontend served by the API
├── docs/
│   ├── ARCHITECTURE.md            # System/flow Mermaid diagrams
│   ├── ER_DIAGRAM.md              # Full database ER diagram
│   ├── DEPLOYMENT.md              # Docker, local and production deployment
│   └── SECURITY.md                # Security audit and findings
├── docker-compose.yml             # api + PostgreSQL with health checks and volumes
├── .env.example                   # Complete placeholder configuration
├── .env                           # Local demo values (gitignored)
└── .dockerignore / .gitignore
```

## 6. Prerequisites

**Docker path (recommended):** Docker Engine 24+ with Compose v2. On Windows 11 Home, WSL2 must be installed and running. No local Node.js or PostgreSQL install is required.

**Local path:** Node.js 20+, npm 10+, PostgreSQL 16, and `openssl` available for Prisma.

## 7. Quick start with Docker

```bash
cp .env.example .env        # already present for local demo; edit for real deployments
# Generate and paste real JWT_ACCESS_SECRET / JWT_REFRESH_SECRET / POSTGRES_PASSWORD
docker compose up --build
```

Open <http://localhost:4000>. Health check: <http://localhost:4000/healthz>. Swagger UI: <http://localhost:4000/api/docs>.

Useful commands:

```bash
docker compose logs -f api
docker compose logs -f db
docker compose exec db psql -U civicpulse -d civicpulse
docker compose ps
docker compose down                  # stop, keep volumes
docker compose down -v               # stop and delete database/uploads volumes
```

The `api` container waits for the `db` health check, runs `prisma migrate deploy`, runs the idempotent seed (when enabled) and then starts the built server. Uploads and PostgreSQL data persist in named volumes. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

> **Demo accounts (local only):** `admin@civicpulse.in` / `Admin@1234` and `asha.rao@civicpulse.in` / `Citizen@123`. Production deployments must set `SEED_DEMO_DATA=false` and strong seed passwords.

## 8. Local development without Docker

```bash
cd backend
npm ci

# Create a PostgreSQL role/database matching backend/.env, then:
npx prisma generate --schema=prisma/schema.prisma
npm run prisma:migrate:deploy
npm run db:seed

npm run dev          # http://localhost:4000
# or
npm run build && npm start
```

`backend/.env` points to `postgresql://civicpulse:civicpulse@localhost:5432/civicpulse?schema=public` by default. The frontend is served by Express from `../frontend`; a separate dev server is not required.

## 9. Environment configuration

Copy `.env.example` to `.env` and fill in every secret. Key groups:

| Group | Variables |
| --- | --- |
| Runtime | `NODE_ENV`, `PORT`, `BACKEND_PORT`, `LOG_LEVEL` |
| Database | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT`, `DATABASE_URL` |
| Auth | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_DAYS`, `COOKIE_SECURE`, `COOKIE_SAME_SITE` |
| Origins | `CORS_ORIGINS`, `FRONTEND_URL`, `FRONTEND_API_URL` |
| Uploads | `STORAGE_DRIVER`, `UPLOAD_DIR`, `MAX_UPLOAD_BYTES`, `S3_*` |
| Email/SMS | `ENABLE_EMAIL`, `SMTP_*`, `ENABLE_TWILIO`, `TWILIO_*` |
| Cron | `CRON_ENABLED`, `CRON_TIMEZONE`, `WEATHER_SYNC_CRON`, `NIGHTLY_CLEANUP_CRON`, `WEEKLY_REPORT_CRON`, `CLEANUP_RETENTION_DAYS` |
| Risk/weather | `RISK_MODEL`, `RISK_MODEL_URL`, `OPEN_METEO_URL`, `WEATHER_STALE_MINUTES` |
| Limits | `API_RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`, `REPORT_RATE_LIMIT_MAX` |
| Seed | `SEED_DEMO_DATA`, `SEED_ADMIN_PASSWORD`, `SEED_CITIZEN_PASSWORD`, `ALLOW_DEFAULT_DEMO_PASSWORDS` |

`JWT_*_SECRET` must each be at least 32 characters. In production, cookies are always `Secure` and `CORS_ORIGINS=*` is rejected. `FRONTEND_API_URL` is served dynamically at `/config.js`; leave it empty when the same Express server hosts the frontend.

## 10. Database and migrations

`backend/prisma/schema.prisma` is the PostgreSQL source of truth (14 models). `backend/prisma/schema.sqlite.prisma` is an identical variant used only by the test suite. The baseline migration lives at `backend/prisma/migrations/20260101000000_init/migration.sql`; apply it with:

```bash
cd backend
npm run prisma:migrate:deploy
```

The seed is idempotent (skips when wards already exist) and creates 8 wards, 5 users, 7 days of sample reports with status history, alerts, weather readings, risk scores, a notification and audit entries. See [docs/ER_DIAGRAM.md](docs/ER_DIAGRAM.md).

## 11. API documentation

- Base URL: `/api/v1`
- Interactive Swagger UI: `/api/docs`
- Health: `GET /healthz`
- Runtime config for static frontend: `GET /config.js`

All state-changing API calls require:

1. `cp_access` and `cp_csrf` cookies obtained from login/register or `GET /api/v1/auth/csrf`.
2. Header `X-CSRF-Token: <cp_csrf value>`.

Main endpoint groups:

- `auth/` — csrf, wards, register, login, refresh, logout, me, forgot/reset password
- `reports/` and `me/` — submit own reports, list/filter own reports, dashboard, ward update
- `wards/` — ward list/details and risk outlook/history
- `alerts/`, `notifications/` — active alerts and user notifications
- `admin/overview`, `admin/activity`, `admin/users`, `admin/reports`, `admin/reports/weekly`, `admin/wards/risk`, `admin/alerts`, `admin/settings`, `admin/risk/recompute`, `admin/simulation`

See Swagger UI for the full request/response catalogue.

## 12. Tests and verification

```bash
cd backend
npx tsc --noEmit       # TypeScript typecheck
npm test               # regenerates SQLite Prisma client, then 31 Vitest tests
npm run build          # production TypeScript build
```

Tests reset an isolated SQLite database via `schema.sqlite.prisma`; they do not require or modify PostgreSQL. The frontend is plain ES modules, so validation consists of syntax checks plus the Phase 5 static-asset suite and an HTTP check that the backend serves every module.

Final regression pass: TypeScript typecheck passed, 31/31 Vitest tests passed across 5 suites, production build passed, and all 7 frontend ES modules passed syntax checks. Earlier in Phase 6, PostgreSQL migration/seed/CRUD/transaction verification passed, and 9/9 live HTTP smoke checks passed on both SQLite and PostgreSQL. `docker compose config --quiet` also passed with Compose v5.8.1.

**Docker runtime is not verified here.** Docker Desktop is installed, but its daemon is unavailable because WSL2 is not installed and this shell cannot elevate to administrator. Therefore `docker compose up --build`, container health, persistent volumes, Docker-served frontend, and in-container auth/export flows remain unverified. Exact Windows commands to finish those checks are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

See the deployment guide for the complete verification log, blocker diagnosis and known limitations.

## 13. Security

See [docs/SECURITY.md](docs/SECURITY.md) for the full audit: Argon2id hashing, JWT rotation/reuse detection, CSRF, validation, SQL-injection protection, rate limits, CORS, upload handling, admin authorization, secret redaction and production guards for demo credentials.

## 14. Documentation

- [Architecture and flow diagrams](docs/ARCHITECTURE.md)
- [Entity-relationship diagram](docs/ER_DIAGRAM.md)
- [Deployment guide](docs/DEPLOYMENT.md)
- [Security audit](docs/SECURITY.md)
