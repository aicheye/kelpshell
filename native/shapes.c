// SPDX-License-Identifier: GPL-3.0-or-later

// The shapes of windows and cards, their outlines and the shade, drawn with
// the shaders of lib/corners.js and lib/glass.js, in C.
//
// Clutter calls the paint of every actor in the redraw clip, and of every
// effect on it, on every frame it draws. Those calls were in JavaScript, and
// each call from C into GJS builds argument wrappers, enters a realm and
// builds the strings the uniforms were compared by:
//
//   - the overlay over each masked window (CornerOverlay): on a monitor of
//     2560 x 1440 at 144 Hz with seven windows, one of them drawing each
//     frame, about 200 us of CPU time per frame (perf, 1286 of 6279
//     samples), a third of what Kelpshell added to a frame;
//   - the paint_target of the offscreen effects that cut a window or a card
//     to its shape (CornerEffect, GlassEffect) and blur the live pictures
//     (BlurPass): 113 ms of the four collapses and expansions of the
//     sidebar measured, about 0.6 ms of each of their frames, and as much
//     in every frame a window under the sidebar draws;
//   - the paint volume of the glass layers rounded to steps (BufferSteps).
//
// The overlay stays a plain Clutter.Actor of the extension, and its
// content is a KelpOverlay, a ClutterContent made here. The effects stay
// classes of the extension, which keeps their state in JavaScript; the
// module puts its own paint_target in each class (hook) and is given the
// state of each effect by the same calls that change it there. The
// arithmetic is that of the JavaScript (lib/corners.js, lib/glass.js),
// which is still there for a shell without this module.
//
// KelpShapes, found by name, has the action signals of the module:
//
//   shade (on, x0, ramp, x1, y0, y1, r, g, b, strength)
//                                      where windows are darkened, in stage
//                                      pixels (setShade in lib/corners.js)
//   alone (delta)                      1 when a paint that shows a window by
//                                      itself starts, -1 when it ends
//   hook (type, kind, snippet, lookup) -> boolean
//                                      paint the effects of the class type
//                                      here: kind 0 a window (shaded), 1 a
//                                      card, 2 glass, 3 a blur pass; snippet
//                                      the fragment shader, lookup the
//                                      texture lookup of kinds 0 to 2
//   effect-shape (effect, x1, y1, x2, y2, radius, top_radius,
//                 r, g, b, a, outline_width, has_top, content_top)
//   effect-look (effect, r, g, b, strength, saturation, light)
//   effect-fade (effect, from, to)
//   effect-blur (effect, vertical, step)
//
// KelpOverlay, one for each overlay:
//
//   setup (pipeline, alone)            the pipeline with the shader, made by
//                                      the extension; alone: the overlay of
//                                      a thumbnail, which draws no shade
//   shape (x1, y1, x2, y2, radius, top_radius, r, g, b, a, outline_width)
//
// KelpBufferSteps: an effect that rounds the paint volume of its actor up
// to steps of 64 units (see lib/glass.js), and to at least the size given
// with steps-floor (effect, width, height) on KelpShapes.
//
// Its Clutter and Cogl functions and the class structures it uses are
// declared here, as Mutter 51 has them: the system has no headers of
// Mutter. The module checks the sizes of the classes when it is loaded.

#include <gio/gio.h>
#include <math.h>
#include <string.h>

// ---------------------------------------------------------- Clutter, Cogl

typedef struct _ClutterActor ClutterActor;
typedef struct _ClutterPaintNode ClutterPaintNode;
typedef struct _ClutterPaintContext ClutterPaintContext;
typedef struct _ClutterPaintVolume ClutterPaintVolume;
typedef struct _CoglPipeline CoglPipeline;
typedef struct _CoglSnippet CoglSnippet;
typedef struct _CoglTexture CoglTexture;
typedef GObject ClutterContent;
typedef GObject ClutterEffect;
typedef GObject ClutterOffscreenEffect;
typedef struct { float x, y, z; } Point3D;

typedef struct {
    GTypeInterface g_iface;
    gboolean (*get_preferred_size) (ClutterContent *content, float *width, float *height);
    void (*paint_content) (ClutterContent *content, ClutterActor *actor,
                           ClutterPaintNode *node, ClutterPaintContext *paint_context);
    void (*attached) (ClutterContent *content, ClutterActor *actor);
    void (*detached) (ClutterContent *content, ClutterActor *actor);
    void (*invalidate) (ClutterContent *content);
    void (*invalidate_size) (ClutterContent *content);
} ClutterContentInterface;

typedef struct {
    GObjectClass parent_class;     // GInitiallyUnownedClass
    void (*set_actor) (gpointer meta, ClutterActor *actor);
    void (*set_enabled) (gpointer meta, gboolean is_enabled);
} ClutterActorMetaClass;

typedef struct {
    ClutterActorMetaClass parent_class;
    gboolean (*pre_paint) (ClutterEffect *effect, ClutterPaintNode *node, ClutterPaintContext *ctx);
    void (*post_paint) (ClutterEffect *effect, ClutterPaintNode *node, ClutterPaintContext *ctx);
    gboolean (*modify_paint_volume) (ClutterEffect *effect, ClutterPaintVolume *volume);
    void (*paint) (ClutterEffect *effect, ClutterPaintNode *node, ClutterPaintContext *ctx, int flags);
    void (*paint_node) (ClutterEffect *effect, ClutterPaintNode *node, ClutterPaintContext *ctx, int flags);
    void (*pick) (ClutterEffect *effect, gpointer pick_context);
} ClutterEffectClass;

