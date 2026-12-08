# Build context: repository root (unobase up --full: the framework's compose.yaml).
# Node runs the TypeScript files directly (type stripping): no build step, only production dependencies.

FROM node:26-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json .npmrc ./
COPY framework/packages/core/package.json framework/packages/core/package.json
COPY framework/packages/auth/package.json framework/packages/auth/package.json
COPY framework/packages/rpc/package.json framework/packages/rpc/package.json
COPY framework/packages/storage/package.json framework/packages/storage/package.json
COPY framework/packages/realtime/package.json framework/packages/realtime/package.json
COPY framework/packages/jobs/package.json framework/packages/jobs/package.json
COPY framework/packages/email/package.json framework/packages/email/package.json
COPY framework/packages/openapi/package.json framework/packages/openapi/package.json
COPY framework/packages/admin/package.json framework/packages/admin/package.json
COPY framework/packages/fastify/package.json framework/packages/fastify/package.json
COPY projects/helpdesk/backend/package.json projects/helpdesk/backend/package.json
RUN npm ci --omit=dev --workspace helpdesk-backend --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# Same layout as the workspace: node_modules/@unobase/<package> links to framework/packages/<package>.
COPY --from=deps /workspace/node_modules node_modules
COPY framework/packages/core/package.json framework/packages/core/package.json
COPY framework/packages/core/src framework/packages/core/src
COPY framework/packages/auth/package.json framework/packages/auth/package.json
COPY framework/packages/auth/src framework/packages/auth/src
COPY framework/packages/rpc/package.json framework/packages/rpc/package.json
COPY framework/packages/rpc/src framework/packages/rpc/src
COPY framework/packages/storage/package.json framework/packages/storage/package.json
COPY framework/packages/storage/src framework/packages/storage/src
COPY framework/packages/realtime/package.json framework/packages/realtime/package.json
COPY framework/packages/realtime/src framework/packages/realtime/src
COPY framework/packages/jobs/package.json framework/packages/jobs/package.json
COPY framework/packages/jobs/src framework/packages/jobs/src
COPY framework/packages/email/package.json framework/packages/email/package.json
COPY framework/packages/email/src framework/packages/email/src
COPY framework/packages/openapi/package.json framework/packages/openapi/package.json
COPY framework/packages/openapi/src framework/packages/openapi/src
COPY framework/packages/admin/package.json framework/packages/admin/package.json
COPY framework/packages/admin/src framework/packages/admin/src
COPY framework/packages/fastify/package.json framework/packages/fastify/package.json
COPY framework/packages/fastify/src framework/packages/fastify/src
COPY framework/packages/core/sql framework/packages/core/sql
COPY framework/packages/openapi/spec framework/packages/openapi/spec
COPY projects/helpdesk/backend/package.json projects/helpdesk/backend/package.json
COPY projects/helpdesk/backend/src projects/helpdesk/backend/src
COPY projects/helpdesk/backend/openapi.yaml projects/helpdesk/backend/openapi.yaml
COPY projects/helpdesk/unobase/db db
# A fixed user id (10001), the owner of the storage volume (docs/backend.md).
RUN addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app \
    && mkdir -p /app/data/storage && chown -R app:app /app/data
ENV UB_DEV_MODE=false \
    UB_BACKEND_PORT=8080 \
    UB_DB_LOCATION=/app/db \
    UB_STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=40 \
    CMD wget -qO- http://127.0.0.1:8080/actuator/health >/dev/null || exit 1
CMD ["node", "projects/helpdesk/backend/src/main.ts"]
