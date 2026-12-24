// SPDX-License-Identifier: GPL-3.0-or-later

// Touchpad scroll events, handed to the extension before any window gets
// them.
//
// Every toolkit turns the same scroll event into a distance of its own, and
// goes on scrolling in its own way once the fingers are off the touchpad.
// Measured with one event stream sent to three windows: GTK 4 moves 2.5 px
// for each unit, Firefox 4 px and Chromium 12 px, and after the end of the
// stream they go on for 870, 2460 and 2990 px. lib/scroll.js
// makes them equal: it changes the size of the events by the toolkit of the
// window under the pointer, and sends the events of the time after the
// fingers have left itself.
//
// For that the extension has to see a scroll event first and send others in
// its place. The shell's JavaScript never sees an event that goes to a
// window: Mutter gives each event to the Wayland client of that window in an
// event filter of its own, which runs before every other filter and before
// the stage's signals. GNOME's own setting for this, "scroll-speed" of
// org.gnome.desktop.peripherals.touchpad, is in the settings schema, and
// Mutter 51.1 does not read it.
//
// Mutter takes each event from Clutter's queue and passes it to
// clutter_stage_handle_event(), in one place (dispatch_clutter_event() in
// src/backends/meta-backend.c). That is a call from libmutter into
// libmutter-clutter, so it goes through an entry of libmutter's table of
// imported functions. This module puts the address of handle_event() below
// into that entry. Every event then comes here first:
//
//   - a touchpad scroll event is offered to the extension, the "scroll"
//     signal. When a handler returns true the event goes no further. The
//     handler has sent what it wants in its place with "send".
//   - while "watch" is on, a key press, a button press and the start of a
//     touch on the touchpad are announced with "interrupt", and go on as
//     they are.
//   - everything else goes on to Clutter untouched, and so does every event
//     while no handler is connected.
//
// The extension reaches the module through a GObject of the type
// KelpScroll, which it finds by name:
//
//   scroll     (actor: ClutterActor or null, time: int64, dx, dy: double,
//               finish: uint, source: uint, x, y: double, modifiers: uint)
//              -> boolean
//              A scroll event of a touchpad (source 2, fingers) or of a
//              pointing stick (source 3). actor is under the pointer. time
//              is in microseconds, dx and dy are in Clutter's unit, a tenth
//              of what a Wayland client is told. finish has bit 0 or 1 set
//              when the horizontal or vertical scroll has ended.
//   send       (dx, dy: double, finish: uint, x, y: double, modifiers: uint,
//               time: int64)
//              Pass a scroll event to Clutter, as from the device of the
//              last event offered. Called from a "scroll" handler it takes
//              the place and the modifiers of that event, and x, y and
//              modifiers are not read. At any other time it takes the
//              three as they are given. time is in microseconds; 0 is the
//              time of the event the handler runs for, or of the call.
//   watch      (on: boolean)
//   interrupt  (type: uint)   The Clutter type of the event.
//   hooked     () -> boolean  False when the entry was not found in
//              libmutter: nothing is offered then.
//
// Clutter and Mutter are declared below and not included, as in
// decorations.c, and the module is built for one version of the shell.

#include "imports.h"

// ------------------------------------------------------------------- clutter

// graphene_point_t.
typedef struct {
    float x;
    float y;
} Point;

enum {
    EVENT_KEY_PRESS = 1,
    EVENT_BUTTON_PRESS = 6,
    EVENT_SCROLL = 8,
    EVENT_TOUCH_BEGIN = 9,
    EVENT_TOUCHPAD_HOLD = 15,
};
enum { SCROLL_SMOOTH = 4 };
enum { SOURCE_FINGER = 2, SOURCE_CONTINUOUS = 3 };
enum { GESTURE_BEGIN = 0 };

extern void clutter_stage_handle_event (gpointer stage, gpointer event);
extern gpointer clutter_stage_get_event_actor (gpointer stage, gconstpointer event);
extern int clutter_event_type (gconstpointer event);
extern int clutter_event_get_flags (gconstpointer event);
extern int64_t clutter_event_get_time_us (gconstpointer event);
extern int clutter_event_get_state (gconstpointer event);
extern void clutter_event_get_position (gconstpointer event, Point *position);
extern gpointer clutter_event_get_source_device (gconstpointer event);
extern gpointer clutter_event_get_device_tool (gconstpointer event);
extern int clutter_event_get_scroll_direction (gconstpointer event);
extern int clutter_event_get_scroll_source (gconstpointer event);
extern int clutter_event_get_scroll_finish_flags (gconstpointer event);
extern void clutter_event_get_scroll_delta (gconstpointer event, double *dx, double *dy);
extern int clutter_event_get_gesture_phase (gconstpointer event);
extern gpointer clutter_event_copy (gconstpointer event);
extern void clutter_event_free (gpointer event);
extern gpointer clutter_event_scroll_smooth_new (int flags, int64_t time_us,
                                                 gpointer source_device, gpointer tool,
                                                 int modifiers, Point coords, Point delta,
#if KELP_GNOME >= 49
                                                 int scroll_flags,
#endif
                                                 int scroll_source, int finish_flags);
#if KELP_GNOME >= 49
extern int clutter_event_get_scroll_flags (gconstpointer event);
#endif

// --------------------------------------------------------------------- state

static struct {
    GObject *object;      // the KelpScroll the extension holds, not referenced
    gboolean hooked;
    gboolean watch;
    gpointer stage;       // of the last event
    gpointer current;     // the event a "scroll" handler is running for
    gpointer last;        // a copy of the last scroll event offered
} self;

static guint signal_scroll;
static guint signal_interrupt;

// ---------------------------------------------------------------------- hook

