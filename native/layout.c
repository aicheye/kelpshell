// SPDX-License-Identifier: GPL-3.0-or-later

// The layouts of the bins that hold the cards (ShadowBin in
// lib/backdrop.js) and of their soft shadows (SoftShadow), in C.
//
// Every card of the sidebar is a ShadowBin, and each has a SoftShadow of
// nine pieces. While the sidebar changes its width every card is laid out
// again in every frame. Their layouts were vfuncs in JavaScript: of the
// four collapses and expansions measured, 132 ms went to them, about 1 ms
// of each frame, most of it in the calls from C into GJS and back.
//
// KelpShadowLayout is the layout manager of a ShadowBin. St gives it the
// content box of the bin; it gives the child that box, and the other
// actors of the bin the whole box or more:
//
//   roles (child, glass, film, soft)   the actors of the bin, any of them
//                                      null; set again when one changes
//   pieces (radius, p0, ..., p6)       the pieces of the material (see
//                                      ShadowBin._syncPieces), all null for
//                                      none
//   pad (pad)                          how far the soft shadow reaches out
//   moved ()                           emitted when the bin's box changes
//                                      while it has a glass layer
//
// KelpSliceLayout is the layout manager of a SoftShadow and lays out its
// nine children, three rows of three, top to bottom:
//
//   spec (pad, texel, body)            in stage pixels, and body in texels:
//                                      the size the textures are made for
//   slices (slice_x, slice_y, end_x, end_y)
//                                      the sides of the textures, in texels
//   fit (own_w, own_h)                 emitted when the box needs textures of
//                                      another size (SoftShadow._fit): the
//                                      handler sets the slices again
//
// The arithmetic is that of the JavaScript layouts, which are still there
// for a shell without this module.

#include <gio/gio.h>
#include <math.h>

typedef struct _ClutterActor ClutterActor;
typedef GObject ClutterLayoutManager;
typedef struct { float x1, y1, x2, y2; } ClutterActorBox;

typedef struct {
    GObjectClass parent_class;     // GInitiallyUnownedClass
    void (*get_preferred_width) (ClutterLayoutManager *manager, ClutterActor *container,
                                 float for_height, float *min_width_p, float *nat_width_p);
    void (*get_preferred_height) (ClutterLayoutManager *manager, ClutterActor *container,
                                  float for_width, float *min_height_p, float *nat_height_p);
    void (*allocate) (ClutterLayoutManager *manager, ClutterActor *container,
                      const ClutterActorBox *allocation);
    void (*set_container) (ClutterLayoutManager *manager, ClutterActor *container);
    GType (*get_child_meta_type) (ClutterLayoutManager *manager);
    gpointer (*create_child_meta) (ClutterLayoutManager *manager, ClutterActor *container,
                                   ClutterActor *actor);
    void (*layout_changed) (ClutterLayoutManager *manager);
} ClutterLayoutManagerClass;

extern GType clutter_layout_manager_get_type (void);
extern void clutter_layout_manager_layout_changed (ClutterLayoutManager *manager);
extern void clutter_actor_allocate (ClutterActor *self, const ClutterActorBox *box);
extern void clutter_actor_get_allocation_box (ClutterActor *self, ClutterActorBox *box);
extern gboolean clutter_actor_is_visible (ClutterActor *self);
extern ClutterActor *clutter_actor_get_parent (ClutterActor *self);
extern ClutterActor *clutter_actor_get_first_child (ClutterActor *self);
extern ClutterActor *clutter_actor_get_next_sibling (ClutterActor *self);
extern void clutter_actor_get_preferred_width (ClutterActor *self, float for_height,
                                               float *min_width_p, float *natural_width_p);
extern void clutter_actor_get_preferred_height (ClutterActor *self, float for_width,
                                                float *min_height_p, float *natural_height_p);

/** Math.round of JavaScript: halves go up. */
static double
js_round (double v)
{
    return floor (v + 0.5);
}

static void
allocate (ClutterActor *actor, ClutterActor *container, float x1, float y1, float x2, float y2)
{
    ClutterActorBox box = {x1, y1, x2, y2};

    // An actor that was taken out of the bin is not the bin's to lay out.
    if (actor && clutter_actor_get_parent (actor) == container)
        clutter_actor_allocate (actor, &box);
}