typedef struct {
    ClutterEffectClass parent_class;
    // Neither is called here.
    gpointer create_texture, create_pipeline;
    void (*paint_target) (ClutterOffscreenEffect *effect, ClutterPaintNode *node,
                          ClutterPaintContext *paint_context);
} ClutterOffscreenEffectClass;

extern GType clutter_content_get_type (void);
extern GType clutter_effect_get_type (void);
extern GType clutter_offscreen_effect_get_type (void);
extern float clutter_actor_get_resource_scale (ClutterActor *self);
extern float clutter_actor_get_width (ClutterActor *self);
extern float clutter_actor_get_height (ClutterActor *self);
extern void clutter_actor_get_size (ClutterActor *self, float *width, float *height);
extern void clutter_actor_get_scale (ClutterActor *self, double *scale_x, double *scale_y);
extern ClutterActor *clutter_actor_get_parent (ClutterActor *self);
extern gboolean clutter_actor_is_in_clone_paint (ClutterActor *self);
extern void clutter_actor_get_transformed_position (ClutterActor *self, float *x, float *y);
extern void clutter_actor_get_transformed_size (ClutterActor *self, float *width, float *height);
extern const ClutterPaintVolume *clutter_actor_get_paint_volume (ClutterActor *self);
extern ClutterActor *clutter_actor_meta_get_actor (gpointer meta);
extern void clutter_paint_volume_get_origin (const ClutterPaintVolume *pv, Point3D *vertex);
extern float clutter_paint_volume_get_width (const ClutterPaintVolume *pv);
extern float clutter_paint_volume_get_height (const ClutterPaintVolume *pv);
extern void clutter_paint_volume_set_width (ClutterPaintVolume *pv, float width);
extern void clutter_paint_volume_set_height (ClutterPaintVolume *pv, float height);
extern CoglPipeline *clutter_offscreen_effect_get_pipeline (ClutterOffscreenEffect *effect);
extern CoglTexture *clutter_offscreen_effect_get_texture (ClutterOffscreenEffect *effect);
extern ClutterPaintNode *clutter_pipeline_node_new (CoglPipeline *pipeline);
extern void clutter_paint_node_add_child (ClutterPaintNode *node, ClutterPaintNode *child);
extern void clutter_paint_node_add_texture_rectangles (ClutterPaintNode *node, const float *coords,
                                                       unsigned int n_rects);
extern void clutter_paint_node_unref (ClutterPaintNode *node);
extern int cogl_pipeline_get_uniform_location (CoglPipeline *pipeline, const char *uniform_name);
extern void cogl_pipeline_set_uniform_float (CoglPipeline *pipeline, int uniform_location,
                                             int n_components, int count, const float *value);
extern void cogl_pipeline_add_snippet (CoglPipeline *pipeline, CoglSnippet *snippet);
extern void cogl_pipeline_add_layer_snippet (CoglPipeline *pipeline, int layer, CoglSnippet *snippet);
extern void cogl_pipeline_set_layer_filters (CoglPipeline *pipeline, int layer_index,
                                             int min_filter, int mag_filter);
extern unsigned int cogl_texture_get_width (CoglTexture *texture);
extern unsigned int cogl_texture_get_height (CoglTexture *texture);

// CoglPipelineFilter
#define NEAREST 0x2600
#define LINEAR 0x2601
#define LINEAR_MIPMAP_LINEAR 0x2703

// ------------------------------------------------------------ shared state

// Where windows are darkened: see setShade() in lib/corners.js.
static struct {
    gboolean on;
    double x0, ramp, x1, y0, y1;
    double color[3];
    double strength;
} shade;

// More than 0 while a window is painted by itself (paintAlone() in
// lib/corners.js).
static int alone_paints;

static gboolean classes_ok;

#if KELP_GNOME >= 50

typedef int Location;

static Location
locate (CoglPipeline *pipeline, const char *name)
{
    return cogl_pipeline_get_uniform_location (pipeline, name);
}

static void
uniform (CoglPipeline *pipeline, Location location, int n, const float *value)
{
    if (location >= 0)
        cogl_pipeline_set_uniform_float (pipeline, location, n, 1, value);
}

#else

// lib/gnome49.js has given every part of a vector a uniform of its own,
// kelp_bounds_x and so on, as Cogl's own setter is out of reach there.
typedef struct { int whole, part[4]; } Location;

static Location
locate (CoglPipeline *pipeline, const char *name)
{
    Location location = {cogl_pipeline_get_uniform_location (pipeline, name), {0}};

    for (int i = 0; i < 4; i++) {
        char part[64];

        g_snprintf (part, sizeof part, "%s_%c", name, "xyzw"[i]);
        location.part[i] = cogl_pipeline_get_uniform_location (pipeline, part);
    }
    return location;
}

static void
uniform (CoglPipeline *pipeline, Location location, int n, const float *value)
{
    if (n == 1) {
        if (location.whole >= 0)
            cogl_pipeline_set_uniform_float (pipeline, location.whole, 1, 1, value);
        return;
    }
    for (int i = 0; i < n; i++) {
        if (location.part[i] >= 0)
            cogl_pipeline_set_uniform_float (pipeline, location.part[i], 1, 1, value + i);
    }
}

#endif

static double
limit (double r, const double *f)
{
    return fmax (0, fmin (r, fmin ((f[2] - f[0]) / 2, (f[3] - f[1]) / 2)));
}

