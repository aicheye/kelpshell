# SPDX-License-Identifier: GPL-3.0-or-later
# Render the arrival of AirPods as the iOS card shows it, from an AR model
# of Apple's (USDZ), as FRAMES pictures of SIZE px with a see-through
# background, for dev/airpods-turntables.sh:
#
#   blender -b --python airpods-turntable.py -- MODEL OUTDIR SIZE FRAMES KIND [FRAME]
#
# KIND pro: the closed case turns in, its lid opens and the buds rise out
# of it. KIND max: the headphones turn in. Both end at rest, turned a little
# to the left, and the card holds the last picture. With FRAME, only that
# picture, as OUTDIR/test-FRAME.png.
#
# The camera is orthographic and fitted to the model over every picture,
# so nothing is cut off at any point of the turn and the model stays in the
# middle.
import math
import sys

import bpy
import mathutils

args = sys.argv[sys.argv.index('--') + 1:]
model, out, size, frames, kind = args[0], args[1], int(args[2]), int(args[3]), args[4]
only = int(args[5]) if len(args) > 5 else None

MM = 0.001
REST_YAW = math.radians(-24)      # the pose the card holds
TURN_FROM = math.radians(-200)    # where the turn in starts
ELEVATION = math.radians(16)
MARGIN = 0.06                     # of the picture, on each side
BUD_DROP = 22 * 0.001             # how far down in the case the buds start

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.usd_import(filepath=model)
scene = bpy.context.scene
scene.render.fps = 60


def world_bounds(objects):
    mn = mathutils.Vector((1e9,) * 3)
    mx = -mn
    for o in objects:
        for c in o.bound_box:
            w = o.matrix_world @ mathutils.Vector(c)
            mn = mathutils.Vector(map(min, mn, w))
            mx = mathutils.Vector(map(max, mx, w))
    return mn, mx


def ease_out(t):
    return 1 - (1 - t) ** 3


def ease_in_out(t):
    return 3 * t * t - 2 * t * t * t


def phase(f, start, end):
    """0 before start, 1 after end, linear in between (frames)."""
    return min(1.0, max(0.0, (f - start) / max(1, end - start)))


meshes = [o for o in scene.objects if o.type == 'MESH']
mn, mx = world_bounds(meshes)
centre = (mn + mx) / 2

# Everything turns about a vertical axis through the middle of the model.
pivot = bpy.data.objects.new('pivot', None)
scene.collection.objects.link(pivot)
pivot.location = (centre.x, centre.y, 0)
for o in list(scene.objects):
    if o.parent is None and o is not pivot:
        o.parent = pivot
        o.matrix_parent_inverse = pivot.matrix_world.inverted()

end = frames - 1
turn_end = round(end * (0.55 if kind == 'pro' else 0.9))
for f in range(frames):
    t = ease_out(phase(f, 0, turn_end))
    pivot.rotation_euler = (0, 0, TURN_FROM + (REST_YAW - TURN_FROM) * t)
    pivot.keyframe_insert('rotation_euler', index=2, frame=f)

if kind == 'pro':
    # The lid and the buds are fitted and moved in the model's own axes:
    # turned, the X axis the lid closes about is not along its hinge.
    pivot.rotation_euler = (0, 0, 0)
    bpy.context.view_layer.update()
    # The lid: the empty that holds every mesh above the back of the case.
    def holder(name):
        return bpy.data.objects.get(name)

    lid = holder('kpaqGvvhsGowTJD')
    buds = [holder('BLvfImZvTRtJYtd'), holder('bqtvQbjelRVbbzz')]
    body = [o for o in meshes if o.name in ('PbyprcDTNELITty', 'VZSJcdVppUhaAIr')]
    if not lid or not all(buds) or not body:
        sys.exit('the parts of the case are not where they were')
    bmn, bmx = world_bounds(body)
    # The lid closes about the back edge of the top of the case: found as
    # the hinge and angle that lay its open shape on the top of the body.
    lid_meshes = [o for o in lid.children_recursive if o.type == 'MESH']
    open_matrix = lid.matrix_world.copy()
    target_y = (bmn.y, bmx.y)
    best = None
    for hy in [bmx.y - k * 0.5 * MM for k in range(0, 9)]:
        for hz in [bmx.z + k * 0.5 * MM for k in range(-4, 9)]:
            hinge = mathutils.Vector((0, hy, hz))
            for deg in range(40, 181):
                rot = (mathutils.Matrix.Translation(hinge) @
                       mathutils.Matrix.Rotation(math.radians(deg), 4, 'X') @
                       mathutils.Matrix.Translation(-hinge))
                lid.matrix_world = rot @ open_matrix
                bpy.context.view_layer.update()
                lmn, lmx = world_bounds(lid_meshes)
                err = (abs(lmn.y - target_y[0]) + abs(lmx.y - target_y[1]) +
                       abs(lmn.z - bmx.z) * 2)
                if best is None or err < best[0]:
                    best = (err, hinge, deg)
    lid.matrix_world = open_matrix
    bpy.context.view_layer.update()
    _, hinge, closed_deg = best
    print(f'LID hinge y={hinge.y / MM:.1f} z={hinge.z / MM:.1f} mm, closes by {closed_deg} deg, '
          f'error {best[0] / MM:.2f} mm')
    lid_from, lid_to = round(end * 0.42), round(end * 0.72)
    for f in range(frames):
        a = closed_deg * (1 - ease_in_out(phase(f, lid_from, lid_to)))
        rot = (mathutils.Matrix.Translation(hinge) @
               mathutils.Matrix.Rotation(math.radians(a), 4, 'X') @
               mathutils.Matrix.Translation(-hinge))
        lid.matrix_world = rot @ open_matrix
        lid.keyframe_insert('location', frame=f)
        lid.keyframe_insert('rotation_euler', frame=f)
        lid.keyframe_insert('scale', frame=f)

    # The buds: in their wells until the lid is open, then up and forward
    # to where the model has them, over the front of the case.
    bud_meshes = [m for b in buds for m in b.children_recursive if m.type == 'MESH']
    umn, _ = world_bounds(bud_meshes)
    back = mathutils.Vector((0, (bmn.y + bmx.y) / 2 - umn.y - 4 * MM, -BUD_DROP))
    rise_from, rise_to = round(end * 0.6), end - round(end * 0.06)
    for bud in buds:
        top = bud.matrix_world.copy()
        for f in range(frames):
            k = 1 - ease_out(phase(f, rise_from, rise_to))
            bud.matrix_world = mathutils.Matrix.Translation(back * k) @ top
            bud.keyframe_insert('location', frame=f)
            hidden = f < rise_from
            for m in [bud, *bud.children_recursive]:
                m.hide_render = hidden
                m.keyframe_insert('hide_render', frame=f)
        bud.matrix_world = top

