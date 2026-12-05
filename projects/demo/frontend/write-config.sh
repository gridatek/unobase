#!/bin/sh
# Run by the nginx image when the container starts (/docker-entrypoint.d): writes config.json from UB_BACKEND_URL and
# UB_STORAGE_URL, so one image serves every environment (docs/deployment.md). Unset: the backend on the same origin,
# through nginx, which also serves the public files.
set -eu
case "${UB_BACKEND_URL:-}${UB_STORAGE_URL:-}" in
  *'"'* | *'\'*)
    echo "UB_BACKEND_URL and UB_STORAGE_URL must not contain quotes or backslashes" >&2
    exit 1
    ;;
esac
printf '{ "backendUrl": "%s", "storageUrl": "%s" }\n' "${UB_BACKEND_URL:-}" "${UB_STORAGE_URL:-}" \
  > /usr/share/nginx/html/config.json
echo "Unobase: config.json backendUrl = '${UB_BACKEND_URL:-}', storageUrl = '${UB_STORAGE_URL:-}'"
