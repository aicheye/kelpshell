// SPDX-License-Identifier: GPL-3.0-or-later

// The smallest size of a window, for Mutter 49 and before, which has it and
// no function that tells it: meta_window_get_min_size() came with Mutter 50.
//
//   KelpWindowSizes
//     min-size   (window: MetaWindow) -> int
//                width * 65536 + height, or 0 when the window named none.
//
// It is in the MetaWindow structure, and distributions change where: Ubuntu's
// Mutter has fields of its own in it. So the place is found and not written
// down. This part of the structure is the same in Mutter 46 to 49:
//
//     MtkRectangle buffer_rect;      meta_window_get_buffer_rect()
//     MtkRectangle icon_geometry;
//     MetaSizeHints size_hints;
//     MetaStackLayer layer;          meta_window_get_layer()
//
// The two functions tell what the first and the last field hold, and the one
// place where both agree is it. Nothing is told until a window had exactly
// one such place.

#include <gio/gio.h>
#include <string.h>

typedef struct {
    int x, y, width, height;
} MtkRectangle;

typedef struct {
    long flags;
    int x, y;
    int width, height;
    int min_width, min_height;
    int max_width, max_height;
    int width_inc, height_inc;
    struct { int x, y; } min_aspect, max_aspect;
    int base_width, base_height;
    int win_gravity;
} MetaSizeHints;

#define PROGRAM_MIN_SIZE (1L << 4)

extern GType meta_window_get_type (void);
extern void meta_window_get_buffer_rect (gpointer window, MtkRectangle *rect);
extern int meta_window_get_layer (gpointer window);

/** Where size_hints is for a buffer_rect at offset at. */
static gsize
hints_after (gsize at)
{
    gsize align = G_ALIGNOF (MetaSizeHints);

    return (at + 2 * sizeof (MtkRectangle) + align - 1) / align * align;
}

/** Offset of size_hints, or 0 while it is not known. */
static gsize
hints_offset (gpointer window)
{
    static gsize known;
    const char *base = window;
    MtkRectangle rect;
    int layer;
    gsize found = 0;
    GTypeQuery query;

    if (known)
        return known;
    meta_window_get_buffer_rect (window, &rect);
    layer = meta_window_get_layer (window);
    if (rect.width <= 0 || rect.height <= 0)
        return 0;
    g_type_query (meta_window_get_type (), &query);
    for (gsize at = sizeof (GObject);
         hints_after (at) + sizeof (MetaSizeHints) + sizeof (int) <= query.instance_size;
         at += sizeof (int)) {
        gsize hints = hints_after (at);

        if (memcmp (base + at, &rect, sizeof rect) ||
            *(const int *) (base + hints + sizeof (MetaSizeHints)) != layer)
            continue;
        if (found)
            return 0;
        found = hints;
    }
    known = found;
    return known;
}

static int
kelp_window_sizes_min_size (GObject *object, GObject *window)
{
    const MetaSizeHints *hints;
    gsize offset;

    if (!window || !G_TYPE_CHECK_INSTANCE_TYPE (window, meta_window_get_type ()))
        return 0;
    offset = hints_offset (window);
    if (!offset)
        return 0;
    hints = (const MetaSizeHints *) ((const char *) window + offset);
    if (!(hints->flags & PROGRAM_MIN_SIZE))
        return 0;
    return CLAMP (hints->min_width, 0, 0x7fff) << 16 | CLAMP (hints->min_height, 0, 0xffff);
}

typedef GObject KelpWindowSizes;
typedef GObjectClass KelpWindowSizesClass;

static void
kelp_window_sizes_class_init (gpointer klass, gpointer data)
{
    g_signal_new_class_handler ("min-size", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_window_sizes_min_size),
                                NULL, NULL, NULL, G_TYPE_INT, 1, G_TYPE_OBJECT);
}

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;

    if (loaded)
        return;
    loaded = TRUE;
    // The type stays registered, so the code stays in memory for the life
    // of the shell.
    g_type_module_use (G_TYPE_MODULE (module));
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpWindowSizes",
                                   sizeof (KelpWindowSizesClass), kelp_window_sizes_class_init,
                                   sizeof (KelpWindowSizes), NULL, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
