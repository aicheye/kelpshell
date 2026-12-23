#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Measure what Kelpshell costs, in test shells of dev/headless.sh.
#
#   dev/bench.sh compare         Kelpshell, then stock GNOME Shell, each in a
#                                fresh test shell with the same windows: CPU
#                                and frames at rest, memory, and CPU, GPU and
#                                frame times while one window draws every frame
#   dev/bench.sh frames [N]      in the running test shell, N rounds (default
#                                2) of the frames each interaction takes
#   dev/bench.sh schemes [N]     in the running test shell, N rounds of the
#                                frames of a change to light and back to dark
#   dev/bench.sh record FILE S   record the shell's profiler for S seconds,
#                                then dev/bench/marks FILE lists the marks
#
# BENCH_SIZE (default 2560x1440@144) is the monitor of compare. The frame
# budget is 1000 / its refresh rate. Needs gcc and sysprof-capture-devel for
# dev/bench/marks.c, which is built on first use.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BENCH="$REPO/dev/bench"
SIZE="${BENCH_SIZE:-2560x1440@144}"
HZ="${SIZE##*@}"
[[ "$HZ" == "$SIZE" ]] && HZ=60
BUDGET=$(awk "BEGIN { printf \"%.2f\", 1000 / $HZ }")
NAME="${KELP_TEST_NAME:-kelpshell-test}"
MARKS="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/kelpshell-bench/marks"
CAPTURE="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/kelpshell-bench/capture.syscap"

marks_tool() {
    if [[ ! -x "$MARKS" || "$BENCH/marks.c" -nt "$MARKS" ]]; then
        mkdir -p "$(dirname "$MARKS")"
        # shellcheck disable=SC2046
        gcc -O2 -o "$MARKS" "$BENCH/marks.c" $(pkg-config --cflags --libs sysprof-capture-4)
    fi
}

headless() { KELP_TEST_NAME="$NAME" "$REPO/dev/headless.sh" "$@"; }

js() { headless js "$1" | sed -E "s/^\(true, '\"?//; s/\"?'\)$//"; }

# The gnome-shell process of test shell $NAME.
shell_pid() {
    local p
    for p in $(pgrep -x gnome-shell); do
        if tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep -x "XDG_RUNTIME_DIR=.*/$NAME/run" > /dev/null; then
            echo "$p"
            return
        fi
    done
    echo "no test shell $NAME" >&2
    exit 1
}

# With the session bus of test shell $NAME.
on_bus() {
    local bus="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/$NAME/bus"
    DBUS_SESSION_BUS_ADDRESS="$(cat "$bus")" "$@"
}

record() { on_bus python3 -I "$BENCH/record.py" "$1" "$2"; }

cpu_ticks() { awk '{print $14 + $15}' "/proc/$1/stat"; }