/** Math.round of JavaScript: halves go up. */
static double
js_round (double v)
{
    return floor (v + 0.5);
}

// ------------------------------------------------------------ the overlay

typedef struct {
    GObject parent;
    CoglPipeline *pipeline;
    gboolean alone;
    gboolean has_shape;
    double frame[4];
    double radius, top_radius;
    double line[4];
    double outline_width;
    // The uniforms the pipeline has, to set only those that changed.
    Location loc_bounds, loc_radius, loc_line, loc_width;
    Location loc_shade, loc_shade_ramp, loc_shade_color;
    float set_shape[11];
    gboolean shape_set;
    float set_shade[9];
    gboolean shade_set;
} KelpOverlay;

typedef GObjectClass KelpOverlayClass;

static GObjectClass *overlay_parent_class;

/**
 * The shade for this paint. Returns whether it covers a part of the
 * actor, and that part, [x1, x2], in covered.
 */
static gboolean
overlay_shade (KelpOverlay *self, ClutterActor *actor, double scale, double covered[2])
{
    float range[4] = {0, 1, 0, 0};
    float ramp = 0;
    float color[4] = {0, 0, 0, 0};
    gboolean is_covered = FALSE;

    if (shade.on && alone_paints == 0 && !self->alone) {
        float ax, ay, aw, ah;
        double kx, ky, none;

        clutter_actor_get_transformed_position (actor, &ax, &ay);
        clutter_actor_get_transformed_size (actor, &aw, &ah);
        kx = aw > 0 ? clutter_actor_get_width (actor) / aw : 1;
        ky = ah > 0 ? clutter_actor_get_height (actor) / ah : 1;
        none = (shade.x1 - ax) * kx;
        if (none > 0 && isfinite (none)) {
            range[0] = (shade.x0 - ax) * kx * scale;
            range[1] = none * scale;
            range[2] = (shade.y0 - ay) * ky * scale;
            range[3] = (shade.y1 - ay) * ky * scale;
            ramp = (shade.ramp - ax) * kx * scale;
            color[0] = shade.color[0];
            color[1] = shade.color[1];
            color[2] = shade.color[2];
            color[3] = shade.strength;
            if (shade.strength > 0) {
                covered[0] = fmax (0, (shade.x0 - ax) * kx);
                covered[1] = none;
                is_covered = TRUE;
            }
        }
    }
    {
        float key[9] = {range[0], range[1], range[2], range[3], ramp,
                        color[0], color[1], color[2], color[3]};

        if (!self->shade_set || memcmp (key, self->set_shade, sizeof key)) {
            memcpy (self->set_shade, key, sizeof key);
            self->shade_set = TRUE;
            uniform (self->pipeline, self->loc_shade, 4, range);
            uniform (self->pipeline, self->loc_shade_ramp, 1, &ramp);
            uniform (self->pipeline, self->loc_shade_color, 4, color);
        }
    }
    return is_covered;
}

typedef struct {
    float coords[7 * 8];
    unsigned int n;
    const double *f;
    double unit;
} Rects;

/** A rectangle of the actor, within the frame, and its pixels. */
static void
add (Rects *r, double x1, double y1, double x2, double y2)
{
    const double *f = r->f;
    float *c = r->coords + r->n * 8;

    x1 = fmax (x1, f[0]);
    y1 = fmax (y1, f[1]);
    x2 = fmin (x2, f[2]);
    y2 = fmin (y2, f[3]);
    if (x2 <= x1 || y2 <= y1)
        return;
    c[0] = x1;
    c[1] = y1;
    c[2] = x2;
    c[3] = y2;
    c[4] = x1 * r->unit;
    c[5] = y1 * r->unit;
    c[6] = x2 * r->unit;
    c[7] = y2 * r->unit;
    r->n++;
}

