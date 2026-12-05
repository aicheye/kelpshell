# SPDX-License-Identifier: GPL-3.0-or-later
# Trace pictures of glyphs (black on clear, as on apple.com) into symbolic
# SVGs, for dev/airpods-mode-icons.sh. The pictures draw the person of the
# glyph at different sizes: each is scaled so the shoulders, the shape that
# reaches lowest, are as wide in all, and all sit on the same line.
#
#   trace-glyph.py DIR name=PICTURE[:faint]...
#
# :faint draws the part around the head, the shape that reaches highest,
# at 40 % (Off is Noise Cancellation with its ring faint, as macOS draws it).

import sys

import numpy
import potrace
from PIL import Image

SCALE = 4   # traced at 4 times the size, for smooth curves

out_dir = sys.argv[1]
jobs = [arg.split('=') for arg in sys.argv[2:]]


def points(curve):
    return [curve.start_point] + [s.end_point for s in curve.segments] + \
        [p for s in curve.segments for p in ([s.c] if s.is_corner else [s.c1, s.c2])]


def bounds(curves):
    ps = [p for c in curves for p in points(c)]
    return min(p.x for p in ps), min(p.y for p in ps), max(p.x for p in ps), max(p.y for p in ps)


traced = {}
for name, path in jobs:
    picture = Image.open(path.split(':')[0]).convert('RGBA')
    alpha = picture.getchannel('A').resize((picture.width * SCALE, picture.height * SCALE), Image.LANCZOS)
    curves = potrace.Bitmap(numpy.array(alpha) <= 127).trace(turdsize=8, alphamax=1.0).curves
    shoulders = max(curves, key=lambda c: bounds([c])[3])
    traced[name] = (curves, bounds([shoulders]), bounds(curves))

# The square, in widths of the shoulders: room for the largest glyph. It is
# centred on the shoulders, so its width is twice the farthest any glyph
# reaches from their middle (the sparkle of Adaptive, right of them).
def reach(s, b):
    middle = (s[0] + s[2]) / 2
    return max(b[3] - b[1], 2 * max(middle - b[0], b[2] - middle)) / (s[2] - s[0])


room = max(reach(s, b) for _, s, b in traced.values())

for name, path in jobs:
    faint = path.endswith(':faint')
    curves, shoulders, _ = traced[name]

    def path_of(curve):
        d = f'M{curve.start_point.x:.1f} {curve.start_point.y:.1f}'
        for segment in curve.segments:
            if segment.is_corner:
                d += f'L{segment.c.x:.1f} {segment.c.y:.1f}L{segment.end_point.x:.1f} {segment.end_point.y:.1f}'
            else:
                d += (f'C{segment.c1.x:.1f} {segment.c1.y:.1f} {segment.c2.x:.1f} {segment.c2.y:.1f} '
                      f'{segment.end_point.x:.1f} {segment.end_point.y:.1f}')
        return d + 'Z'

    def top(curve):
        return bounds([curve])[1]

    # A hole is a curve of its own, inside the one around it: even-odd.
    ring = min(curves, key=top) if faint else None
    solid = ''.join(path_of(c) for c in curves if c is not ring)
    body = f'<path fill="#2e3436" fill-rule="evenodd" d="{solid}"/>'
    if ring is not None:
        body += f'<path fill="#2e3436" opacity="0.4" d="{path_of(ring)}"/>'
    side = room * (shoulders[2] - shoulders[0])
    x = (shoulders[0] + shoulders[2] - side) / 2
    with open(f'{out_dir}/{name}.svg', 'w') as out:
        out.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" '
                  f'viewBox="{x:.1f} {shoulders[3] - side:.1f} {side:.1f} {side:.1f}">{body}</svg>\n')
    print(name)
