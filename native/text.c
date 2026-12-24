// SPDX-License-Identifier: GPL-3.0-or-later

// Two changes to Clutter's text actors, made in C because each runs for
// every text actor of the shell, the stock ones too.
//
// The paint volume of text, one logical pixel larger on each side.
//
// Clutter redraws the part of the screen that a text actor's paint volume
// covers when the text changes or moves, and that volume is Pango's ink
// rectangle rounded out to whole logical pixels. At scale 2 the glyphs reach
// one device pixel past it at the top and at the left, so a frame that
// redraws only that volume leaves the old text's top row and left column on
// the screen (see lib/textpad.js). ClutterText's get_paint_volume() is
// replaced by one that calls it and adds the pixel. A Clutter.Effect per
// label did the same, but Clutter computes again, on every frame, the paint
// volume of an actor with such an effect (ensure_paint_volume() in
// clutter-actor.c), and each time it called into JavaScript: about 600 calls
// per frame of the sidebar. Replaced in the class, the volume stays cached
// until the text changes.
//
// The event history of pan gestures, allocated when it is first used.
//
// Every ClutterText makes a ClutterPanGesture for selecting with a drag,
// and every pan gesture allocates an array of 150 entries of 32 bytes for
// the speed of a drag at the end. The texts of labels take no events, so
// that is about 5 KB for nothing in each: 3 MB of the shell's heap with
// Kelpshell's 600 labels, 1.5 MB in the shell's own 300. The array is
// replaced by an empty one, which grows when a drag adds to it.
//
// The extension reaches the module through a GObject of the type KelpText,
// which it finds by name. Its action signals:
//
//   pad (on: boolean)            replace get_paint_volume() or put it back
//   shrink (root: ClutterActor)  shrink the pan gestures of root and of
//                                every actor under it, made before the
//                                module was loaded; returns the number
//
// Clutter is declared below and not included, as in decorations.c, and the
// module is built for one version of the shell: the struct of a pan gesture
// is Mutter 51's (clutter-pan-gesture.c), and it is checked before it is
// changed.

#include <gio/gio.h>

// ------------------------------------------------------------------- Clutter

typedef struct _ClutterActor ClutterActor;
typedef struct _ClutterPaintVolume ClutterPaintVolume;
typedef struct { float x, y, z; } Point3D;

// ClutterActorClass of Mutter 51 up to get_paint_volume (clutter-actor.h).
typedef struct {
    GInitiallyUnownedClass parent_class;
    gpointer show, hide, hide_all, realize, unrealize, map, unmap, paint;
    gpointer parent_set, destroy, pick;
    gpointer get_preferred_width, get_preferred_height, allocate, apply_transform;
    gpointer event, button_press_event, button_release_event, scroll_event;
    gpointer key_press_event, key_release_event, motion_event;
    gpointer enter_event, leave_event, captured_event;
    gpointer key_focus_in, key_focus_out, queue_relayout;
#if KELP_GNOME >= 50
    gpointer get_cursor_for_sprite;
#endif
    gpointer get_accessible;
#if KELP_GNOME >= 47
    gpointer get_accessible_type;
#endif
    gboolean (*get_paint_volume) (ClutterActor *actor, ClutterPaintVolume *volume);
} ActorClass;

extern GType clutter_text_get_type (void);
#if KELP_GNOME >= 49
extern GType clutter_gesture_get_type (void);
extern GType clutter_pan_gesture_get_type (void);
#endif
extern void clutter_paint_volume_get_origin (const ClutterPaintVolume *pv, Point3D *origin);
extern void clutter_paint_volume_set_origin (ClutterPaintVolume *pv, const Point3D *origin);
extern float clutter_paint_volume_get_width (const ClutterPaintVolume *pv);
extern float clutter_paint_volume_get_height (const ClutterPaintVolume *pv);
extern void clutter_paint_volume_set_width (ClutterPaintVolume *pv, float width);
extern void clutter_paint_volume_set_height (ClutterPaintVolume *pv, float height);
extern ClutterActor *clutter_actor_get_first_child (ClutterActor *self);
extern ClutterActor *clutter_actor_get_next_sibling (ClutterActor *self);
extern GList *clutter_actor_get_actions (ClutterActor *self);

// Logical px added on each side of the paint volume.
#define PAD 1.0f

#if KELP_GNOME >= 49
// The pan gesture's begin threshold at its creation (clutter-pan-gesture.c),
// and the number of entries of its event history.
#define BEGIN_THRESHOLD 16
#define HISTORY_LENGTH 150
// Bytes of one entry: a graphene_vec2_t (16, aligned to 16) and a time.
#define HISTORY_ENTRY 32
#endif

