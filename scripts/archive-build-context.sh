#!/bin/sh
set -eu

# Write a tar archive to stdout only after validating all inputs from one commit.
export LC_ALL=C GIT_NO_REPLACE_OBJECTS=1 GIT_ATTR_NOSYSTEM=1
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_dir"
revision=${1:?Pass the full Git commit ID to archive.}
resolved=$(git rev-parse --verify --end-of-options "$revision^{commit}")
if [ "$revision" != "$resolved" ]; then
  printf '%s\n' 'A full Git commit ID is required.' >&2
  exit 1
fi

tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT
trap 'exit 1' HUP INT TERM

git -c core.quotePath=true ls-tree -r --format='%(objectmode) %(path)' "$revision" -- \
  .dockerignore Dockerfile package.json src public > "$tmp_dir/files"
while IFS=' ' read -r mode path; do
  case "$path" in
    *[!a-zA-Z0-9./_-]*|*/.*|*/node_modules/*) valid=false ;;
    .dockerignore|Dockerfile|package.json|src/*.js|public/*.js|public/*.css|public/*.html|public/assets/*.png|public/assets/liangyi-icon.svg) valid=true ;;
    *) valid=false ;;
  esac
  if [ "$mode" != 100644 ] || [ "$valid" != true ]; then
    printf '%s\n' 'Unexpected file or mode in image inputs; review the archive allowlist.' >&2
    exit 1
  fi
done < "$tmp_dir/files"

for path in .dockerignore Dockerfile package.json src/server.js public/index.html; do
  git cat-file -e "$revision:$path"
done

# Export attributes can otherwise omit files or rewrite bytes in an archive.
# Give the archiver a private Git directory, with read-only access to the original objects.
objects=$(git rev-parse --path-format=absolute --git-path objects)
object_format=$(git rev-parse --show-object-format)
git init --bare --quiet --template= --object-format="$object_format" "$tmp_dir/repo"
mkdir -p "$tmp_dir/repo/info"
printf '%s\n' '* -export-ignore -export-subst' > "$tmp_dir/repo/info/attributes"
GIT_OBJECT_DIRECTORY="$objects" git --git-dir="$tmp_dir/repo" -c core.attributesFile=/dev/null \
  -c tar.umask=0022 archive --format=tar "$revision" -- .dockerignore Dockerfile package.json src public
