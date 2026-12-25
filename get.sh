#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install the latest release of Kelpshell, or update to it:
#
#   curl -fsSL https://github.com/aicheye/kelpshell/releases/latest/download/get.sh | bash
#
# The options are those of install.sh, which does the rest from the files of
# the release. Give them after "bash -s --".
set -euo pipefail

URL="https://github.com/aicheye/kelpshell"
RELEASE="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/release"

# In a function, so that a download that stops halfway runs nothing.
main() {
    local tool tag
    if [[ "$(id -u)" == 0 && -n "${SUDO_USER:-}" ]]; then
        echo "Run this without sudo: it installs for the current user." >&2
        exit 1
    fi
    for tool in curl tar gzip; do
        command -v "$tool" > /dev/null || { echo "$tool is missing" >&2; exit 1; }
    done

    # GitHub sends this address on to .../releases/tag/<tag>.
    tag="$(curl -fsSL --retry 3 -o /dev/null -w '%{url_effective}' "$URL/releases/latest")"
    tag="${tag##*/}"
    if [[ ! "$tag" =~ ^v[0-9]+(\.[0-9]+)+$ ]]; then
        echo "No release found at $URL/releases" >&2
        exit 1
    fi

    echo "Downloading Kelpshell $tag"
    rm -rf "$RELEASE.new"
    mkdir -p "$RELEASE.new"
    curl -fsSL --retry 3 "$URL/releases/download/$tag/kelpshell.tar.gz" |
        tar -xz --strip-components=1 -C "$RELEASE.new"
    rm -rf "$RELEASE"
    mv "$RELEASE.new" "$RELEASE"

    # Piped from curl, the questions are answered on the terminal.
    if { : < /dev/tty; } 2>/dev/null; then
        "$RELEASE/install.sh" --copy "$@" < /dev/tty
    else
        "$RELEASE/install.sh" --copy "$@"
    fi
}

main "$@"
