#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_dir"
image_id_file=$(mktemp)
env_file=$(mktemp "$project_dir/.env.image.XXXXXX")
trap 'rm -f "$image_id_file" "$env_file"' EXIT HUP INT TERM

revision=$(git rev-parse HEAD 2>/dev/null || printf 'local')
if [ "$revision" != local ] && [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  revision="$revision-modified"
fi

docker build --network=none --iidfile "$image_id_file" \
  --label "org.opencontainers.image.revision=$revision" \
  --tag cloudflare-panel-hardened:local .
image_id=$(cat "$image_id_file")
case "$image_id" in
  sha256:*) ;;
  *) printf '%s\n' 'Docker did not return an immutable image ID.' >&2; exit 1 ;;
esac
printf 'PANEL_IMAGE=%s\n' "$image_id" > "$env_file"
mv "$env_file" "$project_dir/.env.image"
printf 'Built %s\nStart: docker compose --env-file .env.image up -d --wait\n' "$image_id"