static void
kelp_overlay_paint_content (ClutterContent *content, ClutterActor *actor,
                            ClutterPaintNode *root, ClutterPaintContext *paint_context)
{
    KelpOverlay *self = (KelpOverlay *) content;
    const double *f = self->frame;
    double scale, zoom, unit, width, edge, covered[2];
    float drawn_width, drawn_height, actor_width;
    double line[4];
    gboolean shaded;
    ClutterPaintNode *node;
    Rects rects;

    if (!self->has_shape || !self->pipeline)
        return;
    scale = fmax (1, js_round (clutter_actor_get_resource_scale (actor)));
    // Pixels of the screen for a unit of the actor. A thumbnail is drawn at
    // a third of its size or less, and its outline is then as the window's
    // seen from as far: a line of one pixel, as much fainter.
    clutter_actor_get_transformed_size (actor, &drawn_width, &drawn_height);
    actor_width = clutter_actor_get_width (actor);
    zoom = actor_width > 0 && drawn_width > 0 ? drawn_width / actor_width : 1;
    unit = scale * zoom;
    width = self->outline_width * unit;
    for (int i = 0; i < 4; i++)
        line[i] = width < 1 ? self->line[i] * width : self->line[i];
    {
        float key[11] = {f[0] * unit, f[1] * unit, f[2] * unit, f[3] * unit,
                         limit (self->top_radius, f) * unit, limit (self->radius, f) * unit,
                         line[0], line[1], line[2], line[3], fmax (1, width)};

        if (!self->shape_set || memcmp (key, self->set_shape, sizeof key)) {
            memcpy (self->set_shape, key, sizeof key);
            self->shape_set = TRUE;
            uniform (self->pipeline, self->loc_bounds, 4, key);
            uniform (self->pipeline, self->loc_radius, 2, key + 4);
            uniform (self->pipeline, self->loc_line, 4, key + 6);
            uniform (self->pipeline, self->loc_width, 1, key + 10);
        }
    }
    // The shaded part within the frame. A shade that ends left of the frame
    // covers none of it: the side band is drawn then as without a shade.
    shaded = overlay_shade (self, actor, unit, covered);
    if (shaded) {
        covered[0] = fmax (covered[0], f[0]);
        covered[1] = fmin (covered[1], f[2]);
        if (covered[1] <= covered[0])
            shaded = FALSE;
    }
    // Only where there is something to draw: the band along the edge that
    // holds the corners and the outline, and the shaded part.
    edge = fmax (fmax (self->radius, self->top_radius), self->outline_width) + 2;
    rects.n = 0;
    rects.f = f;
    rects.unit = unit;
    if (shaded) {
        double x1 = covered[0], x2 = covered[1];

        add (&rects, x1, f[1], x2, f[3]);
        add (&rects, f[0], f[1], x1, f[1] + edge);
        add (&rects, f[0], f[3] - edge, x1, f[3]);
        add (&rects, x2, f[1], f[2], f[1] + edge);
        add (&rects, x2, f[3] - edge, f[2], f[3]);
        add (&rects, f[0], f[1] + edge, fmin (x1, f[0] + edge), f[3] - edge);
        add (&rects, fmax (x2, f[2] - edge), f[1] + edge, f[2], f[3] - edge);
    } else {
        add (&rects, f[0], f[1], f[2], f[1] + edge);
        add (&rects, f[0], f[3] - edge, f[2], f[3]);
        add (&rects, f[0], f[1] + edge, f[0] + edge, f[3] - edge);
        add (&rects, f[2] - edge, f[1] + edge, f[2], f[3] - edge);
    }
    if (rects.n == 0)
        return;
    node = clutter_pipeline_node_new (self->pipeline);
    clutter_paint_node_add_child (root, node);
    clutter_paint_node_add_texture_rectangles (node, rects.coords, rects.n);
    clutter_paint_node_unref (node);
}

static gboolean
kelp_overlay_get_preferred_size (ClutterContent *content, float *width, float *height)
{
    return FALSE;
}

static void
kelp_overlay_setup (GObject *object, GObject *pipeline, gboolean alone)
{
    KelpOverlay *self = (KelpOverlay *) object;
    CoglPipeline *p = (CoglPipeline *) pipeline;

    g_clear_object (&self->pipeline);
    self->alone = alone;
    if (!p)
        return;
    self->pipeline = (CoglPipeline *) g_object_ref (pipeline);
    self->loc_bounds = locate (p, "kelp_bounds");
    self->loc_radius = locate (p, "kelp_radius");
    self->loc_line = locate (p, "kelp_line");
    self->loc_width = locate (p, "kelp_width");
    self->loc_shade = locate (p, "kelp_shade");
    self->loc_shade_ramp = locate (p, "kelp_shade_ramp");
    self->loc_shade_color = locate (p, "kelp_shade_color");
    self->shape_set = FALSE;
    self->shade_set = FALSE;
}

static void
kelp_overlay_shape (GObject *object, double x1, double y1, double x2, double y2,
                    double radius, double top_radius,
                    double r, double g, double b, double a, double outline_width)
{
    KelpOverlay *self = (KelpOverlay *) object;

    self->frame[0] = x1;
    self->frame[1] = y1;
    self->frame[2] = x2;
    self->frame[3] = y2;
    self->radius = radius;
    self->top_radius = top_radius;
    self->line[0] = r;
    self->line[1] = g;
    self->line[2] = b;
    self->line[3] = a;
    self->outline_width = outline_width;
    self->has_shape = TRUE;
}

static void
kelp_overlay_finalize (GObject *object)
{
    KelpOverlay *self = (KelpOverlay *) object;

    g_clear_object (&self->pipeline);
    overlay_parent_class->finalize (object);
}

static void
kelp_overlay_class_init (gpointer klass, gpointer data)
{
    GType type = G_TYPE_FROM_CLASS (klass);

    overlay_parent_class = g_type_class_peek_parent (klass);
    G_OBJECT_CLASS (klass)->finalize = kelp_overlay_finalize;
    g_signal_new_class_handler ("setup", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_overlay_setup),
                                NULL, NULL, NULL, G_TYPE_NONE, 2, G_TYPE_OBJECT, G_TYPE_BOOLEAN);
    g_signal_new_class_handler ("shape", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_overlay_shape),
                                NULL, NULL, NULL, G_TYPE_NONE, 11,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE);
}

static void
kelp_overlay_content_init (gpointer g_iface, gpointer data)
{
    ClutterContentInterface *iface = g_iface;

    iface->get_preferred_size = kelp_overlay_get_preferred_size;
    iface->paint_content = kelp_overlay_paint_content;
}

// ------------------------------------------------------------ the effects

enum { KIND_WINDOW, KIND_CARD, KIND_GLASS, KIND_BLUR, N_KINDS };

typedef struct {
    int kind;
    CoglSnippet *snippet;
    CoglSnippet *lookup;
} Hook;

// GType of a hooked class -> Hook
static GHashTable *hooks;
static void (*offscreen_paint_target) (ClutterOffscreenEffect *effect, ClutterPaintNode *node,
                                       ClutterPaintContext *paint_context);
static GQuark state_quark;

