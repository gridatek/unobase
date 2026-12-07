#!/bin/sh
# Run by the nginx image when the container starts (/docker-entrypoint.d): writes config.json from UB_BACKEND_URL,
# UB_STORAGE_URL and UB_AUTH_CLIENT_ID, so one image serves every environment (docs/deployment.md). Unset: the backend
# on the same origin, through nginx, which also serves the public files; the backend's client at its login server
# (external mode, docs/external-auth.md).
set -eu
case "${UB_BACKEND_URL:-}${UB_STORAGE_URL:-}${UB_AUTH_CLIENT_ID:-}" in
  *'"'* | *'\'*)
    echo "UB_BACKEND_URL, UB_STORAGE_URL and UB_AUTH_CLIENT_ID must not contain quotes or backslashes" >&2
    exit 1
    ;;
esac
printf '{ "backendUrl": "%s", "storageUrl": "%s", "authClientId": "%s" }\n' \
  "${UB_BACKEND_URL:-}" "${UB_STORAGE_URL:-}" "${UB_AUTH_CLIENT_ID:-}" > /usr/share/nginx/html/admin/config.json
echo "Unobase: config.json backendUrl = '${UB_BACKEND_URL:-}', storageUrl = '${UB_STORAGE_URL:-}'," \
  "authClientId = '${UB_AUTH_CLIENT_ID:-}'"
