#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Check that the parts of the stylesheet use the design system.

style/_theme.scss holds every size, colour and speed. In the other files,
room (padding, margin, spacing), text sizes, corner radii, speeds and the
fg() colours must be its tokens. A value that is not, because the shape is
GNOME's or has its own geometry, says why in a comment on its line:

    border-radius: 36px; /* own: GNOME's quick settings */

Run by npm run lint. Prints each value that is neither and exits 1.
"""
import re
import sys
from pathlib import Path

STYLE = Path(__file__).resolve().parent.parent / 'style'
DECL = re.compile(r'^\s*([-a-z]+)\s*:\s*([^;]*);(.*)$')
ROOM = re.compile(r'^(padding|margin)(-[a-z]+)?$|^spacing$')
TOKENED = {'font-size', 'transition-duration', 'border-radius', 'icon-size'}


def raw(prop, value):
    if 'fg(' in value:
        return True
    if ROOM.match(prop) or prop in TOKENED:
        return any(re.fullmatch(r'[0-9.]+(px|ms)', v) and v != '0px' for v in value.split())
    return False


def main():
    bad = []
    for path in sorted(STYLE.glob('_*.scss')):
        if path.name == '_theme.scss':
            continue
        for number, line in enumerate(path.read_text().splitlines(), 1):
            m = DECL.match(line)
            if m and raw(m.group(1), m.group(2)) and '/* own:' not in m.group(3):
                bad.append(f'{path.relative_to(STYLE.parent)}:{number}: {line.strip()}')
    for line in bad:
        print(line)
    if bad:
        print(f'{len(bad)} values are not tokens of style/_theme.scss and say no reason (/* own: ... */).')
        sys.exit(1)


if __name__ == '__main__':
    main()
