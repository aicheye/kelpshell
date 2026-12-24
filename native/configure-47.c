// SPDX-License-Identifier: GPL-3.0-or-later

// The first size a Wayland window is told, for Mutter 47 and before.
//
// Mutter 48 has a signal of MetaWindow, "configure", in which the extension
// gives a new window its size before the window draws anything. Before that
// Mutter tells each new window "0 x 0", its own choice, and the window is
// drawn once at that size and a second time at the size of its tile.
//
// The message is xdg_toplevel.configure, and libmutter sends it like every
// other with wl_resource_post_event(). This module puts post_event() below in
// the place of that function in libmutter's table of imported functions
// (imports.h). A configure of 0 x 0 is offered to the extension and sent with
// the size it answers. Everything else is sent on as it came.
//
//   KelpConfigure
//     configure  (window: MetaWindow, fullscreen: boolean) -> int
//                width * 65536 + height, or 0 to leave the choice to the
//                window.
//     hooked     () -> boolean

#include "imports.h"
#include <stdarg.h>

// ------------------------------------------------------------------- wayland

struct wl_resource;
struct wl_array;
struct wl_message {
    const char *name;
    const char *signature;
    const void **types;
};
struct wl_interface {
    const char *name;
    int version;
    int method_count;
    const struct wl_message *methods;
    int event_count;
    const struct wl_message *events;
};
union wl_argument {
    int32_t i;
    uint32_t u;
    int32_t f;
    const char *s;
    void *o;
    uint32_t n;
    struct wl_array *a;
    int32_t h;
};

#define MOST_ARGUMENTS 20      // WL_CLOSURE_MAX_ARGS
#define TOPLEVEL_CONFIGURE 0   // width, height, states

extern void wl_resource_post_event (struct wl_resource *resource, uint32_t opcode, ...);
extern void wl_resource_post_event_array (struct wl_resource *resource, uint32_t opcode,
                                          union wl_argument *args);
extern void *wl_resource_get_user_data (struct wl_resource *resource);

// -------------------------------------------------------------------- mutter

extern gpointer meta_wayland_surface_get_window (gpointer surface);
extern gboolean meta_window_is_fullscreen (gpointer window);

// --------------------------------------------------------------------- state

static GObject *offered_to;    // the KelpConfigure the extension holds, not referenced
static guint signal_configure;
static gboolean hooked;

/** The size for the window of a toplevel, or 0. */
static int
offer (struct wl_resource *resource)
{
    // The role of the surface, a MetaWaylandXdgToplevel.
    gpointer role = wl_resource_get_user_data (resource);
    GObject *surface = NULL;
    gpointer window;
    int size = 0;

    if (!offered_to || !G_IS_OBJECT (role) ||
        !g_object_class_find_property (G_OBJECT_GET_CLASS (role), "surface"))
        return 0;
    g_object_get (role, "surface", &surface, NULL);
    window = surface ? meta_wayland_surface_get_window (surface) : NULL;
    if (window)
        g_signal_emit (offered_to, signal_configure, 0, window,
                       meta_window_is_fullscreen (window), &size);
    g_clear_object (&surface);
    return size;
}

static void
post_event (struct wl_resource *resource, uint32_t opcode, ...)
{
    // A wl_resource starts with its wl_object, and that with its interface.
    const struct wl_interface *interface = *(const struct wl_interface **) resource;
    union wl_argument args[MOST_ARGUMENTS] = {0};
    int n = 0;
    va_list list;

    va_start (list, opcode);
    for (const char *type = interface->events[opcode].signature; *type; type++) {
        switch (*type) {
        case 'i': case 'f': case 'h':
            args[n++].i = va_arg (list, int32_t);
            break;
        case 'u':
            args[n++].u = va_arg (list, uint32_t);
            break;
        case 's':
            args[n++].s = va_arg (list, const char *);
            break;
        case 'a':
            args[n++].a = va_arg (list, struct wl_array *);
            break;
        case 'o': case 'n':
            // libwayland reads the id of a new object from the object.
            args[n++].o = va_arg (list, void *);
            break;
        }
    }
    va_end (list);

    if (opcode == TOPLEVEL_CONFIGURE && args[0].i == 0 && args[1].i == 0 &&
        !strcmp (interface->name, "xdg_toplevel")) {
        int size = offer (resource);

        if (size > 0) {
            args[0].i = size >> 16;
            args[1].i = size & 0xffff;
        }
    }
    wl_resource_post_event_array (resource, opcode, args);
}

// ------------------------------------------------------------- KelpConfigure

typedef GObject KelpConfigure;
typedef GObjectClass KelpConfigureClass;

static gboolean
kelp_configure_hooked (GObject *object)
{
    return hooked;
}

static void
kelp_configure_init (GTypeInstance *instance, gpointer klass)
{
    offered_to = (GObject *) instance;
}

static void
kelp_configure_dispose (GObject *object)
{
    if (offered_to == object)
        offered_to = NULL;
    ((GObjectClass *) g_type_class_peek (G_TYPE_OBJECT))->dispose (object);
}

static void
kelp_configure_class_init (gpointer klass, gpointer data)
{
    GType type = G_TYPE_FROM_CLASS (klass);

    ((GObjectClass *) klass)->dispose = kelp_configure_dispose;
    signal_configure = g_signal_new ("configure", type, G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL,
                                     G_TYPE_INT, 2, G_TYPE_OBJECT, G_TYPE_BOOLEAN);
    g_signal_new_class_handler ("hooked", type, G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_configure_hooked),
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
    // libmutter calls into this code from now on, so it stays in memory for
    // the life of the shell.
    g_type_module_use (G_TYPE_MODULE (module));
    hooked = replace_import ("wl_resource_post_event",
                             (void *) wl_resource_post_event, (void *) post_event);
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpConfigure",
                                   sizeof (KelpConfigureClass), kelp_configure_class_init,
                                   sizeof (KelpConfigure), kelp_configure_init, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
