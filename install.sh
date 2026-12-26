#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install Kelpshell from this folder, for the current user.
#
#   ./install.sh              install the programs some features need, build
#                             the native modules, link the extension and
#                             create a config file
#   ./install.sh --a2dp-only  also keep every Bluetooth headset out of the
#                             hands-free profile: better sound in calls, but
#                             the headset's own microphone is never used
#   ./install.sh --copy       copy the extension in place of the link; get.sh
#                             uses this to install a release
#
# With the link, edits in this folder apply the next time the shell loads the
# extension, and the folder has to stay where it is. get.sh installs a
# release, and updates it. uninstall.sh removes either.
set -euo pipefail

UUID="kelpshell@aicheye"
REPO="$(cd "$(dirname "$0")" && pwd)"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
TARGET="$DATA/gnome-shell/extensions/$UUID"
HANDSFREE="51-kelpshell-no-handsfree.conf"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/kelpshell"
WIREPLUMBER="${XDG_CONFIG_HOME:-$HOME/.config}/wireplumber/wireplumber.conf.d/$HANDSFREE"

URL="https://github.com/aicheye/kelpshell"
# What a copy leaves for later: uninstall.sh and the files that are named to
# the user. Beside the pictures of AirPods, which are the user's own.
KEPT="$DATA/kelpshell"
# v0.1.0-beta.2 put a clone here.
OLD_RELEASE="$KEPT/release"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

# shellcheck source=dev/scene.sh
source "$REPO/dev/scene.sh"
show=no bold="" green="" yellow="" plain=""
if [[ -t 1 ]]; then
    bold=$'\e[1m' green=$'\e[1;32m' yellow=$'\e[33m' plain=$'\e[0m'
fi

usage() {
    sed -n '3,16p' "$0" | sed 's/^# \{0,1\}//'
}

# v0.1.0-beta.2 could update by itself, with a timer.
remove_timer() {
    [[ -e "$UNITS/kelpshell-update.timer" ]] || return 0
    systemctl --user disable --now kelpshell-update.timer 2>/dev/null || true
    rm -f "$UNITS"/kelpshell-update.{timer,service}
    systemctl --user daemon-reload || true
}

# Put the extension in place: a link to this folder, or a copy of it. The copy
# is complete before it replaces the old one, which the shell may be using.
place() {
    local work
    mkdir -p "$(dirname "$TARGET")" "$KEPT" || return
    if [[ "$copy" == no ]]; then
        [[ -L "$TARGET" ]] || rm -rf "$TARGET"
        ln -sfn "$REPO/$UUID" "$TARGET"
        return
    fi
    work="$(mktemp -d "$KEPT/.copy.XXXXXX")" || return
    # rm: for developers, see dev/pack.sh.
    if cp -a "$REPO/$UUID" "$work/new" && rm -rf "$work/new/dev" &&
        echo "v$(version) $major" > "$work/new/.release" &&
        { [[ ! -e "$TARGET" && ! -L "$TARGET" ]] || mv -T "$TARGET" "$work/old"; }; then
        mv -T "$work/new" "$TARGET" && rm -rf "$work" && keep && return
        # The old one goes back.
        [[ ! -e "$work/old" ]] || mv -T "$work/old" "$TARGET"
    fi
    rm -rf "$work"
    return 1
}

keep() {
    cp "$REPO/uninstall.sh" "$REPO/config.example.jsonc" "$REPO/extras/wireplumber/$HANDSFREE" "$KEPT/" || return
    [[ ! -e "$OLD_RELEASE/install.sh" ]] || rm -rf "$OLD_RELEASE"
}

version() {
    sed -n 's/.*"version-name": *"\([^"]*\)".*/\1/p' "$REPO/$UUID/metadata.json"
}

