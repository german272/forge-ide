#!/bin/sh
# Local CI of Forge IDE (stage 7, `yarn ci`; .github/workflows/ci.yml runs the same steps on GitHub):
#
#   1. yarn build           production build (tsc, native rebuild, esbuild)
#   2. yarn test            unit tests
#   3. yarn e2e             e2e tests (Playwright + Electron, invisible)
#   4. yarn smoke:plugins   the 20-plugin smoke test (network on the first run; cache ~/.cache/forge-ide/smoke-plugins)
#   5. yarn perf:quick      quick benchmark on the reference workspace, then
#      yarn perf:compare    against docs/perf-baseline.json (more than 10% worse = failure)
#
# Stops at the first failing step. The whole run holds scripts/app-lock.sh (the machine-wide lock on the built
# app): steps 3–5 launch the app built in step 1, and nobody may rebuild the bundle in between — a separate
# lock per step would let a parallel `yarn build:dev` swap the production bundle under the e2e or perf run.
#
# Environment:
#   FORGE_BENCH_WORKSPACE  reference workspace for perf (default ~/petProjects/bench-vscode, a shallow clone of
#                          https://github.com/microsoft/vscode)
#   FORGE_SHOW_WINDOW=1    show the app windows during e2e / smoke / perf
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

# True when this script already runs under app-lock.sh (e.g. `scripts/app-lock.sh yarn ci`): the lock is a
# plain mkdir, taking it again would wait forever.
lock_held_by_ancestor() {
    pid=$$
    while [ -n "$pid" ] && [ "$pid" -gt 1 ]; do
        # The lock script itself, not just any command line that mentions it: `sh …/app-lock.sh …`.
        # shellcheck disable=SC2046
        set -- $(ps -o command= -p "$pid" 2>/dev/null)
        case "${1:-}" in
            sh | */sh | bash | */bash | dash | */dash | zsh | */zsh)
                case "${2:-}" in *app-lock.sh) return 0 ;; esac ;;
        esac
        pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
    done
    return 1
}

if [ "${FORGE_CI_LOCK_HELD:-}" != 1 ] && ! lock_held_by_ancestor; then
    exec "$ROOT/scripts/app-lock.sh" env FORGE_CI_LOCK_HELD=1 sh "$ROOT/scripts/ci.sh" "$@"
fi

BENCH="${FORGE_BENCH_WORKSPACE:-$HOME/petProjects/bench-vscode}"
STARTED=$(date +%s)
CURRENT="preflight"

step() {
    CURRENT="$1"
    printf '\n\033[1m==> [%s] %s\033[0m\n' "$(date +%H:%M:%S)" "$1"
}

finish() {
    status=$?
    elapsed=$(( $(date +%s) - STARTED ))
    if [ "$status" -eq 0 ]; then
        printf '\n\033[32mCI passed\033[0m in %dm%02ds\n' $((elapsed / 60)) $((elapsed % 60))
    else
        printf '\n\033[31mCI failed\033[0m at "%s" (exit %d) after %dm%02ds\n' "$CURRENT" "$status" $((elapsed / 60)) $((elapsed % 60))
    fi
}
trap finish EXIT

if [ ! -d "$BENCH" ]; then
    echo "ci: reference workspace $BENCH not found." >&2
    echo "    git clone --depth 1 https://github.com/microsoft/vscode.git \"$BENCH\"   (or set FORGE_BENCH_WORKSPACE)" >&2
    exit 2
fi

step "yarn build"
yarn build

step "yarn test"
yarn test

step "yarn e2e"
yarn e2e

step "yarn smoke:plugins"
yarn smoke:plugins

step "yarn perf:quick --workspace $BENCH"
yarn perf:quick --workspace "$BENCH"

step "yarn perf:compare docs/perf-baseline.json perf-results/quick/latest.json"
yarn perf:compare docs/perf-baseline.json perf-results/quick/latest.json
