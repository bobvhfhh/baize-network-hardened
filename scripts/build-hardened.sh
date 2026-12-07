#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_dir"
export GIT_NO_REPLACE_OBJECTS=1
revision=$(git rev-parse --verify HEAD^{commit})
changes=$(git status --porcelain=v1 --untracked-files=all -- \
  Dockerfile .dockerignore package.json src public scripts/build-hardened.sh scripts/archive-build-context.sh)
# Git status omits ignored files, even when they look like new application code.
untracked_runtime=$(git ls-files --others -- \
  ':(glob)src/**/*.js' ':(glob)public/**/*.js' ':(glob)public/**/*.css' \
  ':(glob)public/**/*.html' ':(glob)public/assets/**/*.png' 'public/assets/liangyi-icon.svg')
if [ -n "$changes" ] || [ -n "$untracked_runtime" ]; then
  printf '%s\n' 'Uncommitted image inputs. Commit the intended changes or move local files before building.' >&2
  exit 1
fi

tmp_dir=$(mktemp -d)
env_file=''
trap 'rm -rf "$tmp_dir"; if [ -n "$env_file" ]; then rm -f "$env_file"; fi' EXIT
trap 'exit 1' HUP INT TERM
sh scripts/archive-build-context.sh "$revision" > "$tmp_dir/context.tar"

docker build --network=none --iidfile "$tmp_dir/image.id" \
  --label "org.opencontainers.image.revision=$revision" \
  --tag cloudflare-panel-hardened:local - < "$tmp_dir/context.tar"
image_id=$(cat "$tmp_dir/image.id")
digest=${image_id#sha256:}
if [ "$image_id" = "$digest" ] || [ "${#digest}" -ne 64 ]; then
  printf '%s\n' 'Docker did not return a full SHA-256 image ID.' >&2; exit 1
fi
case "$digest" in *[!0123456789abcdef]*) printf '%s\n' 'Invalid SHA-256 image ID.' >&2; exit 1 ;; esac
env_file=$(mktemp "$project_dir/.env.image.XXXXXX")
printf 'PANEL_IMAGE=%s\n' "$image_id" > "$env_file"
mv "$env_file" "$project_dir/.env.image"
printf 'Built %s\nStart: docker compose --env-file .env.image up -d --wait\n' "$image_id"
