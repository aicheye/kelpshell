// SPDX-License-Identifier: GPL-3.0-or-later

// The opaque region of a window cut by a mask, without the corners.
//
// Mutter draws nothing of what lies under the opaque region of a window
// (meta_surface_actor_cull_redraw_clip() and _unobscured()), and draws the
// region itself without blending and without the window's mask
// (do_paint_content() in meta-shaped-texture.c). Both only at an opacity of
// 255. lib/corners.js cuts a Wayland window to its rounded shape with a
// mask, so that a client that calls its square corners opaque still gets
// round ones; it gave the surface an opacity of 254 for that, and Mutter
// then drew the wallpaper and the windows under every such window on each
// frame the window changed. lib/tiling.js clips a window at the edge of its
// strip, and Mutter culls under the opaque region without looking at the
// clip, so a clipped window had an empty effect that turned the culling off
// for it.
//
// Here the surface keeps its opacity of 255, and the module keeps the
// client's opaque region of the surface and gives Mutter a copy that leaves
// out the four corners of the shape, what lies outside the shape, and what
// the clip cuts away. Mutter then draws the inside of the window unblended
// and nothing under it, and the corners, the edge and the client's shadow
// with the mask. Measured with a window of 1210 x 1453 that drew each frame
// on a monitor of 2560 x 1440 at 144 Hz: graphics time 790 to 330 us per
// frame (the stock shell: 360 to 380). Mutter's culling of the other
// windows then costs it the CPU time it costs the stock shell: its
// before_paint went from 18 to 72 us per frame (stock: 49).
//
// The client sends a new opaque region with its commits, and Mutter replaces
// the shaped texture's region with it. Before every frame (the stage's
// before-update and before-paint) the module looks whether the region is
// still its own, and cuts the new one when it is not.
//
// The extension reaches the module through a GObject of the type
// KelpOpaque, which it finds by name. Its action signals:
//
//   attach (stage)                     follow the frames of the stage
//   cut (texture, mask, x1, y1, x2, y2, top_radius, radius) -> boolean
//                                      cut the opaque region of a shaped
//                                      texture that has the mask: the shape
//                                      in units of the surface. False when
//                                      the texture is not one this module
//                                      knows the layout of.
//   uncut (texture)                    give the texture back its region
//   clip (texture, clipped, x, y, width, height) -> boolean
//                                      the clip of the window, in units of
//                                      the surface; true when the texture is
//                                      cut, so that the clip is taken care
//                                      of here
//
// Mutter's MetaShapedTexture is private: its struct is copied from
// meta-shaped-texture.c of Mutter 51, and the module touches a texture only
// when the type's instance size is that of the copy and the mask pointer
// of the copy is the mask the texture has.

#include <gio/gio.h>
#include <math.h>
#include <string.h>

// ------------------------------------------------------------------- Mutter

typedef struct _MtkRegion MtkRegion;
typedef struct { int x, y, width, height; } MtkRectangle;

extern MtkRegion *mtk_region_copy (const MtkRegion *region);
extern MtkRegion *mtk_region_ref (MtkRegion *region);
extern void mtk_region_unref (MtkRegion *region);
extern void mtk_region_intersect_rectangle (MtkRegion *region, const MtkRectangle *rect);
extern void mtk_region_subtract_rectangle (MtkRegion *region, const MtkRectangle *rect);
extern GType meta_shaped_texture_get_type (void);

// MetaShapedTexture of Mutter.
typedef struct {
    GObject parent;
#if KELP_GNOME >= 47
    gpointer clutter_context;
#endif
    gpointer texture;
    gpointer mask_texture;
#if KELP_GNOME >= 47
    gpointer color_state;
#endif
#if KELP_GNOME <= 50
    gpointer snippet;
#endif
    gpointer base_pipeline;
    gpointer combined_pipeline;
#if KELP_GNOME == 46
    gpointer unmasked_pipeline, unmasked_tower_pipeline;
    gpointer masked_pipeline, masked_tower_pipeline;
    gpointer unblended_pipeline, unblended_tower_pipeline;
#endif
    gpointer texture_mipmap;
    gboolean is_y_inverted;
    MtkRegion *opaque_region;
    MtkRegion *clip_region;
    gboolean size_invalid;
    int transform;
    gboolean has_viewport_src_rect;
    struct { float x, y, width, height; } viewport_src_rect;
    gboolean has_viewport_dst_size;
    int viewport_dst_width;
    int viewport_dst_height;
    int tex_format;
    int tex_width, tex_height;
    int fallback_width, fallback_height;
    int dst_width, dst_height;
    int buffer_scale;
    guint create_mipmaps : 1;
#if KELP_GNOME >= 49
    int premult;
    int coeffs;
#endif
} ShapedTexture;