typedef struct {
    // The pipeline the shader was added to, with a reference: Clutter makes
    // a new one whenever the offscreen buffer is resized.
    CoglPipeline *pipeline;
    int filters;                      // what the layer has: NEAREST, LINEAR or TRILINEAR
    // The shape (setShape).
    gboolean has_frame;
    double frame[4], radius, top_radius, line[4], outline_width;
    gboolean has_top;
    double content_top;
    // The uniforms the pipeline has.
    gboolean geometry_set;
    float geometry_key[5];            // left, top, scale, texture width and height
    gboolean has_geometry;            // once a geometry was found
    double left, top, scale;          // bufferGeometry()
    gboolean shade_set;
    float shade_key[9];
    // Glass.
    gboolean has_look;
    float tint[3], look[3];
    CoglPipeline *look_pipeline;      // not a reference: compared only
    gboolean has_fade;
    double fade[2];
    gboolean fade_set;
    float fade_key[2];
    CoglPipeline *fade_pipeline;      // not a reference: compared only
    // Blur.
    gboolean vertical;
    double step;
    gboolean blur_set;
    float blur_key[7];
} EffectState;

static void
state_free (gpointer data)
{
    EffectState *state = data;

    g_clear_object (&state->pipeline);
    g_free (state);
}

static EffectState *
state_of (GObject *effect)
{
    EffectState *state = g_object_get_qdata (effect, state_quark);

    if (!state) {
        state = g_new0 (EffectState, 1);
        g_object_set_qdata_full (effect, state_quark, state, state_free);
    }
    return state;
}

static const Hook *
hook_of (GObject *effect)
{
    for (GType type = G_OBJECT_TYPE (effect); type; type = g_type_parent (type)) {
        const Hook *hook = g_hash_table_lookup (hooks, GSIZE_TO_POINTER (type));

        if (hook)
            return hook;
    }
    return NULL;
}

/**
 * Where the actor of an offscreen effect lies in the effect's texture, as
 * bufferGeometry() in lib/corners.js: FALSE before the first paint.
 */
static gboolean
buffer_geometry (GObject *effect, double *left, double *top, double *scale,
                 double *tex_width, double *tex_height)
{
    ClutterActor *actor = clutter_actor_meta_get_actor (effect);
    CoglTexture *texture = clutter_offscreen_effect_get_texture (effect);
    const ClutterPaintVolume *volume;
    double x = 0, y = 0, box_width, box_height;
    float width, height;

    if (!actor || !texture)
        return FALSE;
    clutter_actor_get_size (actor, &width, &height);
    volume = clutter_actor_get_paint_volume (actor);
    if (volume) {
        Point3D origin;

        clutter_paint_volume_get_origin (volume, &origin);
        x = origin.x;
        y = origin.y;
        width = clutter_paint_volume_get_width (volume);
        height = clutter_paint_volume_get_height (volume);
    }
    box_width = js_round (width) + 3;
    box_height = js_round (height) + 3;
    *tex_width = cogl_texture_get_width (texture);
    *tex_height = cogl_texture_get_height (texture);
    *left = ceil ((float) (x + width + 0.75)) - box_width;
    *top = ceil ((float) (y + height + 0.75)) - box_height;
    *scale = fmax (1, js_round (*tex_width / box_width));
    return TRUE;
}

/** CornerEffect._setUniforms, and for glass GlassEffect._setUniforms. */
static void
shape_uniforms (GObject *effect, EffectState *s, const Hook *hook, CoglPipeline *pipeline)
{
    double left, top, scale, tex_width, tex_height;
    const double *f = s->frame;

    if (buffer_geometry (effect, &left, &top, &scale, &tex_width, &tex_height)) {
        float key[5] = {left, top, scale, tex_width, tex_height};

        s->has_geometry = TRUE;
        s->left = left;
        s->top = top;
        s->scale = scale;
        if (!s->geometry_set || memcmp (key, s->geometry_key, sizeof key)) {
            float bounds[4] = {(f[0] - left) * scale, (f[1] - top) * scale,
                               (f[2] - left) * scale, (f[3] - top) * scale};
            float size[2] = {tex_width, tex_height};
            float radii[2] = {limit (s->top_radius, f) * scale, limit (s->radius, f) * scale};
            float line[4] = {s->line[0], s->line[1], s->line[2], s->line[3]};
            float width = s->outline_width * scale;
            float content_top = s->has_top
                ? ((s->content_top - top) * scale + 0.5) / tex_height : 0;

            memcpy (s->geometry_key, key, sizeof key);
            s->geometry_set = TRUE;
            uniform (pipeline, locate (pipeline, "kelp_bounds"), 4, bounds);
            uniform (pipeline, locate (pipeline, "kelp_size"), 2, size);
            uniform (pipeline, locate (pipeline, "kelp_radius"), 2, radii);
            uniform (pipeline, locate (pipeline, "kelp_line"), 4, line);
            uniform (pipeline, locate (pipeline, "kelp_width"), 1, &width);
            uniform (pipeline, locate (pipeline, "kelp_top"), 1, &content_top);
            s->shade_set = FALSE;
        }
    } else if (!s->has_geometry) {
        // GlassEffect._setUniforms reads this._geometry, which is unset
        // until a geometry was found.
        return;
    }
    if (hook->kind == KIND_GLASS) {
        double from = s->has_fade ? s->fade[0] : 0, to = s->has_fade ? s->fade[1] : 0;
        float key[2] = {(from - s->left) * s->scale, (to - s->left) * s->scale};

        if (!s->fade_set || memcmp (key, s->fade_key, sizeof key) || pipeline != s->fade_pipeline) {
            memcpy (s->fade_key, key, sizeof key);
            s->fade_set = TRUE;
            s->fade_pipeline = pipeline;
            uniform (pipeline, locate (pipeline, "kelp_fade"), 2, key);
        }
    }
}

