// SPDX-License-Identifier: GPL-3.0-or-later

// Memory the shell has freed, given back to the system.
//
// glibc's malloc keeps freed memory in the process for the next
// allocation, and gives back only a free end of the heap larger than its
// trim threshold, which grows with the largest block freed. Measured in a
// test shell of dev/headless.sh with six windows, after a login: the stock
// shell's heap held 10 MB of free memory, Kelpshell's 30 to 40 MB, because
// the cards and popups it builds and draws free more on the way. Nothing
// else gives that memory back; malloc_trim() does, page by page, from
// every arena.
//
// The extension reaches the module through a GObject of the type KelpHeap,
// which it finds by name. It has one action signal:
//
//   trim () -> int    give back the free memory; the kB given back

#include <gio/gio.h>
#include <malloc.h>

static long
resident_anon_kb (void)
{
    g_autofree char *status = NULL;
    const char *line;

    if (!g_file_get_contents ("/proc/self/status", &status, NULL, NULL))
        return 0;
    line = strstr (status, "RssAnon:");
    return line ? strtol (line + strlen ("RssAnon:"), NULL, 10) : 0;
}

static int
kelp_heap_trim (GObject *object)
{
    long before = resident_anon_kb ();

    malloc_trim (0);
    return (int) MAX (0, before - resident_anon_kb ());
}

typedef GObject KelpHeap;
typedef GObjectClass KelpHeapClass;

static void
kelp_heap_class_init (gpointer klass, gpointer data)
{
    g_signal_new_class_handler ("trim", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_heap_trim),
                                NULL, NULL, NULL, G_TYPE_INT, 0);
}

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;

    if (loaded)
        return;
    loaded = TRUE;
    g_type_module_use (G_TYPE_MODULE (module));
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpHeap",
                                   sizeof (KelpHeapClass), kelp_heap_class_init,
                                   sizeof (KelpHeap), NULL, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
