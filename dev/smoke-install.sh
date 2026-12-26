#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install the last commit with get.sh in new containers, as a user does from
# the README, load it in GNOME Shell, install it again, and check that uninstall.sh leaves
# nothing:
#
#   dev/smoke-install.sh ubuntu:24.04 fedora:43
#
# The packages are the real ones. Only curl is a stand-in, which gives the
# files of dev/pack.sh in place of those on GitHub.
set -euo pipefail

URL=https://github.com/aicheye/kelpshell
UUID=kelpshell@aicheye

if [[ "${1:-}" != --inside ]]; then
    [[ $# -gt 0 ]] || { sed -n '3,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
    REPO="$(cd "$(dirname "$0")/.." && pwd)"
    WORK="$(mktemp -d)"
    trap 'rm -rf "$WORK"' EXIT
    chmod 755 "$WORK"
    "$REPO/dev/pack.sh" "$WORK" > /dev/null
    cp "$REPO/get.sh" "$REPO/dev/smoke-install.sh" "$WORK/"
    failed=0 pids=()
    for image in "$@"; do
        docker run --rm -v "$WORK:/release:ro" "$image" bash /release/smoke-install.sh --inside 2>&1 |
            sed -u "s/^/[$image] /" &
        pids+=($!)
    done
    for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
    exit "$failed"
fi

fail() { echo "FAIL $1"; [[ ! -f "${2:-}" ]] || tail -n 40 "$2"; exit 1; }

echo "Installing GNOME Shell"
if command -v apt-get > /dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    { apt-get update && apt-get install -y --no-install-recommends gnome-shell sudo python3-dbusmock python3-gi \
        dbus dbus-daemon libgl1-mesa-dri libegl1 adwaita-icon-theme; } > /tmp/packages.log 2>&1 ||
        fail "GNOME Shell installs" /tmp/packages.log
    rm -rf /var/lib/apt/lists/*   # get.sh has to look for packages itself
elif command -v pacman > /dev/null; then
    pacman -Syu --noconfirm gnome-shell sudo python-dbusmock python-gobject mesa adwaita-icon-theme \
        > /tmp/packages.log 2>&1 || fail "GNOME Shell installs" /tmp/packages.log
else
    dnf install -y --setopt=install_weak_deps=False gnome-shell sudo tar gzip python3-dbusmock python3-gobject \
        dbus-daemon mesa-dri-drivers adwaita-icon-theme > /tmp/packages.log 2>&1 ||
        fail "GNOME Shell installs" /tmp/packages.log
fi

useradd -m tester
echo 'export LANGUAGE=fr_CA:en' > /etc/profile.d/kelp-test.sh
echo 'tester ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/tester
TAG="v$(tar -xzOf /release/kelpshell.tar.gz "kelpshell/$UUID/metadata.json" | sed -n 's/.*"version-name": *"\([^"]*\)".*/\1/p')"
cat > /usr/local/bin/curl <<EOF
#!/bin/sh
args="\$*" out=/dev/stdout
case "\$args" in *" -o /home/"*) out="\${args##* -o }" out="\${out%% *}" ;; esac
case "\$args" in
*$URL/releases/latest) echo $URL/releases/tag/$TAG ;;
*$URL/releases/download/$TAG/kelpshell.tar.gz*) cat "/release/\${args##*/}" > "\$out" ;;
*$URL/releases/latest/download/get.sh) cat /release/get.sh ;;
*) echo "curl: \$*" >&2; exit 22 ;;
esac
EOF
chmod +x /usr/local/bin/curl

# Run a command on a terminal of its own, and answer yes to the question.
cat > /tmp/answer.py <<'EOF'
import fcntl, os, pty, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    # With room for the scene.
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 100, 0, 0))
    os.environ['TERM'] = 'xterm'
    os.execvp('bash', ['bash', '-c', sys.argv[1]])
seen, answered = b'', False
while True:
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    seen += data
    sys.stdout.buffer.write(data)
    if not answered and b'[Y/n]' in seen:
        os.write(fd, b'y\n')
        answered = True
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
EOF
get() { su - tester -c "python3 /tmp/answer.py 'set -o pipefail; curl -fsSL $URL/releases/latest/download/get.sh | bash -s -- $*'"; }

DATA=/home/tester/.local/share
TARGET="$DATA/gnome-shell/extensions/$UUID"

# A container has no logind, which the shell asks about the session.
mkdir -p /run/dbus
dbus-daemon --system --fork 2>/dev/null
setsid python3 -m dbusmock --system --template logind > /dev/null 2>&1 &
gdbus wait --system --timeout 30 org.freedesktop.login1
install -d -o tester -m 700 "/run/user/$(id -u tester)"
install -d -m 1777 /tmp/.X11-unix

