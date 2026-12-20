#!/usr/bin/env bash
# Thin POSIX wrapper for systemd and older installs; all logic lives in update.mjs.
set -euo pipefail
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$dir/update.mjs" "$@"
