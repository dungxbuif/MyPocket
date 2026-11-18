#!/bin/sh
set -eu

api_image=${1:?usage: mypocket-smoke-images.sh API_IMAGE WEB_IMAGE MIGRATION_VERSION}
web_image=${2:?web image is required}
expected_version=${3:?migration version is required}

temp_dir=$(mktemp -d)
fixture="mypocket-${temp_dir##*.}"
cleanup() {
  docker rm -fv "$fixture-web" "$fixture-api" "$fixture-redis" "$fixture-postgres" >/dev/null 2>&1 || true
  docker network rm "$fixture" >/dev/null 2>&1 || true
  rm -rf "$temp_dir"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

wait_for() {
  description=$1
  shift
  remaining=60
  until "$@" >/dev/null 2>&1; do
    remaining=$((remaining - 1))
    if [ "$remaining" -eq 0 ]; then
      printf 'Timed out waiting for %s\n' "$description" >&2
      return 1
    fi
    sleep 1
  done
}

docker network create --internal "$fixture" >/dev/null
docker run -d --name "$fixture-postgres" --network "$fixture" --network-alias postgres \
  --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_DB=mypocket -e POSTGRES_USER=mypocket -e POSTGRES_PASSWORD=local_fixture \
  postgres:17-alpine >/dev/null
docker run -d --name "$fixture-redis" --network "$fixture" --network-alias redis \
  --tmpfs /data \
  redis:7.4-alpine >/dev/null
wait_for PostgreSQL docker exec "$fixture-postgres" pg_isready -h 127.0.0.1 -U mypocket -d mypocket
wait_for Redis docker exec "$fixture-redis" redis-cli ping

DATABASE_URL=postgres://mypocket:local_fixture@postgres:5432/mypocket?sslmode=disable
REDIS_URL=redis://redis:6379/0
export DATABASE_URL REDIS_URL

migrate() {
  docker run --rm --platform linux/amd64 --network "$fixture" --entrypoint /app/migrate \
    -e DATABASE_URL -e MIGRATIONS_PATH=/app/migrations "$api_image" "$@"
}
test "$(migrate version)" = 'version: none'
migrate up
test "$(migrate version)" = "version: $expected_version dirty: false"
printf 'PostgreSQL migration reached clean version %s.\n' "$expected_version"

docker run -d --platform linux/amd64 --name "$fixture-api" --network "$fixture" --network-alias mypocket-api \
  -e DATABASE_URL -e REDIS_URL "$api_image" >/dev/null
wait_for API docker exec "$fixture-api" wget -q -T 2 -O /dev/null http://127.0.0.1:8080/api/v1/health
health=$(docker exec "$fixture-api" wget -q -T 2 -O - http://127.0.0.1:8080/api/v1/health)
printf '%s\n' "$health" | grep -q '"status":"ok"'
docker exec "$fixture-api" wget -q -T 2 -O /dev/null http://127.0.0.1:8080/api/v1/docs/index.html

if ! docker run --rm --platform linux/amd64 --network "$fixture" --entrypoint /app/worker \
  -e DATABASE_URL -e REDIS_URL -e WORKER_ONCE=true \
  -e GOLD_BTMC_ENDPOINT=http://127.0.0.1:1 -e GOLD_BTMH_ENDPOINT=http://127.0.0.1:1 \
  "$api_image" > "$temp_dir/worker.log" 2>&1; then
  cat "$temp_dir/worker.log" >&2
  exit 1
fi
# Market data is deliberately pointed at a closed fixture endpoint.
if grep -Fv 'market price worker pass failed after 0 quote(s): Get "http://127.0.0.1:1": dial tcp 127.0.0.1:1: connect: connection refused' "$temp_dir/worker.log" |
  grep -Eq 'worker pass failed|audit redis unavailable|attachment cleanup pass failed|reaper failed|SQLSTATE'; then
  cat "$temp_dir/worker.log" >&2
  exit 1
fi

docker run -d --platform linux/amd64 --name "$fixture-web" --network "$fixture" --network-alias mypocket-web \
  "$web_image" >/dev/null
wait_for Web docker exec "$fixture-api" wget -q -T 2 -O /dev/null http://mypocket-web/
docker exec "$fixture-api" wget -q -T 2 -O - http://mypocket-web/ > "$temp_dir/index.html"
grep -Fq 'id="root"' "$temp_dir/index.html"
test "$(docker exec "$fixture-api" wget -q -T 2 -O - http://mypocket-web/api/v1/health)" = "$health"
printf '%s\n' 'MyPocket API, OpenAPI, worker, web and nginx API proxy smoke passed.'
