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
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell"
WORK=""

# In a function, so that a download that stops halfway runs nothing.
main() {
    local tool tag file
    if [[ "$(id -u)" == 0 && -n "${SUDO_USER:-}" ]]; then
        echo "Run this without sudo: it installs for the current user." >&2
        exit 1
    fi
    for tool in curl sha256sum tar gzip; do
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
    mkdir -p "$DATA"
    WORK="$(mktemp -d "$DATA/.download.XXXXXX")"
    trap 'rm -rf "$WORK"' EXIT
    for file in kelpshell.tar.gz kelpshell.tar.gz.sha256; do
        curl -fsSL --retry 3 -o "$WORK/$file" "$URL/releases/download/$tag/$file" || {
            echo "Could not download $file. Nothing was installed." >&2
            exit 1
        }
    done
    if ! (cd "$WORK" && sha256sum --status -c kelpshell.tar.gz.sha256); then
        echo "kelpshell.tar.gz does not match its checksum. Nothing was installed." >&2
        exit 1
    fi
    tar -xzf "$WORK/kelpshell.tar.gz" --strip-components=1 -C "$WORK"

    # Piped from curl, the questions are answered on the terminal.
    if { : < /dev/tty; } 2>/dev/null; then
        "$WORK/install.sh" --copy "$@" < /dev/tty
    else
        "$WORK/install.sh" --copy "$@"
    fi
}

main "$@"
