# CivicPulse Entity-Relationship Diagram

Source of truth: `backend/prisma/schema.prisma` (PostgreSQL). Column names below match the generated migration. `schema.sqlite.prisma` is an identical test-only variant.

## Full diagram

```mermaid
erDiagram
    WARD ||--o{ USER : "users.ward_id"
    WARD ||--o{ REPORT : "reports.ward_id"
    WARD |o--o{ ALERT : "alerts.ward_id (nullable)"
    WARD ||--o{ WEATHER_READING : "weather_readings.ward_id"
    WARD ||--o{ RISK_SCORE : "risk_scores.ward_id"

    USER ||--o{ REPORT : "reports.user_id"
    USER ||--o{ REFRESH_TOKEN : "refresh_tokens.user_id"
    USER ||--o{ PASSWORD_RESET_TOKEN : "password_reset_tokens.user_id"
    USER ||--o{ REPORT_STATUS_HISTORY : "report_status_history.changed_by"
    USER |o--o{ ALERT : "alerts.created_by (nullable)"
    USER |o--o{ AUDIT_LOG : "audit_log.user_id (nullable)"
    USER ||--o{ NOTIFICATION : "notifications.user_id"

    REPORT ||--o{ REPORT_STATUS_HISTORY : "report_status_history.report_id"

    WARD {
        int id PK
        string name UK
        float elevation_m
        float lat
        float lng
        int population
    }

    USER {
        int id PK
        string name
        string email UK
        string password_hash
        string role "ADMIN or CITIZEN, default CITIZEN"
        int ward_id FK
        string phone
        boolean is_active "default true"
        int failed_login_attempts "default 0"
        datetime locked_until
        datetime created_at "default now()"
        datetime last_login_at
    }

    REFRESH_TOKEN {
        int id PK
        int user_id FK
        string token_hash UK "SHA-256 of random token"
        datetime expires_at
        datetime revoked_at
        string ip
        string user_agent
        datetime created_at
    }

    PASSWORD_RESET_TOKEN {
        int id PK
        int user_id FK
        string token_hash UK "SHA-256 of emailed token"
        datetime expires_at
        datetime used_at
        datetime created_at
    }

    REPORT {
        int id PK
        int user_id FK
        int ward_id FK
        string type "overflowing_bin | illegal_dumping | blocked_drain | waterlogging | fallen_tree"
        int severity "1-3"
        string description
        string photo_url
        float lat
        float lng
        string status "open | in_progress | resolved, default open"
        string assigned_to
        datetime created_at
        datetime updated_at
        datetime resolved_at
    }

    REPORT_STATUS_HISTORY {
        int id PK
        int report_id FK
        string old_status
        string new_status
        int changed_by FK
        string note
        datetime created_at
    }

    ALERT {
        int id PK
        int ward_id FK "nullable = all wards"
        string level "low | moderate | high | severe"
        string message
        string source "manual | ai_auto, default manual"
        int created_by FK "nullable = system"
        datetime created_at
        datetime expires_at
    }

    WEATHER_READING {
        int id PK
        int ward_id FK
        float rain_mm_24h
        float rain_mm_next_1h
        json forecast_json "hourly points and summary"
        datetime fetched_at
    }

    RISK_SCORE {
        int id PK
        int ward_id FK
        int score "0-100"
        string level "low | moderate | high | severe"
        json factors_json "factor breakdown and explanation"
        datetime computed_at
    }

    AUDIT_LOG {
        int id PK
        int user_id FK "nullable = anonymous"
        string role
        string action
        string entity
        string entity_id
        json metadata_json
        string ip
        datetime created_at
    }

    WEEKLY_REPORT {
        int id PK
        datetime week_start "Monday 00:00 IST"
        datetime week_end "Sunday 23:59:59.999 IST"
        json summary_json "full WeeklyReportSummary"
        datetime generated_at
    }

    NOTIFICATION {
        int id PK
        int user_id FK
        string type
        string title
        string body
        datetime read_at
        datetime created_at
    }

    JOB_LOCK {
        string name PK "weather_risk | nightly_cleanup | weekly_report"
        string locked_by "PID + UUID instance id"
        datetime locked_until "TTL"
        datetime updated_at
    }

    SIMULATION_STATE {
        int id PK "fixed id = 1"
        float rain_mm_24h
        datetime active_until
        int created_by "logical admin user id; no FK constraint"
        datetime created_at
    }
```

## Referential actions

| Relationship | On parent delete |
| --- | --- |
| `User.ward` (`users.ward_id`) | `SET NULL` |
| `RefreshToken.user`, `PasswordResetToken.user`, `Report.user`, `Notification.user` | `CASCADE` |
| `Report.ward`, `WeatherReading.ward`, `RiskScore.ward` | `CASCADE` |
| `ReportStatusHistory.report`, `ReportStatusHistory.user` | `CASCADE` |
| `Alert.ward`, `Alert.user`, `AuditLog.user` | `SET NULL` |

`SimulationState.created_by` is stored as an integer but does not have a Prisma relation/FK; it is treated as a logical admin reference.

## Unique constraints and indexes

| Table | Unique | Indexes |
| --- | --- | --- |
| `wards` | `name` | — |
| `users` | `email` | `ward_id`, `role` |
| `refresh_tokens` | `token_hash` | `user_id` |
| `password_reset_tokens` | `token_hash` | `user_id` |
| `reports` | — | `user_id`, `(ward_id, status)`, `status`, `created_at` |
| `report_status_history` | — | `report_id` |
| `alerts` | — | `(ward_id, created_at)` |
| `weather_readings` | — | `(ward_id, fetched_at)` |
| `risk_scores` | — | `(ward_id, computed_at)` |
| `audit_log` | — | `created_at`, `user_id`, `action` |
| `weekly_reports` | — | `week_start` |
| `notifications` | — | `(user_id, created_at)` |
| `job_locks` | `name` (PK) | — |
| `simulation_states` | `id` (PK) | — |

## Notes

- `Report`, `Alert`, `User.role`, `AuditLog.action` and risk levels are validated in application code with Zod/enums rather than PostgreSQL `CHECK` constraints. See `docs/SECURITY.md`.
- JSON columns (`forecast_json`, `factors_json`, `summary_json`, `metadata_json`) are Prisma `Json` fields; application code casts them to typed interfaces.
- The baseline migration is `backend/prisma/migrations/20260101000000_init/migration.sql` and includes all tables, keys, indexes and foreign keys above.