/** CornerEffect._setShade. */
static void
shade_uniforms (GObject *effect, EffectState *s, CoglPipeline *pipeline)
{
    ClutterActor *actor = clutter_actor_meta_get_actor (effect);
    float range[4] = {0, 1, 0, 0};
    float ramp = 0;
    float color[4] = {0, 0, 0, 0};

    if (shade.on && s->has_geometry && alone_paints == 0 && actor) {
        float ax, ay, aw, ah;
        double kx, ky, none;

        clutter_actor_get_transformed_position (actor, &ax, &ay);
        clutter_actor_get_transformed_size (actor, &aw, &ah);
        kx = aw > 0 ? clutter_actor_get_width (actor) / aw : 1;
        ky = ah > 0 ? clutter_actor_get_height (actor) / ah : 1;
#define TX(v) ((((v) - ax) * kx - s->left) * s->scale)
#define TY(v) ((((v) - ay) * ky - s->top) * s->scale)
        none = TX (shade.x1);
        if (none > 0 && isfinite (none)) {
            range[0] = TX (shade.x0);
            range[1] = none;
            range[2] = TY (shade.y0);
            range[3] = TY (shade.y1);
            ramp = TX (shade.ramp);
            color[0] = shade.color[0];
            color[1] = shade.color[1];
            color[2] = shade.color[2];
            color[3] = shade.strength;
        }
#undef TX
#undef TY
    }
    {
        float key[9] = {range[0], range[1], range[2], range[3], ramp,
                        color[0], color[1], color[2], color[3]};

        if (s->shade_set && !memcmp (key, s->shade_key, sizeof key))
            return;
        memcpy (s->shade_key, key, sizeof key);
        s->shade_set = TRUE;
    }
    uniform (pipeline, locate (pipeline, "kelp_shade"), 4, range);
    uniform (pipeline, locate (pipeline, "kelp_shade_ramp"), 1, &ramp);
    uniform (pipeline, locate (pipeline, "kelp_shade_color"), 4, color);
}

/** CornerEffect.vfunc_paint_target, with GlassEffect's. */
static void
shape_paint_target (GObject *effect, EffectState *s, const Hook *hook)
{
    CoglPipeline *pipeline = clutter_offscreen_effect_get_pipeline (effect);
    ClutterActor *actor, *parent;
    int filters = NEAREST;

    // Glass: Cogl finds a uniform by its name, so the look can be set
    // before the shader is added.
    if (hook->kind == KIND_GLASS && pipeline && s->has_look && pipeline != s->look_pipeline) {
        s->look_pipeline = pipeline;
        uniform (pipeline, locate (pipeline, "kelp_tint"), 3, s->tint);
        uniform (pipeline, locate (pipeline, "kelp_look"), 3, s->look);
    }
    if (pipeline && pipeline != s->pipeline) {
        g_set_object (&s->pipeline, pipeline);
        s->geometry_set = FALSE;
        s->filters = NEAREST;
        cogl_pipeline_add_snippet (pipeline, hook->snippet);
        if (hook->lookup)
            cogl_pipeline_add_layer_snippet (pipeline, 0, hook->lookup);
    }
    // Nearest at full size; a clone gets mipmaps, a scaled window linear
    // filtering (see lib/corners.js).
    actor = clutter_actor_meta_get_actor (effect);
    parent = actor ? clutter_actor_get_parent (actor) : NULL;
    if (actor && clutter_actor_is_in_clone_paint (actor)) {
        filters = LINEAR_MIPMAP_LINEAR;
    } else if (parent) {
        double sx, sy;

        clutter_actor_get_scale (parent, &sx, &sy);
        if (sx != 1 || sy != 1)
            filters = LINEAR;
    }
    if (pipeline && filters != s->filters) {
        s->filters = filters;
        cogl_pipeline_set_layer_filters (pipeline, 0, filters, filters == NEAREST ? NEAREST : LINEAR);
    }
    if (pipeline && s->has_frame) {
        shape_uniforms (effect, s, hook, pipeline);
        if (hook->kind == KIND_WINDOW)
            shade_uniforms (effect, s, pipeline);
    }
}

