# shellcheck shell=bash
# SPDX-License-Identifier: GPL-3.0-or-later
# What the smoke tests share: each dev/smoke*.sh sources it with
# KELP_TEST_NAME set.

# The variables are for the scripts that source this.
# shellcheck disable=SC2034

REPO="$(cd "$(dirname "$0")/.." && pwd)"
UUID="kelpshell@aicheye"
ROOT="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/$KELP_TEST_NAME"
CONFIG="$ROOT/config/kelpshell/config.jsonc"
FAILED=0

headless() { "$REPO/dev/headless.sh" "$@"; }

# check NAME 'EXPR': EXPR has to become true in the shell within 8 s.
check() {
    local out=""
    for _ in $(seq 1 40); do
        out="$(headless js "!!($2)" 2>&1)" || true
        if [[ "$out" == "(true, 'true')" ]]; then
            echo "ok   $1"
            return
        fi
        sleep 0.2
    done
    echo "FAIL $1: $out"
    FAILED=1
}

js() {
    local out
    out="$(headless js "$1; 1" 2>&1)" || true
    if [[ "$out" != "(true,"* ]]; then
        echo "FAIL $1: $out"
        FAILED=1
    fi
}

# With dev/fakes/system.py only.
fake() {
    gdbus call --system -d org.bluez -o /fake -m "org.kelpshell.Fake.$1" "${@:2}"
}

# Errors with a line of the extension in their stack or about actors, and its
# own warnings, but for those of the config files above and of a machine with
# no wallpaper. The shell's own workspace slide sets a "value" that is not a
# number when workspaces are stacked, for the dots of the panel.
no_errors() {
    local errors
    errors="$(awk '
        function flush() { if (hit) printf "%s", block; block = ""; hit = 0 }
        /CRITICAL|WARNING|Shell-Message:|^\*\* / { flush(); bad = /CRITICAL/; warning = /WARNING/ }
        { block = block $0 "\n" }
        bad && /kelpshell@aicheye|(St|Clutter|GObject)-CRITICAL/ &&
            !/"-?nan" of type .gdouble. .* property .value./ { hit = 1 }
        warning && /kelpshell: / && !/config\.jsonc|kelpshell: (backdrop|reload):/ { hit = 1 }
        END { flush() }' "$ROOT/shell.log")"
    if [[ -z "$errors" ]]; then
        echo "ok   no errors in the log"
    else
        echo "FAIL errors in the log:"
        head -c 6000 <<< "$errors"
        FAILED=1
    fi
}

trap 'headless stop' EXIT