// ------------------------------------------------------------- the bin

typedef struct {
    GObject parent;
    ClutterActor *child, *glass, *film, *soft;     // weak pointers
    ClutterActor *pieces[7];                       // weak pointers
    double radius;
    double pad;
    gboolean has_box;
    ClutterActorBox box;                           // the last, for moved
} KelpShadowLayout;

typedef ClutterLayoutManagerClass KelpShadowLayoutClass;

static GObjectClass *shadow_parent_class;
static guint shadow_moved_signal;

static void
shadow_preferred_width (ClutterLayoutManager *manager, ClutterActor *container,
                        float for_height, float *min_p, float *nat_p)
{
    KelpShadowLayout *self = (KelpShadowLayout *) manager;
    float min = 0, nat = 0;

    if (self->child && clutter_actor_is_visible (self->child))
        clutter_actor_get_preferred_width (self->child, for_height, &min, &nat);
    if (min_p)
        *min_p = min;
    if (nat_p)
        *nat_p = nat;
}

static void
shadow_preferred_height (ClutterLayoutManager *manager, ClutterActor *container,
                         float for_width, float *min_p, float *nat_p)
{
    KelpShadowLayout *self = (KelpShadowLayout *) manager;
    float min = 0, nat = 0;

    if (self->child && clutter_actor_is_visible (self->child))
        clutter_actor_get_preferred_height (self->child, for_width, &min, &nat);
    if (min_p)
        *min_p = min;
    if (nat_p)
        *nat_p = nat;
}

static void
shadow_allocate (ClutterLayoutManager *manager, ClutterActor *container,
                 const ClutterActorBox *content)
{
    KelpShadowLayout *self = (KelpShadowLayout *) manager;
    ClutterActorBox box;
    float w, h;

    // St gives the content box; the bin has its whole box already.
    clutter_actor_get_allocation_box (container, &box);
    w = box.x2 - box.x1;
    h = box.y2 - box.y1;
    allocate (self->child, container, content->x1, content->y1, content->x2, content->y2);
    if (self->pieces[0]) {
        float r = fmin (self->radius, fmin (floor (w / 2), floor (h / 2)));
        const float boxes[7][4] = {
            {0, 0, r, r}, {w - r, 0, w, r}, {w - r, h - r, w, h}, {0, h - r, r, h},
            {r, 0, w - r, r}, {0, r, w, h - r}, {r, h - r, w - r, h},
        };

        for (int i = 0; i < 7; i++)
            allocate (self->pieces[i], container, boxes[i][0], boxes[i][1], boxes[i][2], boxes[i][3]);
    }
    if (self->glass) {
        allocate (self->glass, container, 0, 0, w, h);
        allocate (self->film, container, 0, 0, w, h);
        // The bin may have moved on the stage with its size unchanged. A
        // move of an actor above it is followed by the glass itself
        // (Glass._watchAbove).
        if (!self->has_box || box.x1 != self->box.x1 || box.y1 != self->box.y1 ||
            box.x2 != self->box.x2 || box.y2 != self->box.y2) {
            self->has_box = TRUE;
            self->box = box;
            g_signal_emit (self, shadow_moved_signal, 0);
        }
    }
    if (self->soft)
        allocate (self->soft, container, -self->pad, -self->pad, w + self->pad, h + self->pad);
}

static void
set_weak (ClutterActor **slot, GObject *actor)
{
    g_set_weak_pointer (slot, (ClutterActor *) actor);
}

static void
shadow_roles (GObject *object, GObject *child, GObject *glass, GObject *film, GObject *soft)
{
    KelpShadowLayout *self = (KelpShadowLayout *) object;

    set_weak (&self->child, child);
    if ((ClutterActor *) glass != self->glass)
        self->has_box = FALSE;
    set_weak (&self->glass, glass);
    set_weak (&self->film, film);
    set_weak (&self->soft, soft);
    clutter_layout_manager_layout_changed (object);
}

static void
shadow_pieces (GObject *object, double radius, GObject *p0, GObject *p1, GObject *p2,
               GObject *p3, GObject *p4, GObject *p5, GObject *p6)
{
    KelpShadowLayout *self = (KelpShadowLayout *) object;
    GObject *pieces[7] = {p0, p1, p2, p3, p4, p5, p6};

    self->radius = radius;
    for (int i = 0; i < 7; i++)
        set_weak (&self->pieces[i], pieces[i]);
    clutter_layout_manager_layout_changed (object);
}