// ---------------------------------------------------------------- the cuts

typedef struct {
    ShapedTexture *texture;
    MtkRegion *client;   // the client's region, owned here
    MtkRegion *mine;     // the region given to Mutter, with a reference here
    double shape[4];     // x1, y1, x2, y2
    double top_radius, radius;
    gboolean clipped;
    double clip[4];      // x, y, width, height
} Cut;

// ShapedTexture * -> Cut *
static GHashTable *cuts;
// ShapedTexture * -> double[5]: clipped, x, y, width, height, for windows
// that are clipped before they are cut.
static GHashTable *clips;
static gboolean layout_ok;

static void
rect_out (MtkRegion *region, double x1, double y1, double x2, double y2)
{
    MtkRectangle r;

    r.x = (int) floor (x1);
    r.y = (int) floor (y1);
    r.width = (int) ceil (x2) - r.x;
    r.height = (int) ceil (y2) - r.y;
    if (r.width > 0 && r.height > 0)
        mtk_region_subtract_rectangle (region, &r);
}

/** The client's region with what is not drawn opaque left out. */
static MtkRegion *
cut_region (Cut *cut)
{
    MtkRegion *region = mtk_region_copy (cut->client);
    const double *s = cut->shape;
    // A corner's square, and a pixel more for its edge.
    double top = ceil (cut->top_radius) + 1;
    double bottom = ceil (cut->radius) + 1;
    MtkRectangle inside;

    inside.x = (int) ceil (s[0]);
    inside.y = (int) ceil (s[1]);
    inside.width = (int) floor (s[2]) - inside.x;
    inside.height = (int) floor (s[3]) - inside.y;
    mtk_region_intersect_rectangle (region, &inside);
    rect_out (region, s[0], s[1], s[0] + top, s[1] + top);
    rect_out (region, s[2] - top, s[1], s[2], s[1] + top);
    rect_out (region, s[0], s[3] - bottom, s[0] + bottom, s[3]);
    rect_out (region, s[2] - bottom, s[3] - bottom, s[2], s[3]);
    if (cut->clipped) {
        MtkRectangle clip;

        clip.x = (int) ceil (cut->clip[0]);
        clip.y = (int) ceil (cut->clip[1]);
        clip.width = (int) floor (cut->clip[0] + cut->clip[2]) - clip.x;
        clip.height = (int) floor (cut->clip[1] + cut->clip[3]) - clip.y;
        mtk_region_intersect_rectangle (region, &clip);
    }
    return region;
}

/** Give Mutter the cut region of the client's region the texture has. */
static void
apply (Cut *cut, gboolean again)
{
    ShapedTexture *t = cut->texture;

    if (t->opaque_region != cut->mine) {
        // A new region of the client's (or none), which the texture holds a
        // reference to: it is taken over.
        g_clear_pointer (&cut->client, mtk_region_unref);
        cut->client = t->opaque_region;
        t->opaque_region = NULL;
        again = TRUE;
    }
    if (!again)
        return;
    if (cut->mine && t->opaque_region == cut->mine)
        mtk_region_unref (t->opaque_region);
    g_clear_pointer (&cut->mine, mtk_region_unref);
    t->opaque_region = NULL;
    if (cut->client) {
        cut->mine = cut_region (cut);
        t->opaque_region = mtk_region_ref (cut->mine);
    }
}

static void
before_frame (gpointer stage, gpointer view, gpointer frame, gpointer data)
{
    GHashTableIter iter;
    gpointer value;

    g_hash_table_iter_init (&iter, cuts);
    while (g_hash_table_iter_next (&iter, NULL, &value))
        apply (value, FALSE);
}

/** Put the client's region back in the texture. */
static void
restore (Cut *cut, gboolean finalized)
{
    ShapedTexture *t = cut->texture;

    if (!finalized && t->opaque_region == cut->mine) {
        if (cut->mine)
            mtk_region_unref (t->opaque_region);
        t->opaque_region = cut->client;
        cut->client = NULL;
    }
    g_clear_pointer (&cut->client, mtk_region_unref);
    g_clear_pointer (&cut->mine, mtk_region_unref);
}

static void
texture_gone (gpointer data, GObject *where)
{
    Cut *cut = g_hash_table_lookup (cuts, where);

    g_hash_table_remove (clips, where);
    if (!cut)
        return;
    // The texture dropped its reference to its region: what is held here
    // is let go.
    restore (cut, TRUE);
    g_hash_table_remove (cuts, where);
}

