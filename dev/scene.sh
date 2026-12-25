# shellcheck shell=bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Kelp that grows in the terminal while install.sh, which sources this, works:
#
#   scene_fits              whether the terminal has room for it
#   scene_start CAP LABEL   grow to CAP percent, until scene_stop
#   scene_stop              grow the rest of the way to CAP, and stop
#   scene_end               stop at once, for the end of the script
#
# It is drawn by a process of its own, over its last frame. Nothing else may
# write to the terminal between a start and its stop.

SCENE_WIDTH=56
SCENE_LINES=11
SCENE_DIR=""
SCENE_PID=""

scene_fits() {
    local rows=0 columns=0
    [[ -t 1 && "${TERM:-dumb}" != dumb ]] || return 1
    read -r rows columns < <(stty size < /dev/tty 2>/dev/null) || return 1
    (( rows > SCENE_LINES && columns > SCENE_WIDTH ))
}

# scene_draw GROWTH FRAME LABEL
scene_draw() {
    local growth=$1 frame=$2 label=$3 sway=$(($2 / 5)) out="" line part char color i row depth height x
    local at=(2 8 15 21 30 36 43 50) tall=(5 7 4 6 7 3 6 5)
    local water=$'\e[34m' kelp=$'\e[32m' fish=$'\e[33m' bubble=$'\e[36m' plain=$'\e[0m' eol=$'\e[K\n'
    local spinner=('⠋' '⠙' '⠹' '⠸' '⠼' '⠴' '⠦' '⠧')

    line=""
    while (( ${#line} < SCENE_WIDTH + 4 )); do line+='~~^~'; done
    out+="  $bubble${line:$((sway % 4)):SCENE_WIDTH}$eol"
    for row in 0 1 2 3 4 5 6; do
        depth=$((7 - row))
        printf -v line '%*s' "$SCENE_WIDTH" ''
        # What swims is behind the kelp.
        if (( row == 1 && growth > 40 )); then
            x=$((frame / 2 % (SCENE_WIDTH - 3)))
            line="${line:0:x}><>${line:x+3}"
        elif (( row == 4 && growth > 70 )); then
            x=$((SCENE_WIDTH - 3 - frame / 3 % (SCENE_WIDTH - 3)))
            line="${line:0:x}<><${line:x+3}"
        fi
        for i in 0 1 2; do
            if (( (sway + i * 3) % 9 == depth )); then
                x=$((12 + i * 15))
                line="${line:0:x}o${line:x+1}"
            fi
        done
        for i in "${!at[@]}"; do
            height=$(((tall[i] * growth + 99) / 100))
            (( depth <= height )) || continue
            if (( (depth + sway + i) % 2 )); then part=' )}'; else part='{( '; fi
            (( depth < height )) || part="${part//[\{\}]/ }"
            line="${line:0:at[i]}$part${line:at[i]+3}"
        done
        for char in '(' ')' '{' '}' '<' '>' o; do
            case "$char" in
            o) color=$bubble ;;
            '<' | '>') color=$fish ;;
            *) color=$kelp ;;
            esac
            line="${line//"$char"/"$color$char$plain"}"
        done
        out+="  $line$eol"
    done
    line=""
    while (( ${#line} < SCENE_WIDTH )); do line+='.:::..::.:'; done
    out+="  $fish${line:0:SCENE_WIDTH}$plain$eol$eol"
    out+="  $water${spinner[frame % 8]}$plain $label$eol"
    printf '%s' "$out"
}

scene_loop() {
    local cap=$1 label=$2 growth=0 frame=0 pause stop lines=$((SCENE_LINES - 1))
    trap '' INT
    [[ ! -e "$SCENE_DIR/state" ]] || read -r growth frame < "$SCENE_DIR/state"
    while kill -0 $$ 2>/dev/null; do
        stop="$(cat "$SCENE_DIR/stop" 2>/dev/null || true)"
        [[ "$stop" != now ]] || break
        pause=0.12
        if [[ "$stop" == grown ]]; then
            (( growth < cap )) || break
            growth=$((growth + 3)) pause=0.04
        else
            growth=$((growth + (cap - growth + 39) / 40))
        fi
        (( growth <= cap )) || growth=$cap
        (( frame == 0 )) || printf '\e[%sA' "$lines"
        lines=$SCENE_LINES
        frame=$((frame + 1))
        scene_draw "$growth" "$frame" "$label"
        echo "$growth $frame" > "$SCENE_DIR/state"
        sleep "$pause"
    done
}

scene_start() {
    [[ -n "$SCENE_DIR" ]] || SCENE_DIR="$(mktemp -d)"
    rm -f "$SCENE_DIR/stop"
    printf '\e[?25l' > /dev/tty
    scene_loop "$@" &
    SCENE_PID=$!
}

scene_stop() {
    [[ -n "$SCENE_PID" ]] || return 0
    echo "${1:-grown}" > "$SCENE_DIR/stop"
    wait "$SCENE_PID" || true
    SCENE_PID=""
    # Without the line of what it was doing. After Ctrl+C the output is still
    # that of the command, which goes to the log.
    printf '\e[1A\e[K\e[?25h' > /dev/tty
}

scene_end() {
    scene_stop now
    [[ -z "$SCENE_DIR" ]] || rm -rf "$SCENE_DIR"
}
