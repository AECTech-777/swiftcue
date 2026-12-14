# syntax=docker/dockerfile:1
# The SwiftCue server as a container. Build from the repository root:
#   docker build -f apps/server/Dockerfile -t swiftcue-server .
# Run (data persists in the volume; keys come from the environment):
#   docker run -p 8787:8787 -v swiftcue-data:/data -e OPENAI_API_KEY=... -e OPENAI_MODEL=... swiftcue-server

# ---- Build: bundle the server and @swiftcue/shared into dist/server.mjs ----
FROM node:26-slim AS build
WORKDIR /src
# Manifests first, so the dependency layer is reused until they change.
# npm ci checks every workspace's package.json against the lockfile, so all of them are copied.
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/desktop/package.json apps/desktop/
COPY apps/web/package.json apps/web/
COPY packages/app/package.json packages/app/
COPY packages/engine/package.json packages/engine/
COPY packages/shared/package.json packages/shared/
RUN npm ci --workspace @swiftcue/server --ignore-scripts --no-audit --no-fund
COPY packages/shared packages/shared
COPY apps/server apps/server
RUN npm run build --workspace @swiftcue/server

# ---- Run: Node and one JavaScript file, no node_modules ----
FROM node:26-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    ACCOUNTS_DB=/data/swiftcue.db \
    USAGE_DB=/data/usage.db \
    CRASH_DIR=/data/crashes
WORKDIR /app
# package.json is read for the version /health reports.
COPY --from=build /src/apps/server/package.json ./package.json
COPY --from=build /src/apps/server/dist ./dist
COPY apps/server/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh && mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--enable-source-maps", "dist/server.mjs"]
