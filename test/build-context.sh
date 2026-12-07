#!/bin/sh
set -eu

# Use only a disposable checkout and a capturing Docker command.
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT
trap 'exit 1' HUP INT TERM
export LC_ALL=C GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
mkdir -p "$tmp_dir/repo/scripts" "$tmp_dir/repo/src" "$tmp_dir/repo/public/assets" "$tmp_dir/bin"
cd "$tmp_dir/repo"
git init -q --template=
git config user.name 'Build fixture'
git config user.email 'fixture@example.invalid'
cp "$project_dir/scripts/archive-build-context.sh" "$project_dir/scripts/build-hardened.sh" scripts/
cp "$project_dir/Dockerfile" "$project_dir/.dockerignore" .
printf '%s\n' '{}' > package.json
printf '%s\n' '// This is immutable: $Format:%H$' > src/server.js
printf '%s\n' '<p>Fixture</p>' > public/index.html
printf '%s\n' 'fixture image bytes' > public/assets/logo.png
cp "$project_dir/public/assets/liangyi-icon.svg" public/assets/liangyi-icon.svg
printf '%s\n' '.env*' 'ignored.js' > .gitignore
printf '%s\n' 'src/server.js export-subst' 'public/index.html export-ignore' > .gitattributes
git add .
git commit -qm initial
first=$(git rev-parse HEAD)
printf '%s\n' 'private fixture' > public/.env.local
printf '%s\n' 'untracked notes' > notes.txt
mkdir -p .git/info
printf '%s\n' 'src/server.js export-ignore' > .git/info/attributes

sh scripts/archive-build-context.sh "$first" > "$tmp_dir/context.tar"
tar -tf "$tmp_dir/context.tar" > "$tmp_dir/list"
sed '/\/$/d' "$tmp_dir/list" | sort > "$tmp_dir/files"
printf '%s\n' .dockerignore Dockerfile package.json public/assets/liangyi-icon.svg public/assets/logo.png public/index.html src/server.js > "$tmp_dir/expected"
cmp "$tmp_dir/expected" "$tmp_dir/files"
tar -xOf "$tmp_dir/context.tar" src/server.js > "$tmp_dir/source"
cmp src/server.js "$tmp_dir/source"
tar -xOf "$tmp_dir/context.tar" public/assets/liangyi-icon.svg > "$tmp_dir/icon.svg"
cmp public/assets/liangyi-icon.svg "$tmp_dir/icon.svg"
if sh scripts/archive-build-context.sh HEAD > /dev/null 2>&1; then exit 1; fi

export BUILD_CAPTURE="$tmp_dir/built.tar"
export PATH="$tmp_dir/bin:$PATH"
cp "$project_dir/test/helpers/capture-docker-build.sh" "$tmp_dir/bin/docker"
chmod 700 "$tmp_dir/bin/docker"
digest=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
export FIXTURE_IID="$digest"
sh scripts/build-hardened.sh > /dev/null
cmp "$BUILD_CAPTURE" "$tmp_dir/context.tar"
tar -tf "$BUILD_CAPTURE" | grep -Fx public/assets/liangyi-icon.svg > /dev/null
tar -xOf "$BUILD_CAPTURE" public/assets/liangyi-icon.svg > "$tmp_dir/built-icon.svg"
cmp public/assets/liangyi-icon.svg "$tmp_dir/built-icon.svg"
grep -Fx "org.opencontainers.image.revision=$first" "$BUILD_CAPTURE.args" > /dev/null
grep -Fx -- '--network=none' "$BUILD_CAPTURE.args" > /dev/null
grep -Fx -- "PANEL_IMAGE=$digest" .env.image > /dev/null

printf '%s\n' 'previous pin' > .env.image
assert_refused() {
  rm -f "$BUILD_CAPTURE"
  if sh scripts/build-hardened.sh > /dev/null 2>&1; then
    printf '%s\n' "Unexpected build success: $1" >&2; exit 1
  fi
  grep -Fx 'previous pin' .env.image > /dev/null
}
printf '%s\n' 'new source' > src/new.js
assert_refused 'untracked source'
test ! -e "$BUILD_CAPTURE"
mv src/new.js src/ignored.js
assert_refused 'ignored source'
test ! -e "$BUILD_CAPTURE"
rm src/ignored.js
printf '%s\n' '// staged changes' >> src/server.js
git add src/server.js
assert_refused 'staged source'
test ! -e "$BUILD_CAPTURE"
git commit -qm changed
sh scripts/archive-build-context.sh "$first" > "$tmp_dir/earlier.tar"
cmp "$tmp_dir/context.tar" "$tmp_dir/earlier.tar"
FIXTURE_IID=sha256:short assert_refused 'incomplete Docker image ID'
test -f "$BUILD_CAPTURE"
FIXTURE_DOCKER_FAIL=true assert_refused 'failed Docker build'
test -f "$BUILD_CAPTURE"

mkdir -p public/local
ln -s ../../src/server.js public/local/copy.js
git add public/local/copy.js
git commit -qm symlink
assert_refused 'committed symlink'
test ! -e "$BUILD_CAPTURE"
rm public/local/copy.js
printf '%s\n' 'fixture only' > public/local/unexpected.txt
git add -A public/local
git commit -qm unexpected
assert_refused 'unexpected committed file type'
test ! -e "$BUILD_CAPTURE"
rm public/local/unexpected.txt
git add -A public/local
git commit -qm remove-unexpected

printf '%s\n' '<svg xmlns="http://www.w3.org/2000/svg"/>' > public/assets/unknown.svg
git add public/assets/unknown.svg
git commit -qm unknown-svg
if sh scripts/archive-build-context.sh "$(git rev-parse HEAD)" > /dev/null 2>&1; then
  printf '%s\n' 'Unexpected archive success for unknown SVG.' >&2; exit 1
fi
assert_refused 'unknown committed SVG'
test ! -e "$BUILD_CAPTURE"
rm public/assets/unknown.svg
git add -A public/assets/unknown.svg
git commit -qm remove-unknown-svg

git rm --cached -q public/assets/liangyi-icon.svg
git commit -qm untrack-official-svg
printf '%s\n' 'public/assets/liangyi-icon.svg' >> .git/info/exclude
test -f public/assets/liangyi-icon.svg
git check-ignore -q public/assets/liangyi-icon.svg
test -z "$(git status --porcelain=v1 --untracked-files=all -- Dockerfile .dockerignore package.json src public scripts/build-hardened.sh scripts/archive-build-context.sh)"
assert_refused 'ignored untracked official SVG'
test ! -e "$BUILD_CAPTURE"
printf '%s\n' 'PASS: commit archive, exact SVG source bytes, Docker context, allowlist, ignored local drift and failure-safe image pin.'