// ---------------------------------------------------------------- the volume

static gboolean (*text_volume) (ClutterActor *actor, ClutterPaintVolume *volume);

static gboolean
padded_volume (ClutterActor *actor, ClutterPaintVolume *volume)
{
    Point3D origin;

    if (!text_volume (actor, volume))
        return FALSE;
    clutter_paint_volume_get_origin (volume, &origin);
    origin.x -= PAD;
    origin.y -= PAD;
    clutter_paint_volume_set_origin (volume, &origin);
    clutter_paint_volume_set_width (volume, clutter_paint_volume_get_width (volume) + 2 * PAD);
    clutter_paint_volume_set_height (volume, clutter_paint_volume_get_height (volume) + 2 * PAD);
    return TRUE;
}

static gboolean
kelp_text_pad (GObject *object, gboolean on)
{
    ActorClass *klass = g_type_class_peek (clutter_text_get_type ());

    if (!klass)
        return FALSE;
    if (on && klass->get_paint_volume != padded_volume) {
        text_volume = klass->get_paint_volume;
        klass->get_paint_volume = padded_volume;
    } else if (!on && klass->get_paint_volume == padded_volume) {
        klass->get_paint_volume = text_volume;
    }
    return TRUE;
}

// ------------------------------------------------------------ the pan history

#if KELP_GNOME >= 49

// Offset of the pan gesture's fields after its parent, a ClutterGesture:
// begin_threshold (int), threshold_reached (gboolean), event_history.
static gsize gesture_size;

static gboolean
shrink_history (GObject *gesture)
{
    guint8 *base = (guint8 *) gesture + gesture_size;
    GArray **history = (GArray **) (base + 2 * sizeof (int));

    // Only an array of the size the gesture made, still empty, of a gesture
    // that has not been changed: anything else is not the struct above.
    if (*(int *) base != BEGIN_THRESHOLD || !*history || (*history)->len != 0 ||
        g_array_get_element_size (*history) != HISTORY_ENTRY)
        return FALSE;
    g_array_unref (*history);
    *history = g_array_sized_new (FALSE, TRUE, HISTORY_ENTRY, 0);
    return TRUE;
}

static void (*pan_constructed) (GObject *object);

static void
shrunk_constructed (GObject *object)
{
    if (pan_constructed)
        pan_constructed (object);
    shrink_history (object);
}

static int
shrink_tree (ClutterActor *actor)
{
    int n = 0;
    GList *actions = clutter_actor_get_actions (actor);

    for (GList *l = actions; l; l = l->next) {
        if (G_TYPE_CHECK_INSTANCE_TYPE (l->data, clutter_pan_gesture_get_type ()) &&
            shrink_history (l->data))
            n++;
    }
    g_list_free (actions);
    for (ClutterActor *child = clutter_actor_get_first_child (actor); child;
         child = clutter_actor_get_next_sibling (child))
        n += shrink_tree (child);
    return n;
}

#endif

static int
kelp_text_shrink (GObject *object, GObject *root)
{
#if KELP_GNOME >= 49
    if (gesture_size && root)
        return shrink_tree ((ClutterActor *) root);
#endif
    // Before Clutter 17 there is no gesture with a history.
    return 0;
}

// ------------------------------------------------------------------- module

typedef GObject KelpText;
typedef GObjectClass KelpTextClass;

static void
kelp_text_class_init (gpointer klass, gpointer data)
{
    g_signal_new_class_handler ("pad", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_text_pad),
                                NULL, NULL, NULL, G_TYPE_BOOLEAN, 1, G_TYPE_BOOLEAN);
    g_signal_new_class_handler ("shrink", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_text_shrink),
                                NULL, NULL, NULL, G_TYPE_INT, 1, G_TYPE_OBJECT);
}

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;
#if KELP_GNOME >= 49
    GTypeQuery query;
    GObjectClass *pan;
#endif

    if (loaded)
        return;
    loaded = TRUE;
    g_type_module_use (G_TYPE_MODULE (module));
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpText",
                                   sizeof (KelpTextClass), kelp_text_class_init,
                                   sizeof (KelpText), NULL, 0);

#if KELP_GNOME >= 49
    // The class stays: pan gestures made from now on are shrunk as they
    // are made.
    g_type_query (clutter_gesture_get_type (), &query);
    gesture_size = query.instance_size;
    pan = g_type_class_ref (clutter_pan_gesture_get_type ());
    pan_constructed = pan->constructed;
    pan->constructed = shrunk_constructed;
#endif
}

void
g_io_module_unload (GIOModule *module)
{
}