static void
shadow_pad (GObject *object, double pad)
{
    KelpShadowLayout *self = (KelpShadowLayout *) object;

    self->pad = pad;
    clutter_layout_manager_layout_changed (object);
}

static void
shadow_finalize (GObject *object)
{
    KelpShadowLayout *self = (KelpShadowLayout *) object;

    g_clear_weak_pointer (&self->child);
    g_clear_weak_pointer (&self->glass);
    g_clear_weak_pointer (&self->film);
    g_clear_weak_pointer (&self->soft);
    for (int i = 0; i < 7; i++)
        g_clear_weak_pointer (&self->pieces[i]);
    shadow_parent_class->finalize (object);
}

static void
shadow_class_init (gpointer klass, gpointer data)
{
    ClutterLayoutManagerClass *layout = klass;
    GType type = G_TYPE_FROM_CLASS (klass);
    const GSignalFlags flags = G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION;

    shadow_parent_class = g_type_class_peek_parent (klass);
    G_OBJECT_CLASS (klass)->finalize = shadow_finalize;
    layout->get_preferred_width = shadow_preferred_width;
    layout->get_preferred_height = shadow_preferred_height;
    layout->allocate = shadow_allocate;
    g_signal_new_class_handler ("roles", type, flags, G_CALLBACK (shadow_roles),
                                NULL, NULL, NULL, G_TYPE_NONE, 4,
                                G_TYPE_OBJECT, G_TYPE_OBJECT, G_TYPE_OBJECT, G_TYPE_OBJECT);
    g_signal_new_class_handler ("pieces", type, flags, G_CALLBACK (shadow_pieces),
                                NULL, NULL, NULL, G_TYPE_NONE, 8, G_TYPE_DOUBLE,
                                G_TYPE_OBJECT, G_TYPE_OBJECT, G_TYPE_OBJECT, G_TYPE_OBJECT,
                                G_TYPE_OBJECT, G_TYPE_OBJECT, G_TYPE_OBJECT);
    g_signal_new_class_handler ("pad", type, flags, G_CALLBACK (shadow_pad),
                                NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_DOUBLE);
    shadow_moved_signal = g_signal_new ("moved", type, G_SIGNAL_RUN_LAST, 0,
                                        NULL, NULL, NULL, G_TYPE_NONE, 0);
}

// ---------------------------------------------------------- the shadow

// ownSize() in lib/backdrop.js.
#define SHADOW_SIZE_STEP 4

static int
own_size (int b, double body)
{
    int size = MAX (1, (b + SHADOW_SIZE_STEP - 1) / SHADOW_SIZE_STEP * SHADOW_SIZE_STEP);

    return b < body && size < body ? size : 0;
}

typedef struct {
    GObject parent;
    double pad, texel, body;
    double slice_x, slice_y, end_x, end_y;
    gboolean has_spec;
    gboolean has_fit;
    int own_w, own_h;
} KelpSliceLayout;

typedef ClutterLayoutManagerClass KelpSliceLayoutClass;

static guint slice_fit_signal;

static void
slice_preferred (ClutterLayoutManager *manager, ClutterActor *container,
                 float for_size, float *min_p, float *nat_p)
{
    if (min_p)
        *min_p = 0;
    if (nat_p)
        *nat_p = 0;
}

