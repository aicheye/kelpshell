#!/bin/sh
# Set Clutter's paint debug flags in the running shell (lib/paintdebug.js),
# without a reload. With no arguments every flag is turned off.
#
#   dev/paint-debug.sh disable-clipped-redraws   repaint the whole screen each frame
#   dev/paint-debug.sh disable-offscreen-redirect
#   dev/paint-debug.sh disable-culling
#   dev/paint-debug.sh paint-damage-region       tint what each frame repaints
#   dev/paint-debug.sh trace-text                log changed texts that a frame does not repaint whole
#   dev/paint-debug.sh topic-backend             log Mutter's backend topic: the age of each reused buffer
#   dev/paint-debug.sh windows                   log the frame, buffer and surfaces of every window
#   dev/paint-debug.sh                           all off
f="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/kelpshell-paint-debug"
if [ $# -eq 0 ]; then
    command rm -f "$f"
else
    echo "$@" > "$f"
fi
sleep 0.5
journalctl --user --since "-2s" --no-pager -o cat | grep "kelpshell: paint debug" | tail -2
# trace-text: journalctl --user -f -o cat | grep "paint trace"
