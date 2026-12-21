# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
WORKDIR /app
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN HUSKY=0 pnpm install --frozen-lockfile

FROM deps AS build
COPY index.html vite.config.ts tsconfig.json tsconfig.server.json ./
COPY scripts ./scripts
COPY src ./src
COPY server ./server
RUN pnpm run build

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:24-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    STATIC_DIR=./build

RUN addgroup -S vibespin \
    && adduser -S -G vibespin -H -s /sbin/nologin vibespin

COPY --chown=root:vibespin package.json ./
COPY --chown=root:vibespin --from=prod-deps /app/node_modules ./node_modules
COPY --chown=root:vibespin --from=build /app/build ./build
COPY --chown=root:vibespin --from=build /app/dist/server ./dist/server

USER vibespin

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const port = process.env.PORT || 3001; fetch('http://127.0.0.1:' + port + '/api/health').then((r) => { process.exit(r.ok ? 0 : 1); }).catch(() => process.exit(1));"

CMD ["node", "dist/server/index.js"]
