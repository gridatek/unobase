# Build context: repository root (see projects/accounts/compose.yaml).
# Node runs the TypeScript files directly (type stripping): no build step, only production dependencies.

FROM node:26-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json .npmrc ./
COPY framework/backend-node/package.json framework/backend-node/package.json
COPY projects/accounts/backend-node/package.json projects/accounts/backend-node/package.json
RUN npm ci --omit=dev --workspace accounts-backend-node --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# Same layout as the workspace: node_modules/@unobase/server links to framework/backend-node.
COPY --from=deps /workspace/node_modules node_modules
COPY framework/backend-node/package.json framework/backend-node/package.json
COPY framework/backend-node/src framework/backend-node/src
COPY framework/spec framework/spec
COPY framework/sql framework/sql
COPY projects/accounts/backend-node/package.json projects/accounts/backend-node/package.json
COPY projects/accounts/backend-node/src projects/accounts/backend-node/src
COPY projects/accounts/db db
COPY projects/accounts/api api
RUN addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app \
    && mkdir -p /app/data/storage && chown -R app:app /app/data
ENV UB_DEV_MODE=false \
    UB_BACKEND_PORT=8080 \
    UB_DB_LOCATION=/app/db \
    UB_API_LOCATION=/app/api \
    UB_STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=40 \
    CMD wget -qO- http://127.0.0.1:8080/actuator/health >/dev/null || exit 1
CMD ["node", "projects/accounts/backend-node/src/main.ts"]
