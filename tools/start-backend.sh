#!/usr/bin/env bash
# Starts a project's backend on this machine (CI, the E2E jobs): Node with the project's settings (unobase/.env), as
# `nx serve` does, in the background, then waits for its health endpoint. Its log: $RUNNER_TEMP/<name>.log (else /tmp).
#
#   tools/start-backend.sh <project folder> [backend folder, default backend] [name, default <project>-backend]
set -euo pipefail
project=$1
backend=${2:-backend}
name=${3:-$(basename "$project")-backend}
log="${RUNNER_TEMP:-/tmp}/$name.log"
port=${UB_BACKEND_PORT:-$(sed -n 's/^UB_BACKEND_PORT=//p' "$project/unobase/.env")}

(cd "$project/$backend" && nohup node --env-file=../unobase/.env src/main.ts > "$log" 2>&1 &)
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "http://localhost:$port/actuator/health"; then
    echo "$name: http://localhost:$port (log: $log)"
    exit 0
  fi
  sleep 1
done
cat "$log"
echo "$name did not start on port $port" >&2
exit 1
