#!/bin/sh
set -eu

: "${HOMELAB_OPS_PUSH_USER:?HOMELAB_OPS_PUSH_USER is required}"
: "${HOMELAB_OPS_PUSH_TOKEN:?HOMELAB_OPS_PUSH_TOKEN is required}"
: "${CI_COMMIT_TAG:?CI_COMMIT_TAG is required}"
: "${CI_COMMIT_SHA:?CI_COMMIT_SHA is required}"
: "${CI_PROJECT_PATH:?CI_PROJECT_PATH is required}"
: "${LAB_REGISTRY_HOST:?LAB_REGISTRY_HOST is required}"
: "${MYPOCKET_IMAGE_REF:?MYPOCKET_IMAGE_REF is required}"
: "${MYPOCKET_WEB_IMAGE_REF:?MYPOCKET_WEB_IMAGE_REF is required}"
: "${MYPOCKET_MIGRATION_VERSION:?MYPOCKET_MIGRATION_VERSION is required}"

ops_dir=$(mktemp -d)
trap 'rm -rf "$ops_dir"' EXIT

# Keep credentials in the helper environment instead of git arguments or the
# cloned repository's origin URL.
export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=
export GIT_CONFIG_KEY_1=credential.helper
export GIT_CONFIG_VALUE_1='!f() { if [ "$1" = get ]; then printf "username=%s\npassword=%s\n" "$HOMELAB_OPS_PUSH_USER" "$HOMELAB_OPS_PUSH_TOKEN"; fi; }; f'

git clone --no-tags --depth 1 --branch main \
  https://gitlab.dungxbuif.com/homelab/homelab-ops.git "$ops_dir/ops"
cd "$ops_dir/ops"

manifest=environments/prod/mypocket.json
receipt="mypocket-$CI_COMMIT_TAG"
receipt_ref="refs/tags/$receipt"
python3 - "$manifest" "$receipt" <<'PY'
import json
import os
import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
project = os.environ["CI_PROJECT_PATH"]
source_tag = os.environ["CI_COMMIT_TAG"]
source_commit = os.environ["CI_COMMIT_SHA"]
version = os.environ["MYPOCKET_MIGRATION_VERSION"]
image_root = f'{os.environ["LAB_REGISTRY_HOST"]}/{project}'
web_root = f"{image_root}/web"
base_ref = os.environ["MYPOCKET_IMAGE_REF"]
web_ref = os.environ["MYPOCKET_WEB_IMAGE_REF"]

if project != "homelab/mypocket" or not re.fullmatch(r"[a-z0-9.-]+(?::[0-9]+)?/homelab/mypocket", image_root):
    raise SystemExit("MyPocket release requires its canonical GitLab registry path.")
if not re.fullmatch(r"prod-(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?", source_tag):
    raise SystemExit("MyPocket release requires a valid production tag.")
if not re.fullmatch(r"[0-9a-f]{40}", source_commit) or not re.fullmatch(r"[1-9][0-9]*", version):
    raise SystemExit("MyPocket release requires a valid source commit and migration version.")
for image_ref, repository in ((base_ref, image_root), (web_ref, web_root)):
    if not re.fullmatch(re.escape(repository) + r"@sha256:[a-f0-9]{64}", image_ref) or image_ref.endswith("0" * 64):
        raise SystemExit(f"An immutable MyPocket digest is required for {repository}.")

if not path.is_file():
    raise SystemExit("The MyPocket production manifest must first be enrolled in homelab-ops/main.")
data = json.loads(path.read_text())
if data.get("app") != "mypocket" or set(data.get("services", {})) != {"api", "worker", "web"}:
    raise SystemExit("The MyPocket ops manifest must declare API, worker and web services.")
if any(key in data for key in ("assistant", "assistant_image", "assistant_migration")):
    raise SystemExit("Finance Assistant must have a separate ops manifest.")
migration = data.get("migration", {})
if type(migration.get("enabled")) is not bool:
    raise SystemExit("The MyPocket ops manifest must explicitly declare migration policy.")

data.update(source_tag=source_tag, source_commit=source_commit, promotion_tag=sys.argv[2],
            image=base_ref, web_image=web_ref)
migration.update(expected_version=int(version))
if migration["enabled"]:
    migration.update(image=base_ref)
path.write_text(json.dumps(data, indent=2) + "\n")
PY

existing=$(git ls-remote --tags --refs origin "$receipt_ref")
if [ -n "$existing" ]; then
  git fetch --no-tags --depth 1 origin "$receipt_ref:$receipt_ref"
  if git diff --quiet "$receipt_ref" -- "$manifest"; then
    printf 'Receipt %s already records this MyPocket release.\n' "$receipt"
    exit 0
  fi
  printf 'Conflicting MyPocket receipt %s already exists.\n' "$receipt" >&2
  exit 1
fi

git add -- "$manifest"
if ! git diff --cached --quiet; then
  git -c user.name='MyPocket release bot' -c user.email=release-bot@dungxbuif.com \
    commit -m "release(mypocket): promote $CI_COMMIT_TAG @ $CI_COMMIT_SHA"
fi
git -c user.name='MyPocket release bot' -c user.email=release-bot@dungxbuif.com \
  tag -a "$receipt" -m "Promote MyPocket $CI_COMMIT_TAG"
git push --atomic origin HEAD:refs/heads/main "$receipt_ref:$receipt_ref"
