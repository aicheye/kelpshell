#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build the native modules for the installed GNOME Shell:
#
#   native/decorations.c   server-side decorations for chosen Wayland clients
#   native/drag.c          dragging files from the shell into a Wayland client
#   native/scroll.c        touchpad scroll events, given to the extension first
#   native/x11size.c       the size of X11 windows after the Xwayland scale changes
#   native/capture.c       what each screen cast shows, and marks no cast shows
#   native/text.c          the paint volume of text, and pan gestures made small
#   native/heap.c          freed memory given back to the system
#   native/opaque.c        the opaque region of a masked window, without its corners
#   native/shapes.c        the shapes, outlines and shades of windows and cards, drawn in C
#   native/layout.c        the layouts of the cards' bins and their soft shadows
#
#   dev/build-native.sh
#
# Needs gcc and the GLib headers (Fedora: gcc glib2-devel). The modules go to
# kelpshell@aicheye/native/<shell version>/ and are loaded by the next shell
# that starts. They use Mutter functions that are not in its public headers,
# so they are only loaded by the shell version they were built for: run this
# again after an upgrade of GNOME.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
for tool in gcc pkg-config gnome-shell; do
    command -v "$tool" > /dev/null || { echo "$tool is missing" >&2; exit 1; }
done
pkg-config --exists gio-2.0 || { echo "the GLib headers are missing" >&2; exit 1; }
VERSION="$(gnome-shell --version | grep -o '[0-9]\+' | head -1)"
OUT="$REPO/kelpshell@aicheye/native/$VERSION"

# Built beside the old modules, which stay as they are when one does not build.
mkdir -p "$OUT"
WORK="$(mktemp -d "$OUT/.build.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
# -z now: every function is looked up when a module is loaded. A shell
# without one of them then refuses the module, and does not stop at the first
# call of that function.
for source in "$REPO"/native/*.c; do
    # shellcheck disable=SC2046
    gcc -shared -fPIC -O2 -Wall -Wextra -Wno-unused-parameter -Wl,-z,now \
        $(pkg-config --cflags gio-2.0) \
        -o "$WORK/libkelp-$(basename "$source" .c).so" "$source"
done
for module in "$WORK"/*.so; do
    mv -f "$module" "$OUT/"
    echo "$OUT/$(basename "$module")"
done