# Every key is held as it is: the values above are already eased.
for action in bpy.data.actions:
    for fc in getattr(action, 'fcurves', []):
        for k in fc.keyframe_points:
            k.interpolation = 'CONSTANT'
    for layer in getattr(action, 'layers', []):
        for strip in layer.strips:
            for bag in strip.channelbags:
                for fc in bag.fcurves:
                    for k in fc.keyframe_points:
                        k.interpolation = 'CONSTANT'

# The camera: in front, a little above, looking at the middle, fitted.
cam_data = bpy.data.cameras.new('cam')
cam_data.type = 'ORTHO'
cam = bpy.data.objects.new('cam', cam_data)
scene.collection.objects.link(cam)
extent = max(mx - mn)
look = mathutils.Vector((0, math.cos(ELEVATION), -math.sin(ELEVATION)))
cam.location = centre - look * extent * 10
cam.rotation_euler = (math.pi / 2 - ELEVATION, 0, 0)
scene.camera = cam
bpy.context.view_layer.update()

to_cam = cam.matrix_world.inverted()
lo = mathutils.Vector((1e9, 1e9))
hi = -lo
for f in range(frames):
    scene.frame_set(f)
    for o in scene.objects:
        if o.type != 'MESH' or o.hide_render:
            continue
        for c in o.bound_box:
            p = to_cam @ (o.matrix_world @ mathutils.Vector(c))
            lo = mathutils.Vector((min(lo.x, p.x), min(lo.y, p.y)))
            hi = mathutils.Vector((max(hi.x, p.x), max(hi.y, p.y)))
span = max(hi.x - lo.x, hi.y - lo.y)
cam_data.ortho_scale = span / (1 - 2 * MARGIN)
mid = (lo + hi) / 2
cam.location = cam.matrix_world @ mathutils.Vector((mid.x, mid.y, 0))
print(f'FIT span {span / MM:.1f} mm')

# Studio light: a soft world and three area lights.
world = bpy.data.worlds.new('world')
world.use_nodes = True
bg = world.node_tree.nodes['Background']
bg.inputs[0].default_value = (1, 1, 1, 1)
bg.inputs[1].default_value = 0.35
scene.world = world
for name, loc, energy, sz in [
        ('key', (-1.2, -1.5, 1.6), 60, 1.2),
        ('fill', (1.5, -1.0, 0.6), 25, 1.5),
        ('rim', (0.3, 1.6, 1.2), 40, 1.0)]:
    light = bpy.data.lights.new(name, 'AREA')
    light.energy = energy * extent * extent * 10
    light.size = sz * extent
    obj = bpy.data.objects.new(name, light)
    obj.location = centre + mathutils.Vector(loc) * extent * 2
    direction = centre - obj.location
    obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    scene.collection.objects.link(obj)

scene.render.engine = 'CYCLES'
scene.cycles.samples = 32
scene.cycles.use_denoising = True
scene.cycles.device = 'CPU'
scene.render.film_transparent = True
scene.render.resolution_x = size
scene.render.resolution_y = size
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.view_settings.view_transform = 'AgX'
scene.frame_start = 0
scene.frame_end = end
scene.render.filepath = f'{out}/'

if only is not None:
    scene.frame_set(only)
    scene.render.filepath = f'{out}/test-{only:03d}.png'
    bpy.ops.render.render(write_still=True)
else:
    bpy.ops.render.render(animation=True)
