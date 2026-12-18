# CivicPulse Architecture

This document describes the runtime architecture and the main request/background flows. Diagrams use [Mermaid](https://mermaid.js.org/). The source of truth for persistence is `backend/prisma/schema.prisma` (PostgreSQL).

---

## 1. System architecture

```mermaid
flowchart LR
    Browser["Citizen / Admin browser"] -->|"GET / and static assets"| FE["Express static frontend<br/>(frontend/*.js, CSS, media)"]
    Browser -->|"fetch /api/v1/*<br/>cookies + X-CSRF-Token"| API["Express 4 API<br/>(backend/src/app.ts)"]
    FE -->|"GET /config.js"| API
    API --> MW["Middleware chain<br/>Helmet · CORS · pino · rate limits · CSRF · JWT · Zod"]
    MW --> Routers["Module routers<br/>auth · reports · admin · wards · alerts · notifications"]
    Routers --> Services["Services<br/>risk engine · weekly report · cron · mailer · storage · audit"]
    Services --> Prisma["Prisma Client"]
    Prisma --> PG[("PostgreSQL 16<br/>persistent volume")]
    Services --> Weather["Open-Meteo<br/>hourly precipitation API"]
    Services --> Notify["SMTP / Twilio<br/>(optional)"]
    Services --> Files["Local disk volume<br/>or S3-compatible storage"]
    Cron["node-cron<br/>Asia/Kolkata"] --> Services
```

**Deployment shape:** Docker Compose runs two services on an internal bridge network: `db` (PostgreSQL 16) and `api`. The `api` image contains the compiled TypeScript backend and the static frontend, so a separate frontend container is not required. Persistent volumes hold `postgres_data` and `uploads_data`.

---

## 2. Frontend → API → database communication

```mermaid
sequenceDiagram
    participant B as Browser
    participant E as Express API
    participant M as Middleware
    participant S as Service/Router
    participant P as Prisma
    participant D as PostgreSQL

    B->>E: GET /config.js
    E-->>B: window.__CIVICPULSE_CONFIG__ = { API_BASE }
    B->>E: GET / (index.html, ES modules)
    E-->>B: Static frontend

    B->>E: GET /api/v1/auth/csrf
    E-->>B: Set-Cookie cp_csrf + JSON csrfToken

    B->>E: POST /api/v1/auth/login (cookies + CSRF not required when no session)
    M->>M: Validate body (Zod), rate limit
    S->>P: Find user, verify Argon2id hash
    P->>D: SELECT users / INSERT audit_log
    S-->>E: cp_access + cp_refresh cookies, new cp_csrf
    E-->>B: User + csrfToken

    B->>E: GET or POST /api/v1/... (cp_access cookie, X-CSRF-Token)
    M->>M: JWT verify, CSRF double-submit check, Zod validation
    S->>P: Typed Prisma query
    P->>D: Parameterized SQL
    D-->>P: Rows
    P-->>S: Typed result
    S-->>E: JSON / CSV / PDF
    E-->>B: Response
```

Notes:

- `connectSrc` in the Helmet CSP is `'self'`; the default Docker setup is same-origin.
- For separately hosted static files, set `FRONTEND_API_URL` to the API origin; it is injected into `/config.js`. `CORS_ORIGINS` must include the static origin.
- Every mutating request uses double-submit CSRF: `cp_csrf` cookie value must equal `X-CSRF-Token`.

---

## 3. Authentication and session flow

```mermaid
sequenceDiagram
    participant C as Client
    participant A as authRouter
    participant DB as PostgreSQL
    participant L as Logger/Audit

    C->>A: POST /auth/login { email, password, portalRole? }
    A->>A: authRateLimiter (30 / 15 min in production)
    A->>DB: Find user by unique email
    alt not found or bad password
        A->>DB: Increment failed_login_attempts; lock at 5 for 15 min
        A->>L: LOGIN_FAILED / ACCOUNT_LOCKED
        A-->>C: 401 / 423 generic error
    else password valid, active and role matches portal
        A->>DB: Reset attempts, set last_login_at
        A->>DB: INSERT refresh_tokens(token_hash = SHA-256(random))
        A-->>C: cp_access (JWT 15m), cp_refresh (JWT 7d), cp_csrf
        A->>L: LOGIN
    end

    C->>A: POST /auth/refresh (cp_refresh cookie)
    A->>A: Verify refresh JWT, check type=jti/sub
    A->>DB: Find refresh token by hash
    alt revoked token
        A->>DB: Revoke all active tokens for user (reuse detection)
        A-->>C: 401 + clear cookies
    else valid and unexpired
        A->>DB: Mark current token revoked
        A->>DB: INSERT new hashed refresh token
        A-->>C: New access/refresh/CSRF cookies
    end

    C->>A: POST /auth/logout
    A->>DB: Revoke current refresh token
    A-->>C: Clear all auth cookies
    A->>L: LOGOUT
```

Password reset uses a one-time random token stored only as SHA-256, expires in one hour, marks the token used, resets lockout counters and revokes all active refresh sessions in one Prisma transaction.

---

## 4. Report submission and resolution

```mermaid
sequenceDiagram
    participant Citizen as Citizen browser
    participant API as reportsRouter
    participant Img as Upload middleware + sanitizer
    participant Store as Storage service
    participant DB as PostgreSQL
    participant Admin as Admin browser
    participant Mail as Notification services

    Citizen->>API: POST /reports (multipart: type, severity, ward, description, photo)
    API->>API: authenticate + reportRateLimiter (10/hour) + Zod validation
    API->>Img: Multer memory upload (max 5MB, 1 file)
    Img->>Img: Check magic bytes; strip EXIF/text metadata
    Img->>Store: Save clean buffer with random UUID filename
    API->>DB: INSERT report + report_status_history("open") + audit_log
    API-->>Citizen: 201 report with photoUrl

    Admin->>API: GET /admin/reports (filters, sort, pagination)
    DB-->>Admin: Paginated reports

    Admin->>API: PATCH /admin/reports/:id or /bulk (status, assignee, note)
    API->>API: requireRole(ADMIN) + CSRF
    API->>DB: UPDATE report; INSERT status history; INSERT audit_log
    API->>Mail: Create in-app notification + optional email/SMS
    API-->>Admin: Updated report

    Citizen->>API: GET /me/reports/:id
    API->>DB: Verify ownership; return status history timeline
```

Ownership is enforced on all `/me/reports/:id` reads; non-owners receive `404`. Admin-only routers call `authenticate` followed by `requireRole('ADMIN')`.

---

## 5. Risk calculation and alert flow

```mermaid
flowchart TD
    Cron["WEATHER_SYNC_CRON<br/>default every 30 min"] --> Lock["acquireJobLock<br/>(DB-backed, 10 min TTL)"]
    Manual["Admin POST /admin/risk/recompute"] --> Lock
    Lock --> Weather["fetchOpenMeteoForCoords()<br/>lat/lng per ward, timeout + retry"]
    Weather --> Parse["Parse hourly precipitation<br/>rain24h, next1h, next24h, 48h peak"]
    Parse --> Save["INSERT weather_readings (JSON forecast)"]
    Save --> Risk["recomputeAllWardRisks()"]
    Risk --> Inputs["Inputs: rainfall, elevation,<br/>open drain reports, severe-event history"]
    Inputs --> Model["RuleBasedRiskModel<br/>or RISK_MODEL_URL external model"]
    Model --> Score["INSERT risk_scores<br/>score + level + factor breakdown"]
    Score --> Threshold{"level high or severe<br/>and previous below high?"}
    Threshold -->|yes| Alert["INSERT alerts (source=ai_auto)<br/>dedupe within 6h"]
    Threshold -->|no| Cache["Dashboard reads latest score"]
    Alert --> Notify["Notifications + optional email/SMS"]
    Alert --> Expire["Auto-expire when risk drops"]
    Lock --> Release["releaseJobLock"]
```

Risk bands: `<35` low, `<60` moderate, `<80` high, `>=80` severe. Default factors: forecast intensity 28 pts, past 24h rain 24 pts, elevation 20 pts, unresolved drain/waterlogging reports 20 pts, recent severe events 8 pts. Admin simulation mode temporarily overrides rainfall values and is persisted in `simulation_states`.

---

## 6. Weekly report generation flow

```mermaid
sequenceDiagram
    participant Trigger as Cron / Admin POST /generate
    participant Job as runWeeklyReportJob / generateWeeklyReport
    participant TZ as timezone.ts
    participant DB as PostgreSQL
    participant Build as CSV + PDFKit builders
    participant Mail as SMTP

    Trigger->>Job: Trigger (default Mon 06:00 IST or on-demand)
    Job->>Job: acquireJobLock("weekly_report")
    Job->>TZ: getIstWeekBounds(refDate) => Monday..Sunday IST
    Job->>DB: Aggregate reports, status changes, alerts, audit logs in window
    DB-->>Job: Counts, daily series, by-type, avg fix time
    Job->>DB: UPSERT weekly_reports(summaryJson)
    alt requested or scheduled
        Job->>Build: buildWeeklyReportCsv / buildWeeklyReportPdf
        Job->>Mail: Email admins with attachments (if ENABLE_EMAIL)
    end
    Job->>DB: writeAuditLog("WEEKLY_REPORT_GENERATED")
    Job->>Job: releaseJobLock

    Admin->>DB: GET /admin/reports/weekly?week=YYYY-MM-DD
    Admin->>DB: GET /admin/reports/weekly/:id/export?format=csv|pdf
```

`weekly_reports.week_start` is indexed. CSV cells are escaped against spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR). Report generation and export are admin-only.

---

## 7. Domain boundaries

| Area | Responsibility |
| --- | --- |
| `src/modules/` | HTTP transport, route-level validation, authorization and serialization |
| `src/services/` | Business logic, scheduled jobs, integrations and audit writes |
| `prisma/` | Schema, baseline migration and seed data |
| `frontend/` | Presentation only; holds no auth state in `localStorage`/`sessionStorage` |
| `config/env.ts` | Single validated environment schema; fails fast on invalid configuration |
