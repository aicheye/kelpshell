# SPDX-License-Identifier: GPL-3.0-or-later
# Write one glyph of the SF Symbols font as path commands in JSON, for
# lib/fingerprint.js, which fills it with Cairo:
#
#   sf-path.py FONT CODE OUT.json
#
# CODE is the code point after U+100000, in hexadecimal. The glyph is put
# in a square of 1 by 1, as wide or as high as the square and in its
# middle, with y going down. The file is {"commands": [[op, x, y, ...]]},
# op one of M, L, C (two control points, then the point) and Z.

import json
import sys

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import RecordingPen
from fontTools.ttLib import TTFont

font_path, code, out = sys.argv[1], sys.argv[2], sys.argv[3]
font = TTFont(font_path)
glyphs = font.getGlyphSet()
glyph = glyphs[font.getBestCmap()[0x100000 + int(code, 16)]]

bounds = BoundsPen(glyphs)
glyph.draw(bounds)
x0, y0, x1, y1 = bounds.bounds
size = max(x1 - x0, y1 - y0)
dx = (size - (x1 - x0)) / 2
dy = (size - (y1 - y0)) / 2


def point(p):
    # Font units have y going up.
    return [round((p[0] - x0 + dx) / size, 5), round((y1 - p[1] + dy) / size, 5)]


recording = RecordingPen()
glyph.draw(recording)
commands = []
for op, args in recording.value:
    if op == 'moveTo':
        commands.append(['M', *point(args[0])])
    elif op == 'lineTo':
        commands.append(['L', *point(args[0])])
    elif op == 'curveTo':
        commands.append(['C', *[v for p in args for v in point(p)]])
    elif op == 'qCurveTo':
        # A quadratic curve, as cubic ones, from the point before it.
        start = commands[-1][-2:]
        *controls, end = [point(p) for p in args]
        # Implied points between two control points.
        pts = [controls[0]]
        for a, b in zip(controls, controls[1:]):
            pts.append([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
            pts.append(b)
        pts.append(end)
        current = start
        for i in range(0, len(pts) - 1, 2):
            q, e = pts[i], pts[i + 1]
            c1 = [current[0] + 2 / 3 * (q[0] - current[0]), current[1] + 2 / 3 * (q[1] - current[1])]
            c2 = [e[0] + 2 / 3 * (q[0] - e[0]), e[1] + 2 / 3 * (q[1] - e[1])]
            commands.append(['C', *c1, *c2, *e])
            current = e
    elif op in ('closePath', 'endPath'):
        commands.append(['Z'])

with open(out, 'w') as f:
    json.dump({'commands': commands}, f, separators=(',', ':'))