# session.sh NAME [COMMAND]: a session of GNOME Shell with Kelpshell turned on,
# if it is installed. COMMAND runs in it, or the shell is killed without one.
# Then every file and setting of the user goes to NAME.files and NAME.settings.
cat > /tmp/session.sh <<EOF
state=\$HOME/.local/state/kelpshell
gnome-shell --headless --virtual-monitor 1920x1080 --wayland-display kelp-test > /tmp/shell.log 2>&1 &
gdbus wait --session --timeout 30 org.gnome.Shell || exit 1
sleep 2
# Kelpshell runs, and has changed settings of GNOME: both files are there. The
# shell is asked, since gnome-extensions info needs a display on GNOME 46.
changed() {
    [[ "\$(gdbus call --session -d org.gnome.Shell -o /org/gnome/Shell \\
        -m org.gnome.Shell.Extensions.GetExtensionInfo $UUID)" == *"'state': <1.0>"* &&
        -e \$state/settings.json && -e \$state/keybindings.json ]]
}
if [[ -e \$HOME/${TARGET#/home/tester/} ]]; then
    gnome-extensions enable $UUID || exit 1
    for _ in \$(seq 60); do
        sleep 0.5
        ! changed || break
    done
    changed || exit 1
    # The files that Kelpshell writes a moment later.
    sleep 5
fi
if [[ -n "\${2:-}" ]]; then bash -c "\$2" || exit 1; else kill -KILL %1; fi
sleep 1
gsettings list-recursively | LC_ALL=C sort -u > /tmp/\$1.settings
kill %1 2>/dev/null
find \$HOME -mindepth 1 | LC_ALL=C sort > /tmp/\$1.files
EOF
session() {
    su - tester -c "XDG_CURRENT_DESKTOP=GNOME XDG_RUNTIME_DIR=/run/user/$(id -u tester) dbus-run-session bash /tmp/session.sh $*" \
        > /tmp/session.log 2>&1
}
# clean NAME: the same files and settings as before the install, but for the
# config, and for what GNOME and other programs write by themselves.
clean() {
    local kind left=""
    for kind in files settings; do
        [[ -s "/tmp/before.$kind" && -s "/tmp/$1.$kind" ]] || { echo "no list of $kind"; return 1; }
        left+="$(LC_ALL=C comm -3 <(grep -vE "$NOT_OURS" "/tmp/before.$kind") <(grep -vE "$NOT_OURS" "/tmp/$1.$kind"))"
    done
    [[ -z "$left" ]] || { echo "$left"; return 1; }
}
NOT_OURS='^/home/tester/([.]config/kelpshell(/config.jsonc)?|[.]local/state|[.]local/share/(gvfs-metadata|evolution)/.*|[.]cache/(dconf|ddcutil|fontconfig|gstreamer|ibus|mesa_shader_cache).*)$'

session before true || fail "GNOME Shell starts" /tmp/shell.log

get > /tmp/first.log 2>&1 || fail "get.sh installs" /tmp/first.log
grep -q 'Install them now' /tmp/first.log || fail "get.sh asks for the packages" /tmp/first.log
grep -q 'Building the native modules' /tmp/first.log || fail "the kelp grows" /tmp/first.log
grep -q "Kelpshell ${TAG#v} is installed" /tmp/first.log || fail "get.sh says that it is done" /tmp/first.log
echo "ok   get.sh installs $TAG"
[[ " $(tesseract --list-langs 2>&1 | xargs) " == *" fra "* ]] || fail "it installs the language of the user"
for element in pipewiresrc h264parse mp4mux; do
    gst-inspect-1.0 --exists "$element" || fail "windows are recorded, as MP4: no $element"
done
gst-inspect-1.0 --exists openh264enc || gst-inspect-1.0 --exists x264enc || fail "windows are recorded as MP4"
echo "ok   it installs what copies French text and records MP4"
[[ -d "$TARGET" && ! -L "$TARGET" && ! -e "$TARGET/dev" ]] || fail "it is a copy without the developer tools"
echo "ok   it is a copy without the developer tools"
kept="$(find "$DATA/kelpshell" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort | xargs)"
[[ "$kept" == "51-kelpshell-no-handsfree.conf config.example.jsonc uninstall.sh" ]] || fail "only what is needed is kept: $kept"
echo "ok   only what is needed is kept"
major="$(gnome-shell --version | grep -o '[0-9]\+' | head -1)"
[[ -n "$(ls "$TARGET/native/$major" 2>/dev/null)" ]] || fail "the native modules are built" /tmp/first.log
echo "ok   the native modules are built"

session killed || fail "GNOME Shell $major loads it" /tmp/shell.log
echo "ok   GNOME Shell $major loads it"

get > /tmp/second.log 2>&1 || fail "get.sh installs over it" /tmp/second.log
! grep -q 'Install them now' /tmp/second.log || fail "every package was installed the first time" /tmp/second.log
echo "ok   get.sh installs over it, with every package there"

# The settings that the killed shell left changed are put back by the next one.
session running "$DATA/kelpshell/uninstall.sh" || fail "it uninstalls" /tmp/session.log
clean running > /tmp/left.log || fail "it leaves nothing when it was running" /tmp/left.log
echo "ok   it leaves nothing when it was running"

get --a2dp-only > /tmp/third.log 2>&1 || fail "get.sh installs again" /tmp/third.log
session killed || fail "GNOME Shell $major loads it again" /tmp/shell.log
su - tester -c "XDG_CURRENT_DESKTOP=GNOME XDG_RUNTIME_DIR=/run/user/$(id -u tester) dbus-run-session bash -c \
    '$DATA/kelpshell/uninstall.sh && gsettings list-recursively | LC_ALL=C sort -u > /tmp/stopped.settings'" \
    > /tmp/remove.log 2>&1 || fail "it uninstalls outside GNOME" /tmp/remove.log
su - tester -c "find /home/tester -mindepth 1 | LC_ALL=C sort > /tmp/stopped.files"
clean stopped > /tmp/left.log || fail "it leaves nothing when GNOME was killed" /tmp/left.log
echo "ok   it leaves nothing when GNOME was killed"
