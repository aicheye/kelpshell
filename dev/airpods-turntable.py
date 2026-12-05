# SPDX-License-Identifier: GPL-3.0-or-later
# Render an AR model of AirPods (USDZ) turning once about the vertical axis,
# as FRAMES pictures of SIZE px with a see-through background, for
# dev/airpods-turntables.sh:
#
#   blender -b --python airpods-turntable.py -- MODEL OUTDIR SIZE FRAMES [ENGINE] [FRAME]
#
# ENGINE: CYCLES (the default) or EEVEE. With FRAME, only that picture, as
# OUTDIR/test-FRAME.png.
import math
import sys

import bpy
import mathutils

args = sys.argv[sys.argv.index('--') + 1:]
model, out, size, frames = args[0], args[1], int(args[2]), int(args[3])
engine = args[4] if len(args) > 4 else 'CYCLES'
only = int(args[5]) if len(args) > 5 else None

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.usd_import(filepath=model)
scene = bpy.context.scene

# Every imported object under one pivot at the middle of the model.
meshes = [o for o in scene.objects if o.type == 'MESH']
mn = mathutils.Vector((1e9,) * 3)
mx = -mn
for o in meshes:
    for c in o.bound_box:
        w = o.matrix_world @ mathutils.Vector(c)
        mn = mathutils.Vector(map(min, mn, w))
        mx = mathutils.Vector(map(max, mx, w))
centre = (mn + mx) / 2
extent = max(mx - mn)
pivot = bpy.data.objects.new('pivot', None)
scene.collection.objects.link(pivot)
pivot.location = centre
for o in scene.objects:
    if o.parent is None and o is not pivot:
        o.parent = pivot
        o.matrix_parent_inverse = pivot.matrix_world.inverted()

# A turn about the vertical axis, evenly: the last frame meets the first.
scene.frame_start = 0
scene.frame_end = frames - 1
pivot.rotation_euler = (0, 0, 0)
pivot.keyframe_insert('rotation_euler', index=2, frame=0)
pivot.rotation_euler = (0, 0, 2 * math.pi)
pivot.keyframe_insert('rotation_euler', index=2, frame=frames)
for fc in pivot.animation_data.action.fcurves if hasattr(pivot.animation_data.action, 'fcurves') else []:
    for k in fc.keyframe_points:
        k.interpolation = 'LINEAR'
try:
    for layer in pivot.animation_data.action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                for fc in bag.fcurves:
                    for k in fc.keyframe_points:
                        k.interpolation = 'LINEAR'
except AttributeError:
    pass

# Camera in front, a little above, looking at the middle.
cam_data = bpy.data.cameras.new('cam')
cam_data.lens = 85
cam = bpy.data.objects.new('cam', cam_data)
scene.collection.objects.link(cam)
elev = math.radians(14)
dist = extent * 3.6
cam.location = centre + mathutils.Vector((0, -dist * math.cos(elev), dist * math.sin(elev)))
cam.rotation_euler = (math.pi / 2 - elev, 0, 0)
scene.camera = cam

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

scene.render.engine = 'CYCLES' if engine == 'CYCLES' else 'BLENDER_EEVEE'
if engine == 'CYCLES':
    scene.cycles.samples = 32
    scene.cycles.use_denoising = True
    scene.cycles.device = 'CPU'
scene.render.film_transparent = True
scene.render.resolution_x = size
scene.render.resolution_y = size
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.view_settings.view_transform = 'AgX'
scene.render.filepath = f'{out}/'

if only is not None:
    scene.frame_set(only)
    scene.render.filepath = f'{out}/test-{only:03d}.png'
    bpy.ops.render.render(write_still=True)
else:
    bpy.ops.render.render(animation=True)
