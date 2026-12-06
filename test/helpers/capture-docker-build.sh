#!/bin/sh
set -eu
test "$1" = build
printf '%s\n' "$@" > "$BUILD_CAPTURE.args"
while [ "$#" -gt 1 ]; do
  if [ "$1" = --iidfile ]; then iid_file=$2; shift; fi
  shift
done
test "$1" = -
cat > "$BUILD_CAPTURE"
if [ "${FIXTURE_DOCKER_FAIL:-false}" = true ]; then exit 1; fi
printf '%s\n' "$FIXTURE_IID" > "$iid_file"