static gboolean
kelp_opaque_cut (GObject *object, GObject *texture, GObject *mask,
                 double x1, double y1, double x2, double y2,
                 double top_radius, double radius)
{
    ShapedTexture *t = (ShapedTexture *) texture;
    Cut *cut;
    double *clip;

    if (!layout_ok || !texture || !G_TYPE_CHECK_INSTANCE_TYPE (texture, meta_shaped_texture_get_type ()) ||
        !mask || t->mask_texture != (gpointer) mask)
        return FALSE;
    cut = g_hash_table_lookup (cuts, t);
    if (!cut) {
        cut = g_new0 (Cut, 1);
        cut->texture = t;
        g_hash_table_insert (cuts, t, cut);
        if (!g_hash_table_contains (clips, t))
            g_object_weak_ref (texture, texture_gone, NULL);
        // Mutter's region becomes the client's, below.
        cut->mine = NULL;
    }
    clip = g_hash_table_lookup (clips, t);
    if (clip) {
        cut->clipped = clip[0] != 0;
        memcpy (cut->clip, clip + 1, sizeof cut->clip);
    }
    cut->shape[0] = x1;
    cut->shape[1] = y1;
    cut->shape[2] = x2;
    cut->shape[3] = y2;
    cut->top_radius = top_radius;
    cut->radius = radius;
    apply (cut, TRUE);
    return TRUE;
}

static void
kelp_opaque_uncut (GObject *object, GObject *texture)
{
    Cut *cut = texture ? g_hash_table_lookup (cuts, texture) : NULL;

    if (!cut)
        return;
    restore (cut, FALSE);
    g_hash_table_remove (cuts, texture);
    if (!g_hash_table_contains (clips, texture))
        g_object_weak_unref (texture, texture_gone, NULL);
}

static gboolean
kelp_opaque_clip (GObject *object, GObject *texture, gboolean clipped,
                  double x, double y, double width, double height)
{
    double *clip;
    Cut *cut;

    if (!texture || !G_TYPE_CHECK_INSTANCE_TYPE (texture, meta_shaped_texture_get_type ()))
        return FALSE;
    clip = g_hash_table_lookup (clips, texture);
    if (!clip) {
        clip = g_new0 (double, 5);
        if (!g_hash_table_contains (cuts, texture))
            g_object_weak_ref (texture, texture_gone, NULL);
        g_hash_table_insert (clips, texture, clip);
    }
    clip[0] = clipped;
    clip[1] = x;
    clip[2] = y;
    clip[3] = width;
    clip[4] = height;
    cut = g_hash_table_lookup (cuts, texture);
    if (!cut)
        return FALSE;
    if (cut->clipped != clipped || memcmp (cut->clip, clip + 1, sizeof cut->clip)) {
        cut->clipped = clipped;
        memcpy (cut->clip, clip + 1, sizeof cut->clip);
        apply (cut, TRUE);
    }
    return TRUE;
}

static void
kelp_opaque_attach (GObject *object, GObject *stage)
{
    static gpointer attached;

    if (!stage || attached == stage)
        return;
    attached = stage;
    g_signal_connect (stage, "before-update", G_CALLBACK (before_frame), NULL);
    g_signal_connect (stage, "before-paint", G_CALLBACK (before_frame), NULL);
}

// ------------------------------------------------------------------- module

typedef GObject KelpOpaque;
typedef GObjectClass KelpOpaqueClass;

static void
kelp_opaque_class_init (gpointer klass, gpointer data)
{
    GType type = G_TYPE_FROM_CLASS (klass);

    g_signal_new_class_handler ("attach", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_opaque_attach),
                                NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_OBJECT);
    g_signal_new_class_handler ("cut", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_opaque_cut),
                                NULL, NULL, NULL, G_TYPE_BOOLEAN, 8,
                                G_TYPE_OBJECT, G_TYPE_OBJECT,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE);
    g_signal_new_class_handler ("uncut", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_opaque_uncut),
                                NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_OBJECT);
    g_signal_new_class_handler ("clip", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_opaque_clip),
                                NULL, NULL, NULL, G_TYPE_BOOLEAN, 6,
                                G_TYPE_OBJECT, G_TYPE_BOOLEAN,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE);
}

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;
    GTypeQuery query;

    if (loaded)
        return;
    loaded = TRUE;
    g_type_module_use (G_TYPE_MODULE (module));
    cuts = g_hash_table_new_full (NULL, NULL, NULL, g_free);
    clips = g_hash_table_new_full (NULL, NULL, NULL, g_free);
    g_type_query (meta_shaped_texture_get_type (), &query);
    layout_ok = query.instance_size == sizeof (ShapedTexture);
    if (!layout_ok)
        g_warning ("kelpshell: MetaShapedTexture is %u bytes, not %zu: opaque regions are left as they are",
                   query.instance_size, sizeof (ShapedTexture));
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpOpaque",
                                   sizeof (KelpOpaqueClass), kelp_opaque_class_init,
                                   sizeof (KelpOpaque), NULL, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
