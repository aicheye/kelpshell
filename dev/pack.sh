#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Pack the last commit for a release:
#
#   dev/pack.sh [DIR]    write the files to DIR (default: .)
#
#   kelpshell.tar.gz                       what get.sh installs
#   kelpshell@aicheye.shell-extension.zip  for `gnome-extensions install`
#   *.sha256                               the checksum of each, for `sha256sum -c`
#
# Neither archive has the native modules, which are built for one version of GNOME
# Shell on one machine (dev/build-native.sh), nor the reload and debug tools.
set -euo pipefail

UUID="kelpshell@aicheye"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(cd "${1:-.}" && pwd)"

cd "$REPO"
git archive --prefix=kelpshell/ -o "$OUT/kelpshell.tar.gz" HEAD \
    LICENSE config.example.jsonc get.sh install.sh uninstall.sh dev/build-native.sh dev/scene.sh native extras/wireplumber \
    "$UUID" ":!$UUID/dev"
git archive --format=zip --add-file=LICENSE -o "$OUT/$UUID.shell-extension.zip" "HEAD:$UUID" . ':!dev'
cd "$OUT"
for file in kelpshell.tar.gz "$UUID.shell-extension.zip"; do
    sha256sum "$file" > "$file.sha256"
done
echo "$OUT/kelpshell.tar.gz"
echo "$OUT/$UUID.shell-extension.zip"
