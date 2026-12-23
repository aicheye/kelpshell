#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Pack the extension of the last commit for `gnome-extensions install`:
#
#   dev/pack.sh [DIR]    write kelpshell@aicheye.shell-extension.zip to DIR (default: .)
#
# The native modules are not in it: they are built for one version of GNOME
# Shell on one machine (dev/build-native.sh).
set -euo pipefail

UUID="kelpshell@aicheye"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(cd "${1:-.}" && pwd)/$UUID.shell-extension.zip"

cd "$REPO"
git archive --format=zip --add-file=LICENSE -o "$OUT" "HEAD:$UUID"
echo "$OUT"
