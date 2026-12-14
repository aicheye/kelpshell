// SPDX-License-Identifier: GPL-3.0-or-later

// The outline and the shade of a masked window, painted in C.
//
// lib/corners.js cuts a Wayland window to its rounded shape with a mask on
// its texture and draws the outline and the shade over it from an actor in
// the window actor. That actor's paint was a vfunc in JavaScript: on a
// monitor of 2560 x 1440 at 144 Hz with seven windows and one of them
// drawing each frame, the shell spent about 200 us of CPU time per frame in
// it (perf, 1286 of 6279 samples), a third of the CPU time Kelpshell added
// to a frame. Clutter calls the paint of every actor in the redraw clip on
// every frame, and each call from C into GJS builds argument wrappers, a
// realm and the strings of the uniform keys.
//
// Here the actor stays a plain Clutter.Actor of the extension, and its
// content is a KelpOverlay, a ClutterContent made here. Clutter paints the
// content in the actor's paint, and the content adds the pipeline node with
// the rectangles to draw. The arithmetic is that of the JavaScript it
// replaces (git history of lib/corners.js, CornerOverlay).
//
// The extension reaches the module through GObjects of the types
// KelpOverlay, which it finds by name, and their action signals:
//
//   setup (pipeline, alone)            the pipeline with the shader, made by
//                                      the extension; alone: the overlay of
//                                      a thumbnail, which draws no shade
//   shape (x1, y1, x2, y2, radius, top_radius, r, g, b, a, outline_width)
//                                      the frame in the actor's units, the
//                                      radii, the outline's premultiplied
//                                      colour and its width
//   shade (on, x0, ramp, x1, y0, y1, r, g, b, strength)
//                                      where windows are darkened, in stage
//                                      pixels: for every overlay
//   alone (delta)                      1 when a paint that shows a window by
//                                      itself starts, -1 when it ends
//
// Its Clutter and Cogl functions are declared here, as Mutter 51 has them:
// the system has no headers of Mutter.

#include <gio/gio.h>
#include <math.h>
#include <string.h>

// ---------------------------------------------------------- Clutter, Cogl

typedef struct _ClutterActor ClutterActor;
typedef struct _ClutterPaintNode ClutterPaintNode;
typedef struct _ClutterPaintContext ClutterPaintContext;
typedef struct _CoglPipeline CoglPipeline;
typedef GObject ClutterContent;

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

extern GType clutter_content_get_type (void);
extern float clutter_actor_get_resource_scale (ClutterActor *self);
extern float clutter_actor_get_width (ClutterActor *self);
extern float clutter_actor_get_height (ClutterActor *self);
extern void clutter_actor_get_transformed_position (ClutterActor *self, float *x, float *y);
extern void clutter_actor_get_transformed_size (ClutterActor *self, float *width, float *height);
extern ClutterPaintNode *clutter_pipeline_node_new (CoglPipeline *pipeline);
extern void clutter_paint_node_add_child (ClutterPaintNode *node, ClutterPaintNode *child);
extern void clutter_paint_node_add_texture_rectangles (ClutterPaintNode *node, const float *coords,
                                                       unsigned int n_rects);
extern void clutter_paint_node_unref (ClutterPaintNode *node);
extern int cogl_pipeline_get_uniform_location (CoglPipeline *pipeline, const char *uniform_name);
extern void cogl_pipeline_set_uniform_float (CoglPipeline *pipeline, int uniform_location,
                                             int n_components, int count, const float *value);

// ------------------------------------------------------------ the overlay

// Where windows are darkened, for every overlay: see setShade() in
// lib/corners.js.
static struct {
    gboolean on;
    double x0, ramp, x1, y0, y1;
    double color[3];
    double strength;
} shade;

// More than 0 while a window is painted by itself (paintAlone() in
// lib/corners.js).
static int alone_paints;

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
    int loc_bounds, loc_radius, loc_line, loc_width;
    int loc_shade, loc_shade_ramp, loc_shade_color;
    float set_shape[11];
    gboolean shape_set;
    float set_shade[9];
    gboolean shade_set;
} KelpOverlay;

typedef GObjectClass KelpOverlayClass;

static GType kelp_overlay_type;
static GObjectClass *parent_class;

static void
uniform (CoglPipeline *pipeline, int location, int n, const float *value)
{
    if (location >= 0)
        cogl_pipeline_set_uniform_float (pipeline, location, n, 1, value);
}

static double
limit (double r, const double *f)
{
    return fmax (0, fmin (r, fmin ((f[2] - f[0]) / 2, (f[3] - f[1]) / 2)));
}

/**
 * The shade for this paint. Returns whether it covers a part of the
 * actor, and that part, [x1, x2], in covered.
 */
static gboolean
set_shade (KelpOverlay *self, ClutterActor *actor, double scale, double covered[2])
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
    scale = fmax (1, round (clutter_actor_get_resource_scale (actor)));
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
    shaded = set_shade (self, actor, unit, covered);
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
    self->loc_bounds = cogl_pipeline_get_uniform_location (p, "kelp_bounds");
    self->loc_radius = cogl_pipeline_get_uniform_location (p, "kelp_radius");
    self->loc_line = cogl_pipeline_get_uniform_location (p, "kelp_line");
    self->loc_width = cogl_pipeline_get_uniform_location (p, "kelp_width");
    self->loc_shade = cogl_pipeline_get_uniform_location (p, "kelp_shade");
    self->loc_shade_ramp = cogl_pipeline_get_uniform_location (p, "kelp_shade_ramp");
    self->loc_shade_color = cogl_pipeline_get_uniform_location (p, "kelp_shade_color");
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
kelp_overlay_set_shade (GObject *object, gboolean on, double x0, double ramp, double x1,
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
kelp_overlay_alone (GObject *object, int delta)
{
    alone_paints = MAX (0, alone_paints + delta);
}

static void
kelp_overlay_finalize (GObject *object)
{
    KelpOverlay *self = (KelpOverlay *) object;

    g_clear_object (&self->pipeline);
    parent_class->finalize (object);
}

static void
kelp_overlay_class_init (gpointer klass, gpointer data)
{
    GType type = G_TYPE_FROM_CLASS (klass);

    parent_class = g_type_class_peek_parent (klass);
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
    g_signal_new_class_handler ("shade", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_overlay_set_shade),
                                NULL, NULL, NULL, G_TYPE_NONE, 10, G_TYPE_BOOLEAN,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                G_TYPE_DOUBLE);
    g_signal_new_class_handler ("alone", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_overlay_alone),
                                NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_INT);
}

static void
kelp_overlay_content_init (gpointer g_iface, gpointer data)
{
    ClutterContentInterface *iface = g_iface;

    iface->get_preferred_size = kelp_overlay_get_preferred_size;
    iface->paint_content = kelp_overlay_paint_content;
}

// ------------------------------------------------------------------- module

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;
    static const GInterfaceInfo content_info = {kelp_overlay_content_init, NULL, NULL};

    if (loaded)
        return;
    loaded = TRUE;
    g_type_module_use (G_TYPE_MODULE (module));
    kelp_overlay_type = g_type_register_static_simple (G_TYPE_OBJECT, "KelpOverlay",
                                                       sizeof (KelpOverlayClass), kelp_overlay_class_init,
                                                       sizeof (KelpOverlay), NULL, 0);
    g_type_add_interface_static (kelp_overlay_type, clutter_content_get_type (), &content_info);
}

void
g_io_module_unload (GIOModule *module)
{
}
