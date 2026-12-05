# SPDX-License-Identifier: GPL-3.0-or-later
# Write glyphs of the SF Symbols font as symbolic SVGs, for
# dev/airpods-symbols.sh: square, the glyph in the middle, as wide or as
# high as the square.
#
#   sf-glyphs.py FONT DIR name=CODE...
#
# CODE is the code point after U+100000, in hexadecimal.

import sys

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont

# Room around the glyph, as a share of its larger side: none, as the
# symbolic icons of the theme fill their square.
ROOM = 0

font_path, out_dir = sys.argv[1], sys.argv[2]
font = TTFont(font_path)
cmap, glyphs = font.getBestCmap(), font.getGlyphSet()
for arg in sys.argv[3:]:
    name, code = arg.split('=')
    glyph = glyphs[cmap[0x100000 + int(code, 16)]]
    bounds = BoundsPen(glyphs)
    glyph.draw(bounds)
    x0, y0, x1, y1 = bounds.bounds
    size = max(x1 - x0, y1 - y0) * (1 + ROOM)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    pen = SVGPathPen(glyphs)
    glyph.draw(pen)
    # The font's y goes up, the SVG's down.
    with open(f'{out_dir}/{name}.svg', 'w') as out:
        out.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" '
                  f'viewBox="{cx - size / 2:.1f} {-cy - size / 2:.1f} {size:.1f} {size:.1f}">'
                  f'<path fill="#2e3436" transform="scale(1,-1)" d="{pen.getCommands()}"/></svg>\n')
    print(name)
