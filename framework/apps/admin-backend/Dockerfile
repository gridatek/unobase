# The framework's admin: the admin backend, and the admin frontend at /admin/ (docs/admin.md). Build context: the
# repository root:
#   docker build -f framework/apps/admin-backend/Dockerfile -t unobase-admin-backend .
# Run it with the project's settings (its database, UB_AUTH_SECRET, UB_APP_URL…), like the project's backend.
# Node runs the TypeScript files directly (type stripping): no build step, only production dependencies.

# The admin frontend's build, which the admin piece serves (framework/packages/admin/app).
FROM node:26-alpine AS page
WORKDIR /workspace
ENV NX_DAEMON=false NX_NO_CLOUD=true
COPY package.json package-lock.json ./
COPY framework/packages/client/package.json framework/packages/client/package.json
RUN npm ci --no-audit --no-fund
COPY nx.json tsconfig.base.json tsconfig.json ./
COPY framework/packages/client framework/packages/client
COPY framework/apps/admin-frontend framework/apps/admin-frontend
# The image has only this frontend and the client: the root tsconfig.json's references to the other projects go.
RUN npx nx sync && npx nx build admin-frontend --skip-nx-cache

FROM node:26-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json .npmrc ./
COPY framework/packages/core/package.json framework/packages/core/package.json
COPY framework/packages/auth/package.json framework/packages/auth/package.json
COPY framework/packages/admin/package.json framework/packages/admin/package.json
COPY framework/packages/hono/package.json framework/packages/hono/package.json
COPY framework/apps/admin-backend/package.json framework/apps/admin-backend/package.json
RUN npm ci --omit=dev --workspace @unobase/admin-backend --no-audit --no-fund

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
COPY --from=page /workspace/framework/packages/admin/app framework/packages/admin/app
COPY framework/packages/hono/package.json framework/packages/hono/package.json
COPY framework/packages/hono/src framework/packages/hono/src
COPY framework/packages/core/sql framework/packages/core/sql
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