/** BlurPass.vfunc_paint_target in lib/glass.js. */
static void
blur_paint_target (GObject *effect, EffectState *s, const Hook *hook)
{
    CoglPipeline *pipeline = clutter_offscreen_effect_get_pipeline (effect);
    double left, top, scale, tex_width, tex_height;
    ClutterActor *actor;
    float width, height;

    if (!pipeline || !buffer_geometry (effect, &left, &top, &scale, &tex_width, &tex_height))
        return;
    if (pipeline != s->pipeline) {
        g_set_object (&s->pipeline, pipeline);
        s->blur_set = FALSE;
        cogl_pipeline_add_snippet (pipeline, hook->snippet);
    }
    // The cards draw the picture many times its size. Clutter sets the
    // filter back to the nearest texel between paints.
    cogl_pipeline_set_layer_filters (pipeline, 0, LINEAR, LINEAR);
    actor = clutter_actor_meta_get_actor (effect);
    clutter_actor_get_size (actor, &width, &height);
    {
        float key[7] = {left, top, scale, tex_width, tex_height, width, height};
        // In pixels of the buffer, the same in both directions.
        double step = s->step * scale;
        // The middles of the first and the last pixel of the monitor; the
        // picture has a margin of one pixel (PAD in lib/glass.js).
        float within[2], steps[2];

        if (s->blur_set && !memcmp (key, s->blur_key, sizeof key))
            return;
        memcpy (s->blur_key, key, sizeof key);
        s->blur_set = TRUE;
        if (s->vertical) {
            within[0] = ((1 - top) * scale + 0.5) / tex_height;
            within[1] = ((height - 1 - top) * scale - 0.5) / tex_height;
            steps[0] = 0;
            steps[1] = step / tex_height;
        } else {
            within[0] = ((1 - left) * scale + 0.5) / tex_width;
            within[1] = ((width - 1 - left) * scale - 0.5) / tex_width;
            steps[0] = step / tex_width;
            steps[1] = 0;
        }
        uniform (pipeline, locate (pipeline, "kelp_step"), 2, steps);
        uniform (pipeline, locate (pipeline, "kelp_within"), 2, within);
    }
}

static void
hooked_paint_target (ClutterOffscreenEffect *effect, ClutterPaintNode *node,
                     ClutterPaintContext *paint_context)
{
    const Hook *hook = hook_of (effect);

    if (hook) {
        EffectState *s = state_of (effect);

        if (hook->kind == KIND_BLUR)
            blur_paint_target (effect, s, hook);
        else
            shape_paint_target (effect, s, hook);
    }
    offscreen_paint_target (effect, node, paint_context);
}

// -------------------------------------------------------------- buffer steps

#define BUFFER_STEP 64

static GQuark floor_quark;

// The floor of an effect, in steps: the width in the low 16 bits, the
// height in the high ones.
static gboolean
buffer_steps_modify_paint_volume (ClutterEffect *effect, ClutterPaintVolume *volume)
{
    guint floor = GPOINTER_TO_UINT (g_object_get_qdata (G_OBJECT (effect), floor_quark));

    clutter_paint_volume_set_width (volume,
        MAX ((floor & 0xffff) * BUFFER_STEP,
             ceil (clutter_paint_volume_get_width (volume) / BUFFER_STEP) * BUFFER_STEP));
    clutter_paint_volume_set_height (volume,
        MAX ((floor >> 16) * BUFFER_STEP,
             ceil (clutter_paint_volume_get_height (volume) / BUFFER_STEP) * BUFFER_STEP));
    return TRUE;
}

static void
buffer_steps_class_init (gpointer klass, gpointer data)
{
    ((ClutterEffectClass *) klass)->modify_paint_volume = buffer_steps_modify_paint_volume;
}

// ---------------------------------------------------------------- KelpShapes

static void
kelp_shapes_shade (GObject *object, gboolean on, double x0, double ramp, double x1,
                   double y0, double y1, double r, double g, double b, double strength)
{
    shade.on = on;
    shade.x0 = x0;
    shade.ramp = ramp;
    shade.x1 = x1;
    shade.y0 = y0;
    shade.y1 = y1;
    shade.color[0] = r;
    shade.color[1] = g;
    shade.color[2] = b;
    shade.strength = strength;
}

static void
kelp_shapes_alone (GObject *object, int delta)
{
    alone_paints = MAX (0, alone_paints + delta);
}

static gboolean
kelp_shapes_hook (GObject *object, GType type, int kind, GObject *snippet, GObject *lookup)
{
    ClutterOffscreenEffectClass *klass;
    Hook *hook;

    if (!classes_ok || kind < 0 || kind >= N_KINDS || !snippet ||
        !g_type_is_a (type, clutter_offscreen_effect_get_type ()))
        return FALSE;
    hook = g_hash_table_lookup (hooks, GSIZE_TO_POINTER (type));
    if (!hook) {
        hook = g_new0 (Hook, 1);
        g_hash_table_insert (hooks, GSIZE_TO_POINTER (type), hook);
    }
    hook->kind = kind;
    g_set_object (&hook->snippet, (CoglSnippet *) snippet);
    g_set_object (&hook->lookup, (CoglSnippet *) lookup);
    // Kept for the life of the shell: the class is never freed.
    klass = g_type_class_ref (type);
    klass->paint_target = hooked_paint_target;
    return TRUE;
}

static void
kelp_shapes_effect_shape (GObject *object, GObject *effect,
                          double x1, double y1, double x2, double y2,
                          double radius, double top_radius,
                          double r, double g, double b, double a, double outline_width,
                          gboolean has_top, double content_top)
{
    EffectState *s;

    if (!effect)
        return;
    s = state_of (effect);
    s->frame[0] = x1;
    s->frame[1] = y1;
    s->frame[2] = x2;
    s->frame[3] = y2;
    s->radius = radius;
    s->top_radius = top_radius;
    s->line[0] = r;
    s->line[1] = g;
    s->line[2] = b;
    s->line[3] = a;
    s->outline_width = outline_width;
    s->has_top = has_top;
    s->content_top = content_top;
    s->has_frame = TRUE;
    s->geometry_set = FALSE;
}

static void
kelp_shapes_effect_look (GObject *object, GObject *effect, double r, double g, double b,
                         double strength, double saturation, double light)
{
    EffectState *s;

    if (!effect)
        return;
    s = state_of (effect);
    s->tint[0] = r;
    s->tint[1] = g;
    s->tint[2] = b;
    s->look[0] = strength;
    s->look[1] = saturation;
    s->look[2] = light;
    s->has_look = TRUE;
    s->look_pipeline = NULL;
}

