#!/usr/bin/env bash
# Starts a project's backend on this machine (CI, the E2E jobs), as `nx serve` does: `unobase backend-config` writes
# config.yaml with email templates and `unobase build` copies translations/ when present.
# Start the backend in the background and wait for its health endpoint. Logs go to $RUNNER_TEMP/<name>.log (else /tmp).
#
#   tools/start-backend.sh <project folder> [backend folder, default backend] [name, default <project>-backend]
set -euo pipefail
project=$1
backend=${2:-backend}
name=${3:-$(basename "$project")-backend}
log="${RUNNER_TEMP:-/tmp}/$name.log"
# The commands run in the project's Unobase folder: its folder with unobase.yaml, whatever its name.
unobase=$(dirname "$(ls "$project"/*/unobase.yaml "$project"/*/unobase.yml 2> /dev/null | head -n 1)")
# The app with a port: the backend, or the one server for the pages and the API.
port=$(cd "$unobase" && npx unobase config --format json | jq -r '.settings | to_entries[] | select(.key | test("^apps\\.[^.]+\\.port$")) | .value')
(cd "$unobase" && npx unobase backend-config && npx unobase build)

(cd "$project/$backend" && nohup node src/main.ts > "$log" 2>&1 &)
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "http://localhost:$port/api/health"; then
    echo "$name: http://localhost:$port (log: $log)"
    exit 0
  fi
  sleep 1
done
cat "$log"
echo "$name did not start on port $port" >&2
exit 1
