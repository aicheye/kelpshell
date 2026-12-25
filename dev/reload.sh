#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Load Kelpshell's code again in the running session, without logging out.
#
#   dev/reload.sh          build the stylesheets, then reload lib/ and them
#
# kelpshell@aicheye/dev/loader.js copies lib/ to a new folder and runs it in
# place of the old code (see the top of that file). A change to extension.js,
# to that folder or to a native module still needs a new login. For a test shell of
# dev/headless.sh, which has its own bus: dev/headless.sh run dev/reload.sh
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"
npm run --silent css

result=$(gdbus call --session --dest org.gnome.Shell --object-path /dev/kelpshell \
    --method dev.kelpshell.Dev.Reload --timeout 60)
# gdbus prints ('text',)
if [[ "$result" == "('reloaded',)" ]]; then
    echo "reloaded"
else
    printf '%b\n' "$result" >&2
    exit 1
fi