static void
kelp_shapes_effect_fade (GObject *object, GObject *effect, double from, double to)
{
    EffectState *s;

    if (!effect)
        return;
    s = state_of (effect);
    s->has_fade = TRUE;
    s->fade[0] = from;
    s->fade[1] = to;
    s->fade_set = FALSE;
}

static void
kelp_shapes_effect_blur (GObject *object, GObject *effect, gboolean vertical, double step)
{
    EffectState *s;

    if (!effect)
        return;
    s = state_of (effect);
    s->vertical = vertical;
    s->step = step;
    s->blur_set = FALSE;
}

static void
kelp_shapes_steps_floor (GObject *object, GObject *effect, double width, double height)
{
    guint w, h;

    if (!effect)
        return;
    w = (guint) MIN (0xffff, ceil (MAX (0, width) / BUFFER_STEP));
    h = (guint) MIN (0xffff, ceil (MAX (0, height) / BUFFER_STEP));
    g_object_set_qdata (effect, floor_quark, GUINT_TO_POINTER (w | h << 16));
}

static void
kelp_shapes_class_init (gpointer klass, gpointer data)
{
    GType type = G_TYPE_FROM_CLASS (klass);
    const GSignalFlags flags = G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION;

    g_signal_new_class_handler ("shade", type, flags, G_CALLBACK (kelp_shapes_shade),
                                NULL, NULL, NULL, G_TYPE_NONE, 10, G_TYPE_BOOLEAN,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE);
    g_signal_new_class_handler ("alone", type, flags, G_CALLBACK (kelp_shapes_alone),
                                NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_INT);
    g_signal_new_class_handler ("hook", type, flags, G_CALLBACK (kelp_shapes_hook),
                                NULL, NULL, NULL, G_TYPE_BOOLEAN, 4,
                                G_TYPE_GTYPE, G_TYPE_INT, G_TYPE_OBJECT, G_TYPE_OBJECT);
    g_signal_new_class_handler ("effect-shape", type, flags, G_CALLBACK (kelp_shapes_effect_shape),
                                NULL, NULL, NULL, G_TYPE_NONE, 14, G_TYPE_OBJECT,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_BOOLEAN, G_TYPE_DOUBLE);
    g_signal_new_class_handler ("effect-look", type, flags, G_CALLBACK (kelp_shapes_effect_look),
                                NULL, NULL, NULL, G_TYPE_NONE, 7, G_TYPE_OBJECT,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE);
    g_signal_new_class_handler ("effect-fade", type, flags, G_CALLBACK (kelp_shapes_effect_fade),
                                NULL, NULL, NULL, G_TYPE_NONE, 3, G_TYPE_OBJECT,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE);
    g_signal_new_class_handler ("effect-blur", type, flags, G_CALLBACK (kelp_shapes_effect_blur),
                                NULL, NULL, NULL, G_TYPE_NONE, 3, G_TYPE_OBJECT,
                                G_TYPE_BOOLEAN, G_TYPE_DOUBLE);
    g_signal_new_class_handler ("steps-floor", type, flags, G_CALLBACK (kelp_shapes_steps_floor),
                                NULL, NULL, NULL, G_TYPE_NONE, 3, G_TYPE_OBJECT,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE);
}

// ------------------------------------------------------------------- module

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;
    static const GInterfaceInfo content_info = {kelp_overlay_content_init, NULL, NULL};
    GType overlay;
    GTypeQuery effect, offscreen;

    if (loaded)
        return;
    loaded = TRUE;
    g_type_module_use (G_TYPE_MODULE (module));
    state_quark = g_quark_from_static_string ("kelp-shape-state");
    floor_quark = g_quark_from_static_string ("kelp-steps-floor");
    hooks = g_hash_table_new (NULL, NULL);

    overlay = g_type_register_static_simple (G_TYPE_OBJECT, "KelpOverlay",
                                             sizeof (KelpOverlayClass), kelp_overlay_class_init,
                                             sizeof (KelpOverlay), NULL, 0);
    g_type_add_interface_static (overlay, clutter_content_get_type (), &content_info);
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpShapes",
                                   sizeof (GObjectClass), kelp_shapes_class_init,
                                   sizeof (GObject), NULL, 0);

    // The effects only with the class structures declared above.
    g_type_query (clutter_effect_get_type (), &effect);
    g_type_query (clutter_offscreen_effect_get_type (), &offscreen);
    classes_ok = effect.class_size == sizeof (ClutterEffectClass) &&
        offscreen.class_size == sizeof (ClutterOffscreenEffectClass);
    if (!classes_ok) {
        g_warning ("kelpshell: ClutterEffectClass is %u bytes and ClutterOffscreenEffectClass %u, not %zu and %zu: effects are painted in JavaScript",
                   effect.class_size, offscreen.class_size,
                   sizeof (ClutterEffectClass), sizeof (ClutterOffscreenEffectClass));
        return;
    }
    offscreen_paint_target =
        ((ClutterOffscreenEffectClass *) g_type_class_ref (clutter_offscreen_effect_get_type ()))->paint_target;
    g_type_register_static_simple (clutter_effect_get_type (), "KelpBufferSteps",
                                   effect.class_size, buffer_steps_class_init,
                                   effect.instance_size, NULL, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
