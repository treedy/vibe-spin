# Stage 1: Install dependencies and build frontend SPA + Hono backend
FROM node:24-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@10.30.3 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN HUSKY=0 pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY src/ ./src/
COPY server/ ./server/
COPY scripts/ ./scripts/

RUN pnpm run build \
  && pnpm prune --prod --ignore-scripts

# Stage 2: Minimal runtime image serving both the SPA and /api/* backend
FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    STATIC_DIR=/app/build

WORKDIR /app

RUN useradd --no-create-home --shell /usr/sbin/nologin vibespin

COPY --from=builder --chown=root:vibespin /app/package.json ./
COPY --from=builder --chown=root:vibespin /app/node_modules ./node_modules
COPY --from=builder --chown=root:vibespin /app/dist/server ./dist/server
COPY --from=builder --chown=root:vibespin /app/build ./build

USER vibespin

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist/server/index.js"]
