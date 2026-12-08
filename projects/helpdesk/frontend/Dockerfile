# Build context: repository root (unobase up --full: projects/helpdesk/unobase/compose.yaml).

FROM node:26-alpine AS build
WORKDIR /workspace
ENV NX_DAEMON=false NX_NO_CLOUD=true
COPY package.json package-lock.json ./
COPY framework/packages/client/package.json framework/packages/client/package.json
RUN npm ci --no-audit --no-fund
COPY nx.json tsconfig.base.json tsconfig.json ./
COPY framework/packages/client framework/packages/client
COPY projects/helpdesk/frontend projects/helpdesk/frontend
# The image has only this frontend and the client: the root tsconfig.json's references to the other projects go.
RUN npx nx sync && npx nx build helpdesk-frontend --skip-nx-cache

FROM nginx:1.30-alpine
COPY projects/helpdesk/frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/dist/projects/helpdesk/frontend/browser /usr/share/nginx/html
# config.json from UB_BACKEND_URL, written when the container starts (docs/deployment.md).
COPY --chmod=755 projects/helpdesk/frontend/write-config.sh /docker-entrypoint.d/40-unobase-config.sh
EXPOSE 80
HEALTHCHECK --interval=3s --timeout=3s --retries=20 CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