static void
slice_allocate (ClutterLayoutManager *manager, ClutterActor *container,
                const ClutterActorBox *content)
{
    KelpSliceLayout *self = (KelpSliceLayout *) manager;
    ClutterActorBox box;
    double w, h, texel, scale_x, scale_y, lx, rx, ty, by, xs[4], ys[4];
    ClutterActor *piece;
    int i = 0;

    clutter_actor_get_allocation_box (container, &box);
    w = box.x2 - box.x1;
    h = box.y2 - box.y1;
    if (self->has_spec) {
        // The textures for a box smaller than they are made for are made
        // for its size, rounded up to a step (ownSize in lib/backdrop.js).
        int bw = js_round ((w - 2 * self->pad) / self->texel);
        int bh = js_round ((h - 2 * self->pad) / self->texel);
        int own_w = own_size (bw, self->body);
        int own_h = own_size (bh, self->body);

        if (!self->has_fit || own_w != self->own_w || own_h != self->own_h) {
            self->has_fit = TRUE;
            self->own_w = own_w;
            self->own_h = own_h;
            g_signal_emit (self, slice_fit_signal, 0, own_w, own_h);
        }
    }
    texel = self->has_spec ? self->texel : 1;
    // Rounding can leave the box a pixel smaller than the textures.
    {
        double across = (self->slice_x + 1 + self->end_x) * texel;
        double down = (self->slice_y + 1 + self->end_y) * texel;

        scale_x = fmin (1, w / (across != 0 ? across : w));
        scale_y = fmin (1, h / (down != 0 ? down : h));
    }
    lx = self->slice_x * texel * scale_x;
    rx = self->end_x * texel * scale_x;
    ty = self->slice_y * texel * scale_y;
    by = self->end_y * texel * scale_y;
    xs[0] = 0;
    xs[1] = lx;
    xs[2] = w - rx;
    xs[3] = w;
    ys[0] = 0;
    ys[1] = ty;
    ys[2] = h - by;
    ys[3] = h;
    for (piece = clutter_actor_get_first_child (container); piece && i < 9;
         piece = clutter_actor_get_next_sibling (piece), i++) {
        int col = i % 3, row = i / 3;
        ClutterActorBox b = {xs[col], ys[row], xs[col + 1], ys[row + 1]};

        clutter_actor_allocate (piece, &b);
    }
}

static void
slice_spec (GObject *object, double pad, double texel, double body)
{
    KelpSliceLayout *self = (KelpSliceLayout *) object;

    self->pad = pad;
    self->texel = texel;
    self->body = body;
    self->has_spec = TRUE;
    self->has_fit = FALSE;
    clutter_layout_manager_layout_changed (object);
}

static void
slice_slices (GObject *object, double slice_x, double slice_y, double end_x, double end_y)
{
    KelpSliceLayout *self = (KelpSliceLayout *) object;

    self->slice_x = slice_x;
    self->slice_y = slice_y;
    self->end_x = end_x;
    self->end_y = end_y;
}

static void
slice_class_init (gpointer klass, gpointer data)
{
    ClutterLayoutManagerClass *layout = klass;
    GType type = G_TYPE_FROM_CLASS (klass);
    const GSignalFlags flags = G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION;

    layout->get_preferred_width = slice_preferred;
    layout->get_preferred_height = slice_preferred;
    layout->allocate = slice_allocate;
    g_signal_new_class_handler ("spec", type, flags, G_CALLBACK (slice_spec),
                                NULL, NULL, NULL, G_TYPE_NONE, 3,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE);
    g_signal_new_class_handler ("slices", type, flags, G_CALLBACK (slice_slices),
                                NULL, NULL, NULL, G_TYPE_NONE, 4,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_DOUBLE);
    slice_fit_signal = g_signal_new ("fit", type, G_SIGNAL_RUN_LAST, 0,
                                     NULL, NULL, NULL, G_TYPE_NONE, 2, G_TYPE_INT, G_TYPE_INT);
}

// ------------------------------------------------------------------- module

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;
    GTypeQuery query;

    if (loaded)
        return;
    loaded = TRUE;
    g_type_module_use (G_TYPE_MODULE (module));
    g_type_query (clutter_layout_manager_get_type (), &query);
    if (query.class_size != sizeof (ClutterLayoutManagerClass) ||
        query.instance_size != sizeof (GObject)) {
        g_warning ("kelpshell: ClutterLayoutManager is %u bytes and its class %u, not %zu and %zu: bins are laid out in JavaScript",
                   query.instance_size, query.class_size,
                   sizeof (GObject), sizeof (ClutterLayoutManagerClass));
        return;
    }
    g_type_register_static_simple (clutter_layout_manager_get_type (), "KelpShadowLayout",
                                   query.class_size, shadow_class_init,
                                   sizeof (KelpShadowLayout), NULL, 0);
    g_type_register_static_simple (clutter_layout_manager_get_type (), "KelpSliceLayout",
                                   query.class_size, slice_class_init,
                                   sizeof (KelpSliceLayout), NULL, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
