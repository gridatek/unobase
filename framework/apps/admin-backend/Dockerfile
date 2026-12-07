# The framework's admin backend (docs/admin.md). Build context: the repository root:
#   docker build -f framework/apps/admin-backend/Dockerfile -t unobase-admin-backend .
# Run it with the project's settings (its database, UB_AUTH_SECRET, UB_APP_URL…), like the project's backend.
# Node runs the TypeScript files directly (type stripping): no build step, only production dependencies.

FROM node:26-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json .npmrc ./
COPY framework/packages/core/package.json framework/packages/core/package.json
COPY framework/packages/auth/package.json framework/packages/auth/package.json
COPY framework/packages/admin/package.json framework/packages/admin/package.json
COPY framework/packages/hono/package.json framework/packages/hono/package.json
COPY framework/apps/admin-backend/package.json framework/apps/admin-backend/package.json
RUN npm ci --omit=dev --workspace unobase-admin-backend --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# Same layout as the workspace: node_modules/@unobase/<package> links to framework/packages/<package>.
COPY --from=deps /workspace/node_modules node_modules
COPY framework/packages/core/package.json framework/packages/core/package.json
COPY framework/packages/core/src framework/packages/core/src
COPY framework/packages/auth/package.json framework/packages/auth/package.json
COPY framework/packages/auth/src framework/packages/auth/src
COPY framework/packages/admin/package.json framework/packages/admin/package.json
COPY framework/packages/admin/src framework/packages/admin/src
COPY framework/packages/hono/package.json framework/packages/hono/package.json
COPY framework/packages/hono/src framework/packages/hono/src
COPY framework/sql framework/sql
COPY framework/apps/admin-backend/package.json framework/apps/admin-backend/package.json
COPY framework/apps/admin-backend/src framework/apps/admin-backend/src
RUN addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app
ENV UB_DEV_MODE=false \
    UB_ADMIN_BACKEND_PORT=8080
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=40 \
    CMD wget -qO- http://127.0.0.1:8080/actuator/health >/dev/null || exit 1
CMD ["node", "framework/apps/admin-backend/src/main.ts"]