# ns of graphics engine time of the process, each DRM client counted once.
gpu_ns() {
    local f
    for f in /proc/"$1"/fdinfo/*; do
        awk '/^drm-client-id/ {c = $2} /^drm-engine-gfx/ {print c, $2}' "$f" 2>/dev/null
    done | sort -u -k1,1 | awk '{s += $2} END {print s + 0}'
}

# MB of buffers the process allocated on the GPU, each DRM client counted once.
gpu_mb() {
    local f
    for f in /proc/"$1"/fdinfo/*; do
        awk '/^drm-client-id/ {c = $2} /^drm-total-vram/ {print c, $2}' "$f" 2>/dev/null
    done | sort -u -k1,1 | awk '{s += $2} END {print int(s / 1024)}'
}

count_frames() {
    js "if (!globalThis.__benchFrames) { globalThis.__benchFrames = {n: 0}; global.stage.connect('after-paint', () => __benchFrames.n++); } __benchFrames.n = 0; 1" > /dev/null
}

open_windows() {
    local i
    for i in $(seq 1 "$1"); do
        headless run gjs "$BENCH/anim.js" "W$i" static > /dev/null 2>&1 &
        sleep 1.2
    done
}

# The frame rectangles of the test windows, by app id, as JSON.
BENCH_WINDOWS="global.get_window_actors().map(a => a.meta_window).filter(w => w.get_title() === 'bench')"
window_rects() {
    js "JSON.stringify(Object.fromEntries($BENCH_WINDOWS.map(w => { const r = w.get_frame_rect(); return [w.get_gtk_application_id(), [r.x, r.y, r.width, r.height]]; })))"
}

# Give the test windows the frame rectangles of window_rects: the stock
# shell's windows get the sizes Kelpshell's tiling gave them, so that both
# shells hold client buffers of the same size.
place_windows() {
    js "const r = JSON.parse('$1'); for (const w of $BENCH_WINDOWS) { const x = r[w.get_gtk_application_id()]; if (x) w.move_resize_frame(true, ...x); } 1" > /dev/null
}

measure() {
    local label=$1 pid c0 c1 g0 g1 frames
    # Without $2, the rectangles of the windows are kept in MOVING for the
    # next measure; with it, the windows get those rectangles.
    pid=$(shell_pid)
    # Input, then the rest: after 5 s without input Kelpshell gives freed
    # memory back (lib/heap.js), as it does when a user stops working.
    headless key Shift_L
    sleep 3
    count_frames
    c0=$(cpu_ticks "$pid")
    sleep 10
    c1=$(cpu_ticks "$pid")
    frames=$(js "__benchFrames.n")
    js "imports.system.gc(); 1" > /dev/null
    sleep 4
    printf '%-10s at rest: cpu %3d ms/s, %4d frames in 10 s | memory: anon %4d MB, rss %4d MB, gpu %4d MB\n' \
        "$label" $(( (c1 - c0) * 1000 / $(getconf CLK_TCK) / 10 )) "$frames" \
        "$(awk '/RssAnon/ {print int($2 / 1024)}' "/proc/$pid/status")" \
        "$(awk '/VmRSS/ {print int($2 / 1024)}' "/proc/$pid/status")" "$(gpu_mb "$pid")"

    headless run gjs "$BENCH/anim.js" Moving > /dev/null 2>&1 &
    sleep 2
    # The drawing window too gets Kelpshell's size in the stock shell.
    if [[ -n "${2:-}" ]]; then
        place_windows "$2"
    else
        MOVING=$(window_rects)
    fi
    sleep 2
    count_frames
    c0=$(cpu_ticks "$pid")
    g0=$(gpu_ns "$pid")
    record "$CAPTURE" 10
    c1=$(cpu_ticks "$pid")
    g1=$(gpu_ns "$pid")
    frames=$(js "__benchFrames.n")
    printf '%-10s one window drawing: cpu %4d us/frame, gpu %4d us/frame | %s\n' "$label" \
        $(( (c1 - c0) * 1000000 / $(getconf CLK_TCK) / (frames + 1) )) $(( (g1 - g0) / 1000 / (frames + 1) )) \
        "$("$MARKS" "$CAPTURE" frames "$BUDGET" | sed -E 's/^frames +//; s/ +\(.*//')"
}

compare() {
    marks_tool
    local rects
    echo "monitor $SIZE, frame budget $BUDGET ms, 6 windows"
    headless start "$SIZE" > /dev/null
    open_windows 6
    sleep 2
    rects=$(window_rects)
    measure kelpshell
    KELP_STOCK=1 headless start "$SIZE" > /dev/null
    open_windows 6
    place_windows "$rects"
    measure stock "$MOVING"
}

interaction() {
    local label=$1
    shift
    record "$CAPTURE" 2.2 &
    sleep 0.4
    headless key "$@"
    wait
    "$MARKS" "$CAPTURE" "$label" "$BUDGET"
}

# A change of the colour scheme, as the quick setting makes it: every
# stylesheet is loaded again and every widget restyled.
scheme() {
    local label=$1
    record "$CAPTURE" 3 &
    sleep 0.4
    on_bus gsettings set org.gnome.desktop.interface color-scheme "$2"
    wait
    "$MARKS" "$CAPTURE" "$label" "$BUDGET"
}

frames() {
    marks_tool
    local round
    for round in $(seq 1 "${1:-2}"); do
        echo "round $round, frame budget $BUDGET ms"
        interaction launcher Super_L
        interaction launcher-close Escape
        interaction overview Super_L space
        interaction overview-close Escape
        interaction clipboard Super_L v
        interaction clipboard-close Escape
        interaction control Super_L i
        interaction control-close Escape
        interaction today Super_L n
        interaction today-close Escape
        interaction shortcuts Super_L slash
        interaction shortcuts-close Escape
        interaction focus-left Super_L Left
        interaction focus-right Super_L Right
        interaction ws-down Super_L Page_Down
        interaction ws-up Super_L Page_Up
        interaction sidebar-hide Super_L b
        interaction sidebar-show Super_L b
        scheme light prefer-light
        scheme dark prefer-dark
    done
}

case "${1:-}" in
compare) compare ;;
frames) frames "${2:-2}" ;;
schemes) marks_tool; for _ in $(seq 1 "${2:-2}"); do scheme light prefer-light; scheme dark prefer-dark; done ;;
record) marks_tool; record "$2" "$3"; echo "$MARKS $2" ;;
*) sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
