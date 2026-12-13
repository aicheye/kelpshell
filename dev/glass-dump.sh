#!/bin/sh
# Log what the live blur of the running shell shows (lib/glass.js, Glass._dump),
# without a reload, which would build it again. For a stale blur: run this
# while it shows.
f="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/kelpshell-glass-dump"
command rm -f "$f"
: > "$f"
sleep 1
command rm -f "$f"
journalctl --user --since "-3s" --no-pager -o cat | grep "kelpshell glass:"
