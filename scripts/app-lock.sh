#!/bin/sh
# Runs a command while holding a machine-wide lock on the built app.
# Parallel agents use it for anything that rebuilds the bundle or launches Electron:
# Theia allows one running instance, and a rebuild must not swap the bundle under a running test.
# Usage: scripts/app-lock.sh <command> [args...]
LOCK="${TMPDIR:-/tmp}/forge-ide-app.lock"
until mkdir "$LOCK" 2>/dev/null; do
    sleep 2
done
trap 'rmdir "$LOCK"' EXIT INT TERM
"$@"
