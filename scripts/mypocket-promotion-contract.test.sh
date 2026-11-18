#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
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
cat > "$ops_checkout/$manifest" <<'EOF'
{
  "app": "mypocket",
  "services": {"api": "mypocket-api", "worker": "mypocket-worker", "web": "mypocket-web"},
  "migration": {"enabled": true, "expected_version": 55, "network": "data-net"},
  "health": {"url": "https://app.example.invalid/api/v1/health"},
  "rollback": {"policy": "docker-service-update-rollback"}
}
EOF
git -C "$ops_checkout" add "$manifest"
git -C "$ops_checkout" commit -qm "Seed ops fixture"
git -C "$ops_checkout" push -q origin main

export HOMELAB_OPS_PUSH_USER=fixture HOMELAB_OPS_PUSH_TOKEN=fixture
export CI_PROJECT_PATH=homelab/mypocket CI_COMMIT_TAG=prod-0.0.1 LAB_REGISTRY_HOST=registry.example.invalid
export CI_COMMIT_SHA=0123456789012345678901234567890123456789 MYPOCKET_MIGRATION_VERSION=58
image_root="$LAB_REGISTRY_HOST/$CI_PROJECT_PATH"
export MYPOCKET_IMAGE_REF="$image_root@sha256:$(printf '%064d' 1)"
export MYPOCKET_WEB_IMAGE_REF="$image_root/web@sha256:$(printf '%064d' 2)"

promotion() {
  sh "$repo_root/scripts/mypocket-promote-homelab-ops.sh"
}
promotion
receipt=refs/tags/mypocket-prod-0.0.1
main=$(git --git-dir="$ops_remote" rev-parse main)
test "$(git --git-dir="$ops_remote" rev-parse "$receipt^{commit}")" = "$main"
git --git-dir="$ops_remote" show "$receipt:$manifest" | python3 -c '
import json
import os
import sys
data = json.load(sys.stdin)
assert data["source_tag"] == os.environ["CI_COMMIT_TAG"]
assert data["source_commit"] == os.environ["CI_COMMIT_SHA"]
assert data["promotion_tag"] == "mypocket-prod-0.0.1"
assert data["image"] == data["migration"]["image"] == os.environ["MYPOCKET_IMAGE_REF"]
assert data["web_image"] == os.environ["MYPOCKET_WEB_IMAGE_REF"]
assert data["migration"]["expected_version"] == 58
assert data["migration"]["network"] == "data-net"
assert data["rollback"]["policy"] == "docker-service-update-rollback"
'
promotion
if MYPOCKET_WEB_IMAGE_REF="$image_root/web@sha256:$(printf '%064d' 3)" promotion; then
  echo 'Conflicting receipt was accepted.' >&2
  exit 1
fi
test "$(git --git-dir="$ops_remote" rev-parse main)" = "$main"
test "$(git --git-dir="$ops_remote" rev-parse "$receipt^{commit}")" = "$main"
if MYPOCKET_IMAGE_REF="$image_root:latest" promotion; then
  echo 'Mutable image reference was accepted.' >&2
  exit 1
fi
printf '%s\n' 'MyPocket promotion contract passed against a local Git fixture.'
