# Build context is the repository root (see docker-compose.yml).
# The backend container also serves the static frontend from /app/frontend.
FROM node:20-bookworm-slim

WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/*

# Install dependencies first for better layer caching. Dev dependencies are
# required at runtime for `prisma migrate deploy` and `tsx prisma/seed.ts`.
COPY backend/package.json backend/package-lock.json ./backend/
WORKDIR /app/backend
RUN npm ci --no-audit --no-fund

COPY backend/ ./
COPY frontend/ ../frontend/

# A syntactically valid URL is needed to generate the PostgreSQL client.
# Compose overrides DATABASE_URL at container runtime.
ARG DATABASE_URL=postgresql://civicpulse:civicpulse@db:5432/civicpulse?schema=public
ENV DATABASE_URL=${DATABASE_URL}

RUN npm run prisma:generate:pg \
 && npm run build \
 && chmod +x /app/backend/docker-entrypoint.sh \
 && mkdir -p /app/backend/uploads /app/frontend \
 && chown -R node:node /app

EXPOSE 4000

# Start as root only so the entrypoint can fix ownership on a mounted volume,
# then it drops privileges and execs the app as the non-root "node" user.
ENTRYPOINT ["sh", "/app/backend/docker-entrypoint.sh"]
# Migrations and the idempotent seed run before the API starts.
CMD ["sh", "-c", "npm run prisma:migrate:deploy && npm run db:seed && node dist/server.js"]