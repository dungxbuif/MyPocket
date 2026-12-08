#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
promote_script="$repo_root/scripts/mypocket-promote-homelab-ops.sh"
temp_dir=$(mktemp -d)
trap 'rm -rf "$temp_dir"' EXIT

ops_remote="$temp_dir/remote.git"
ops_checkout="$temp_dir/ops"
export GIT_CONFIG_GLOBAL="$temp_dir/gitconfig" GIT_CONFIG_NOSYSTEM=1
export GIT_ALLOW_PROTOCOL=file
git config --global user.name "MyPocket fixture"
git config --global user.email "fixture@example.invalid"
git config --global "url.file://$ops_remote.insteadOf" https://gitlab.dungxbuif.com/homelab/homelab-ops.git
git init -q --bare --initial-branch=main "$ops_remote"
git clone -q "$ops_remote" "$ops_checkout"
mkdir -p "$ops_checkout/environments/prod"
manifest=environments/prod/mypocket.json
write_manifest() {
  cat > "$ops_checkout/$manifest" <<EOF
{
  "app": "mypocket",
  "services": $1,
  "migration": {"enabled": true, "expected_version": 55, "network": "data-net"},
  "health": {"url": "https://app.example.invalid/api/v1/health"},
  "rollback": {"policy": "docker-service-update-rollback"}
}
EOF
  git -C "$ops_checkout" add "$manifest"
  git -C "$ops_checkout" commit -qm "$2"
  git -C "$ops_checkout" push -qf origin main
}
services_web='{"api": "mypocket-api", "worker": "mypocket-worker", "web": "mypocket-web"}'
write_manifest "$services_web" 'Seed ops fixture'

image_root="registry.example.invalid/homelab/mypocket"
api_digest=sha256:$(printf '%064d' 1)
web_digest=sha256:$(printf '%064d' 2)

# Each promotion runs in its own environment so no variable leaks between cases.
run_promotion() {
  env \
    HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
    CI_PROJECT_PATH=homelab/mypocket \
    CI_COMMIT_TAG="$1" \
    CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
    LAB_REGISTRY_HOST=registry.example.invalid \
    MYPOCKET_MIGRATION_VERSION=58 \
    MYPOCKET_IMAGE_REF="$image_root@$api_digest" \
    MYPOCKET_WEB_IMAGE_REF="$image_root/web@$web_digest" \
    sh "$promote_script"
}

# Run a promotion expected to fail and require its exact rejection message.
expect_rejection() {
  expected=$1
  shift
  log="$temp_dir/rejection.log"
  if "$@" >"$log" 2>&1; then
    printf 'Expected rejection %s, but the promotion succeeded.\n' "$expected" >&2
    exit 1
  fi
  grep -Fq "$expected" "$log" || {
    printf 'Expected rejection message %s; got:\n%s\n' "$expected" "$(cat "$log")" >&2
    exit 1
  }
}

# Both dotenv digest artifacts are mandatory inputs. Each case builds its own
# environment from scratch so no assignment leaks into a later case.
expect_rejection 'MYPOCKET_IMAGE_REF is required' env \
  -u MYPOCKET_IMAGE_REF \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.1 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_WEB_IMAGE_REF="$image_root/web@$web_digest" \
  sh "$promote_script"
expect_rejection 'MYPOCKET_WEB_IMAGE_REF is required' env \
  -u MYPOCKET_WEB_IMAGE_REF \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.1 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_IMAGE_REF="$image_root@$api_digest" \
  sh "$promote_script"

# A manifest without services.web predates the web release contract and must be rejected.
write_manifest '{"api": "mypocket-api", "worker": "mypocket-worker"}' 'Seed legacy API-only fixture'
expect_rejection 'The MyPocket ops manifest must declare API, worker and web services.' run_promotion prod-0.0.1
write_manifest "$services_web" 'Restore web fixture'