# The languages of the session but English, by the names of tesseract. As
# languagesOf() of lib/languages.js, which then reads with them.
languages() {
    local locale key name seen=" en " list="${LANGUAGE:-}"
    for locale in ${list//:/ } "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}"; do
        [[ "$locale" =~ ^([a-z]+)(_[A-Z]+)?(\.[^@]*)?(@.*)?$ ]] || continue
        [[ "$seen" != *" ${BASH_REMATCH[1]} "* ]] || continue
        for key in "${BASH_REMATCH[1]}${BASH_REMATCH[2]}" "${BASH_REMATCH[1]}${BASH_REMATCH[4]}" "${BASH_REMATCH[1]}"; do
            name="$(sed -n "s/^$key //p" "$REPO/$UUID/data/languages.txt")"
            [[ -z "$name" ]] || break
        done
        seen+="${BASH_REMATCH[1]} "
        [[ -z "$name" ]] || echo "$name"
    done
}

# The programs in the table of docs/guide.md#other-programs, as packages. Asks
# about those that are missing. Without a terminal it only names them.
missing=() install=()
ask_programs() {
    local package answer language
    if command -v apt-get > /dev/null; then
        install=(sudo apt-get install -y)
        set -- gcc libglib2.0-dev pulseaudio-utils gjs ddcutil tesseract-ocr \
            gstreamer1.0-tools gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
        language=tesseract-ocr-
    elif command -v dnf > /dev/null; then
        install=(sudo dnf install -y)
        set -- gcc glib2-devel pulseaudio-utils ddcutil tesseract \
            gstreamer1-plugins-good gstreamer1-plugins-bad-free gstreamer1-plugin-openh264
        language=tesseract-langpack-
    elif command -v pacman > /dev/null; then
        install=(sudo pacman -S --needed --noconfirm)
        set -- gcc pkgconf ddcutil tesseract tesseract-data-eng \
            gst-plugins-good gst-plugins-bad gst-plugin-pipewire
        language=tesseract-data-
    else
        warn "For every feature, install the programs in $URL/blob/main/docs/guide.md#other-programs"
        return
    fi
    for package in $(languages); do
        # Debian has them with a dash: chi-sim.
        [[ "${install[1]}" != apt-get ]] || package="${package//_/-}"
        set -- "$@" "$language$package"
    done
    for package in "$@"; do
        if [[ "${install[1]}" == apt-get ]]; then
            [[ "$(dpkg-query -W -f='${Status}' "$package" 2>/dev/null)" == *" installed" ]]
        elif [[ "${install[1]}" == pacman ]]; then
            pacman -T "$package" > /dev/null
        else
            rpm -q --whatprovides "$package" > /dev/null 2>&1
        fi || missing+=("$package")
    done
    [[ ${#missing[@]} -gt 0 ]] || return 0

    if [[ -t 0 && -t 1 ]]; then
        printf 'Some features need packages that are not installed:\n\n'
        printf '  • %s\n' "${missing[@]}"
        read -r -p $'\n'"Install them now? [Y/n] " answer || answer=n
        echo
        # The password now, and not in the middle of the scene.
        if [[ ! "$answer" =~ ^[Nn] ]] && sudo -v; then
            sudo -n true 2>/dev/null || show=no
            return
        fi
    fi
    later
}

later() {
    # Arch supports new packages only together with an upgrade of the others.
    [[ "${install[1]}" != pacman ]] || install=(sudo pacman -Syu --needed)
    warn "To install them later: ${install[*]} ${missing[*]}"
    missing=()
}

install_programs() {
    local package found=()
    if [[ "${install[1]}" == apt-get ]]; then
        # apt-get installs nothing when it does not know one of them.
        sudo apt-get update < /dev/null || true
        for package in "${missing[@]}"; do
            if apt-cache show "$package" > /dev/null 2>&1; then found+=("$package"); fi
        done
        [[ ${#found[@]} -gt 0 ]] || return 1
        sudo env DEBIAN_FRONTEND=noninteractive "${install[@]:1}" "${found[@]}" < /dev/null
    elif [[ "${install[1]}" == dnf ]]; then
        # Not strict: one that it does not know does not stop the others.
        "${install[@]}" --setopt=strict=0 "${missing[@]}" < /dev/null
    else
        "${install[@]}" "${missing[@]}" < /dev/null
    fi
}

# What is said at the end, below the scene.
notes=()
note() { notes+=("${green}✓${plain} $1"); }
warn() { notes+=("${yellow}!${plain} $1"); }

# work CAP LABEL COMMAND...: with the kelp growing to CAP percent, and what the
# command says in $LOG. Without the scene it says it here.
work() {
    local cap=$1 label=$2 status=0
    shift 2
    if [[ "$show" == yes ]]; then
        scene_start "$cap" "$label"
        "$@" > "$LOG" 2>&1 || status=$?
        scene_stop
    else
        echo "$label"
        "$@" || status=$?
    fi
    return "$status"
}

# Say that it is done, and what is left to do: only the steps that this
# computer still needs.
finish() {
    local enabled other step=0
    enabled="$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null || true)"
    next() {
        step=$((step + 1))
        printf '  %s. %s\n' "$step" "$1"
        [[ -z "${2:-}" ]] || printf '     %s%s%s\n' "$bold" "$2" "$plain"
    }

    echo
    [[ ${#notes[@]} -eq 0 ]] || printf '  %s\n' "${notes[@]}"
    printf '\n%s🌿 Kelpshell %s is installed. Welcome aboard!%s\n\nNext:\n' "$green" "$(version)" "$plain"
    for other in tiling-assistant@ubuntu.com tilingshell@ferrarodomenico.com forge@jmmaranan.com \
        paperwm@paperwm.github.com pop-shell@system76.com; do
        if [[ "$enabled" == *"'$other'"* ]]; then
            next "Turn off ${other%@*}, which moves the same windows:" "gnome-extensions disable $other"
        fi
    done
    next "Save your work, then log out and back in:" "gnome-session-quit --logout"
    if [[ "$enabled" != *"'$UUID'"* ]]; then
        next "Turn Kelpshell on:" "gnome-extensions enable $UUID"
    fi
    next "Press Super+/ to see every key."
    echo
}

a2dp=no copy=no release=no
for arg in "$@"; do
    case "$arg" in
    --a2dp-only) a2dp=yes ;;
    --copy) copy=yes ;;
    --auto-update) release=yes ;;   # what the timer of v0.1.0-beta.2 runs
    -h | --help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
    esac
done

if [[ "$(id -u)" == 0 && -n "${SUDO_USER:-}" ]]; then
    echo "Run this without sudo: it installs for the current user." >&2
    exit 1
fi

# The folder of the releases is not one to link: v0.1.0-beta.2 did.
if [[ "$copy" == no ]] && [[ "$release" == yes || "$REPO" -ef "$OLD_RELEASE" ]]; then
    [[ "$a2dp" == no ]] || exec "$REPO/get.sh" --a2dp-only
    exec "$REPO/get.sh"
fi

if [[ -e "$TARGET" && ! -L "$TARGET" && ! -e "$TARGET/.release" ]]; then
    echo "$TARGET is from another install. Remove it first: gnome-extensions uninstall $UUID" >&2
    exit 1
fi

remove_timer

LOG="$(mktemp)"
trap 'scene_end; rm -f "$LOG"' EXIT

printf '%s' "$green"
cat <<'EOF'

   _       _         _        _ _
  | |_____| |_ __ __| |_  ___| | |
  | / / -_) | '_ (_-< ' \/ -_) | |
  |_\_\___|_| .__/__/_||_\___|_|_|
            |_|
EOF
printf '%s\n' "$plain"
! scene_fits || show=yes

major=""
if command -v gnome-shell > /dev/null; then
    major="$(gnome-shell --version | grep -o '[0-9]\+' | head -1)"
    if ! grep -q "\"shell-version\".*\"$major\"" "$REPO/$UUID/metadata.json"; then
        warn "Kelpshell does not support GNOME Shell $major, so GNOME will not load it."
    fi
else
    warn "GNOME Shell is not installed."
fi

ask_programs
if [[ ${#missing[@]} -gt 0 ]]; then
    count="${#missing[@]} package$([[ ${#missing[@]} == 1 ]] || echo s)"
    if work 60 "Installing $count" install_programs; then
        note "$count"
    else
        [[ "$show" == no ]] || tail -n 5 "$LOG" >&2
        later
        show=no
    fi
fi

# Kelpshell runs without the native modules, with less smooth drawing and
# without what only they can do, see dev/build-native.sh.
if work 90 "Building the native modules" "$REPO/dev/build-native.sh"; then
    note "Native modules for GNOME $major"
else
    [[ "$show" == no ]] || tail -n 5 "$LOG" >&2
    warn "Native modules not built. Kelpshell works without them. To add them, install the packages and run this again."
    show=no
fi

if ! work 100 "Putting Kelpshell in place" place; then
    [[ "$show" == no ]] || cat "$LOG" >&2
    echo "Could not write $TARGET" >&2
    exit 1
fi
note "The extension, in ${TARGET/#"$HOME"/\~}"

# Only what the user changes goes in the file: a copy of every option would
# keep today's defaults for good.
mkdir -p "$CONFIG_DIR"
if [[ ! -e "$CONFIG_DIR/config.jsonc" ]]; then
    cat > "$CONFIG_DIR/config.jsonc" <<EOF
// Kelpshell configuration. Every option, with its default, is in
// $([[ "$copy" == yes ]] && echo "$KEPT" || echo "$REPO")/config.example.jsonc
{
}
EOF
    note "Your settings, in ${CONFIG_DIR/#"$HOME"/\~}/config.jsonc"
fi

# An update of a copy keeps it on.
if [[ "$a2dp" == yes || ( "$copy" == yes && -L "$WIREPLUMBER" ) ]]; then
    if [[ "$copy" == yes ]]; then from="$KEPT"; else from="$REPO/extras/wireplumber"; fi
    mkdir -p "$(dirname "$WIREPLUMBER")"
    ln -sfn "$from/$HANDSFREE" "$WIREPLUMBER"
    note "Bluetooth headsets keep their better sound, from the next login"
fi

finish
