#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Pack the last commit for a release:
#
#   dev/pack.sh [DIR]    write the files to DIR (default: .)
#
#   kelpshell.tar.gz         what get.sh installs
#   kelpshell.tar.gz.sha256  its checksum, for `sha256sum -c`
#
# The archive does not have the native modules, which are built for one version of
# GNOME Shell on one machine (dev/build-native.sh), nor the reload and debug tools.
set -euo pipefail

UUID="kelpshell@aicheye"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(cd "${1:-.}" && pwd)"

cd "$REPO"
git archive --prefix=kelpshell/ -o "$OUT/kelpshell.tar.gz" HEAD \
    LICENSE config.example.jsonc get.sh install.sh uninstall.sh dev/build-native.sh dev/scene.sh native extras/wireplumber \
    "$UUID" ":!$UUID/dev"
cd "$OUT"
sha256sum kelpshell.tar.gz > kelpshell.tar.gz.sha256
echo "$OUT/kelpshell.tar.gz"
