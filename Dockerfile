# syntax=docker/dockerfile:1

# ---- build: compile client (esbuild + sass) and bundle the server ----
# Output is platform-independent JS/CSS, so run this stage natively on the build
# host: multi-arch builds then compile once instead of again under QEMU emulation.
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/funscript-core/package.json packages/funscript-core/
COPY packages/haptics/package.json packages/haptics/
COPY packages/editor-ui/package.json packages/editor-ui/
COPY packages/server/package.json packages/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---- prod deps: only the server has runtime dependencies (client libs are bundled) ----
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/funscript-core/package.json packages/funscript-core/
COPY packages/haptics/package.json packages/haptics/
COPY packages/editor-ui/package.json packages/editor-ui/
COPY packages/server/package.json packages/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund && rm -rf node_modules/@fse

# ---- runtime ----
FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
ENV NODE_ENV=production \
    MEDIA_ROOT=/media \
    CACHE_DIR=/cache \
    PUBLIC_DIR=/app/dist/public \
    PORT=8080 \
    PUID=1000 \
    PGID=1000
RUN mkdir -p /media /cache && chown node:node /cache
VOLUME ["/media", "/cache"]
EXPOSE 8080
# Declared last on purpose: a build arg is part of the cache key of every later RUN,
# so declaring it earlier re-ran apt-get (ffmpeg, ~175 MB) on every release and
# made users download that layer again for each update.
ARG VERSION=dev
LABEL org.opencontainers.image.title="docker-funscript-editor" \
      org.opencontainers.image.description="Self-hosted web based multi-track funscript editor" \
      org.opencontainers.image.source="https://github.com/lumbar-spine-support/docker-funscript-editor" \
      org.opencontainers.image.licenses="GPL-3.0-or-later" \
      org.opencontainers.image.version="${VERSION}"
ENV APP_VERSION=${VERSION}
# Starts as root only to fix /cache ownership, then drops to PUID:PGID (see entrypoint).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