run_promotion prod-0.0.1
receipt=refs/tags/mypocket-prod-0.0.1
main=$(git --git-dir="$ops_remote" rev-parse main)
test "$(git --git-dir="$ops_remote" rev-parse "$receipt^{commit}")" = "$main"
git --git-dir="$ops_remote" show "$receipt:$manifest" | python3 -c '
import json
import sys
data = json.load(sys.stdin)
assert data["source_tag"] == "prod-0.0.1"
assert data["source_commit"] == "0123456789012345678901234567890123456789"
assert data["promotion_tag"] == "mypocket-prod-0.0.1"
assert data["image"] == data["migration"]["image"] == sys.argv[1]
assert data["web_image"] == sys.argv[2]
assert data["services"] == {"api": "mypocket-api", "worker": "mypocket-worker", "web": "mypocket-web"}
assert data["migration"]["expected_version"] == 58
assert data["migration"]["network"] == "data-net"
assert data["rollback"]["policy"] == "docker-service-update-rollback"
' "$image_root@$api_digest" "$image_root/web@$web_digest"

# An identical rerun is a no-op on the same commit.
run_promotion prod-0.0.1
test "$(git --git-dir="$ops_remote" rev-parse main)" = "$main"
test "$(git --git-dir="$ops_remote" rev-parse "$receipt^{commit}")" = "$main"

# A different web digest for the same receipt tag must fail without mutating main.
expect_rejection 'Conflicting MyPocket receipt' env \
  MYPOCKET_WEB_IMAGE_REF="$image_root/web@sha256:$(printf '%064d' 3)" \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.1 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_IMAGE_REF="$image_root@$api_digest" \
  sh "$promote_script"
test "$(git --git-dir="$ops_remote" rev-parse main)" = "$main"
test "$(git --git-dir="$ops_remote" rev-parse "$receipt^{commit}")" = "$main"

# Mutable references are rejected for both images, each by its own guard.
expect_rejection "An immutable MyPocket digest is required for $image_root." \
  env MYPOCKET_IMAGE_REF="$image_root:latest" \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.2 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_WEB_IMAGE_REF="$image_root/web@$web_digest" \
  sh "$promote_script"
expect_rejection "An immutable MyPocket digest is required for $image_root/web." \
  env MYPOCKET_WEB_IMAGE_REF="$image_root/web:latest" \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.3 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_IMAGE_REF="$image_root@$api_digest" \
  sh "$promote_script"

# The web digest must live in its own canonical repository, not the API repository.
expect_rejection "An immutable MyPocket digest is required for $image_root/web." \
  env MYPOCKET_WEB_IMAGE_REF="$image_root@$web_digest" \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.4 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_IMAGE_REF="$image_root@$api_digest" \
  sh "$promote_script"

# All-zero digests are not immutable.
expect_rejection "An immutable MyPocket digest is required for $image_root/web." \
  env MYPOCKET_WEB_IMAGE_REF="$image_root/web@sha256:$(printf '%064d' 0)" \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.5 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_IMAGE_REF="$image_root@$api_digest" \
  sh "$promote_script"

# A finance-assistant key still forbids the promotion.
git -C "$ops_checkout" pull -q origin main
python3 - "$ops_checkout/$manifest" <<'PY'
import json
import sys
from pathlib import Path
path = Path(sys.argv[1])
data = json.loads(path.read_text())
data["assistant_image"] = "registry.example.invalid/assistant:latest"
path.write_text(json.dumps(data, indent=2) + "\n")
PY
git -C "$ops_checkout" add "$manifest"
git -C "$ops_checkout" commit -qm 'Seed assistant fixture'
git -C "$ops_checkout" push -qf origin main
expect_rejection 'Finance Assistant must have a separate ops manifest.' \
  env \
  HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture \
  CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.6 \
  CI_COMMIT_SHA=0123456789012345678901234567890123456789 \
  LAB_REGISTRY_HOST=registry.example.invalid MYPOCKET_MIGRATION_VERSION=58 \
  MYPOCKET_IMAGE_REF="$image_root@$api_digest" \
  MYPOCKET_WEB_IMAGE_REF="$image_root/web@$web_digest" \
  sh "$promote_script"

printf '%s\n' 'MyPocket promotion contract passed against a local Git fixture.'