static gboolean
has_handler (guint signal)
{
    return self.object &&
        g_signal_has_handler_pending (self.object, signal, 0, TRUE);
}

static void
handle_event (gpointer stage, gpointer event)
{
    int type = clutter_event_type (event);

    self.stage = stage;
    if (type == EVENT_SCROLL && !self.current && has_handler (signal_scroll) &&
        clutter_event_get_scroll_direction (event) == SCROLL_SMOOTH) {
        int source = clutter_event_get_scroll_source (event);

        if (source == SOURCE_FINGER || source == SOURCE_CONTINUOUS) {
            gboolean handled = FALSE;
            double dx, dy;
            Point at;

            clutter_event_get_scroll_delta (event, &dx, &dy);
            clutter_event_get_position (event, &at);
            if (self.last)
                clutter_event_free (self.last);
            self.last = clutter_event_copy (event);
            self.current = event;
            g_signal_emit (self.object, signal_scroll, 0,
                           clutter_stage_get_event_actor (stage, event),
                           clutter_event_get_time_us (event), dx, dy,
                           (guint) clutter_event_get_scroll_finish_flags (event),
                           (guint) source, (double) at.x, (double) at.y,
                           (guint) clutter_event_get_state (event), &handled);
            self.current = NULL;
            if (handled)
                return;
        }
    } else if (self.watch && has_handler (signal_interrupt) &&
               (type == EVENT_KEY_PRESS || type == EVENT_BUTTON_PRESS ||
                type == EVENT_TOUCH_BEGIN ||
                (type == EVENT_TOUCHPAD_HOLD &&
                 clutter_event_get_gesture_phase (event) == GESTURE_BEGIN))) {
        g_signal_emit (self.object, signal_interrupt, 0, (guint) type);
    }
    clutter_stage_handle_event (stage, event);
}

static void
kelp_scroll_send (GObject *object, double dx, double dy, guint finish,
                  double x, double y, guint modifiers, int64_t time)
{
    gconstpointer from = self.current ? self.current : self.last;
    Point at = {(float) x, (float) y};
    gpointer event;

    if (!from || !self.stage)
        return;
    if (time <= 0)
        time = self.current ? clutter_event_get_time_us (from) : g_get_monotonic_time ();
    if (self.current) {
        clutter_event_get_position (from, &at);
        modifiers = clutter_event_get_state (from);
    }
    event = clutter_event_scroll_smooth_new (clutter_event_get_flags (from), time,
                                             clutter_event_get_source_device (from),
                                             clutter_event_get_device_tool (from),
                                             modifiers, at,
                                             (Point) {(float) dx, (float) dy},
#if KELP_GNOME >= 49
                                             clutter_event_get_scroll_flags (from),
#endif
                                             clutter_event_get_scroll_source (from),
                                             finish);
    if (!event)
        return;
    clutter_stage_handle_event (self.stage, event);
    clutter_event_free (event);
}

static void
kelp_scroll_watch (GObject *object, gboolean on)
{
    self.watch = on;
}

static gboolean
kelp_scroll_hooked (GObject *object)
{
    return self.hooked;
}

// -------------------------------------------------------------------- object

typedef GObject KelpScroll;
typedef GObjectClass KelpScrollClass;

static void
kelp_scroll_weak (gpointer data, GObject *gone)
{
    if (self.object != gone)
        return;
    self.object = NULL;
    // The copy of the last event is of no use to the next object.
    g_clear_pointer (&self.last, clutter_event_free);
}

static void
kelp_scroll_init (GTypeInstance *instance, gpointer klass)
{
    // The extension makes one. The events go to the newest.
    self.object = G_OBJECT (instance);
    self.watch = FALSE;
    g_object_weak_ref (self.object, kelp_scroll_weak, NULL);
}

static void
kelp_scroll_class_init (gpointer klass, gpointer data)
{
    GType type = G_TYPE_FROM_CLASS (klass);
    GSignalFlags action = G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION;

    signal_scroll = g_signal_new ("scroll", type, G_SIGNAL_RUN_LAST, 0,
                                  g_signal_accumulator_true_handled, NULL, NULL,
                                  G_TYPE_BOOLEAN, 9,
                                  G_TYPE_OBJECT, G_TYPE_INT64, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                  G_TYPE_UINT, G_TYPE_UINT, G_TYPE_DOUBLE, G_TYPE_DOUBLE,
                                  G_TYPE_UINT);
    signal_interrupt = g_signal_new ("interrupt", type, G_SIGNAL_RUN_LAST, 0,
                                     NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_UINT);
    g_signal_new_class_handler ("send", type, action, G_CALLBACK (kelp_scroll_send),
                                NULL, NULL, NULL, G_TYPE_NONE, 7,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_UINT,
                                G_TYPE_DOUBLE, G_TYPE_DOUBLE, G_TYPE_UINT, G_TYPE_INT64);
    g_signal_new_class_handler ("watch", type, action, G_CALLBACK (kelp_scroll_watch),
                                NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_BOOLEAN);
    g_signal_new_class_handler ("hooked", type, action, G_CALLBACK (kelp_scroll_hooked),
                                NULL, NULL, NULL, G_TYPE_BOOLEAN, 0);
}

// -------------------------------------------------------------------- module

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;

    if (loaded)
        return;
    loaded = TRUE;
    // libmutter calls into this code for every event from now on, so it
    // stays in memory for the life of the shell.
    g_type_module_use (G_TYPE_MODULE (module));

    self.hooked = replace_import ("clutter_stage_handle_event",
                                  (void *) clutter_stage_handle_event, (void *) handle_event);
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpScroll",
                                   sizeof (KelpScrollClass), kelp_scroll_class_init,
                                   sizeof (KelpScroll), kelp_scroll_init, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
