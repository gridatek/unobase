# Build context: repository root (see projects/demo/compose.yaml).
# Node runs the TypeScript files directly (type stripping): no build step, only production dependencies.

FROM node:26-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json .npmrc ./
COPY framework/client/package.json framework/client/package.json
COPY framework/core/package.json framework/core/package.json
COPY framework/auth/package.json framework/auth/package.json
COPY framework/rpc/package.json framework/rpc/package.json
COPY framework/storage/package.json framework/storage/package.json
COPY framework/realtime/package.json framework/realtime/package.json
COPY framework/jobs/package.json framework/jobs/package.json
COPY framework/email/package.json framework/email/package.json
COPY framework/openapi/package.json framework/openapi/package.json
COPY framework/admin/package.json framework/admin/package.json
COPY framework/server/package.json framework/server/package.json
COPY projects/demo/backend/package.json projects/demo/backend/package.json
# Only this app's dependencies (hono, postgres, ...): not the frontend's or the test tools.
RUN npm ci --omit=dev --workspace demo-backend --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# Same layout as the workspace: node_modules/@unobase/<package> links to framework/<package>.
COPY --from=deps /workspace/node_modules node_modules
COPY framework/core/package.json framework/core/package.json
COPY framework/core/src framework/core/src
COPY framework/auth/package.json framework/auth/package.json
COPY framework/auth/src framework/auth/src
COPY framework/rpc/package.json framework/rpc/package.json
COPY framework/rpc/src framework/rpc/src
COPY framework/storage/package.json framework/storage/package.json
COPY framework/storage/src framework/storage/src
COPY framework/realtime/package.json framework/realtime/package.json
COPY framework/realtime/src framework/realtime/src
COPY framework/jobs/package.json framework/jobs/package.json
COPY framework/jobs/src framework/jobs/src
COPY framework/email/package.json framework/email/package.json
COPY framework/email/src framework/email/src
COPY framework/openapi/package.json framework/openapi/package.json
COPY framework/openapi/src framework/openapi/src
COPY framework/admin/package.json framework/admin/package.json
COPY framework/admin/src framework/admin/src
COPY framework/server/package.json framework/server/package.json
COPY framework/server/src framework/server/src
COPY framework/sql framework/sql
COPY framework/spec framework/spec
COPY projects/demo/backend/package.json projects/demo/backend/package.json
COPY projects/demo/backend/src projects/demo/backend/src
COPY projects/demo/db db
COPY projects/demo/api api
# A fixed user id (10001), the owner of the storage volume (docs/backend.md).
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
CMD ["node", "projects/demo/backend/src/main.ts"]
