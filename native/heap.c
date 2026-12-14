// SPDX-License-Identifier: GPL-3.0-or-later

// Memory the shell has freed, given back to the system, and the full
// garbage collections of GJS moved to where no frame waits for them.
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
// GJS collects all of its heap at once, without slices, 10 s after the
// first JS wrapper of a GObject that has no other owner left
// (ObjectInstance::toggle_down() in gi/object.cpp schedules it, with a
// timeout of its own). Almost every popup or animation lets go of one, so
// that timeout runs some seconds after it, wherever the shell is then: in
// the middle of the next animation as well. Measured in the test shell:
// 18 to 79 ms each (the stock shell, with a smaller heap: 8 to 11 ms). The
// module changes only when that timeout is ready, and GJS's own callback
// still runs it:
//   - once no frame has been drawn for QUIET_MS and the collection was
//     scheduled EARLY_MS ago or more, it runs at once;
//   - when it is due while frames are drawn, it waits DEFER_MS more, at
//     most MAX_DEFER_MS in all.
// It looks for the timeout only while frames are drawn, so a shell at rest
// does not wake up for it.
//
// The extension reaches the module through a GObject of the type KelpHeap,
// which it finds by name. Its action signals:
//
//   trim () -> int        give back the free memory; the kB given back
//   watch (stage)         move GJS's collections around the frames of stage
//   unwatch ()            leave them where GJS puts them
//   gc-due () -> double   ms until GJS's next collection, -1 for none

#include <gio/gio.h>
#include <malloc.h>
#include <string.h>

// From GJS (gjs/context.h), which the module does not build against.
typedef struct _GjsContext GjsContext;
extern GjsContext *gjs_context_get_current (void);

// What GJS gives its collection: g_timeout_add_seconds_full (10, ...).
#define GJS_GC_DELAY_MS 10000
#define QUIET_MS 400
#define EARLY_MS 3000
#define DEFER_MS 100
#define MAX_DEFER_MS 5000
// The check while frames are drawn runs this often.
#define CHECK_MS 100

static GObject *stage;
static gulong paint_id;
static guint check_id;
static gint64 last_paint, deferred_us;
static gpointer gjs_private;
// The timeout deferred_us belongs to.
static GSource *deferred_source;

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

/** GJS's timeout for its next collection, or NULL. */
static GSource *
gc_source (void)
{
    GSource *source;
    const char *name;

    if (!gjs_private)
        return NULL;
    source = g_main_context_find_source_by_funcs_user_data (NULL, &g_timeout_funcs,
                                                            gjs_private);
    if (!source || g_source_is_destroyed (source))
        return NULL;
    name = g_source_get_name (source);
    return name && g_str_has_prefix (name, "[gjs] Garbage Collection") ? source : NULL;
}

static gboolean check (gpointer data);

static void
arm (gint64 in_us)
{
    if (check_id)
        g_source_remove (check_id);
    check_id = g_timeout_add (MAX (10, (guint) (in_us / 1000)), check, NULL);
}

static gboolean
check (gpointer data)
{
    GSource *source = gc_source ();
    gint64 now = g_get_monotonic_time ();
    gint64 due, scheduled, quiet_at;

    check_id = 0;
    if (!source) {
        deferred_us = 0;
        return G_SOURCE_REMOVE;
    }
    if (source != deferred_source) {
        deferred_source = source;
        deferred_us = 0;
    }
    due = g_source_get_ready_time (source);
    scheduled = due - deferred_us - (gint64) GJS_GC_DELAY_MS * 1000;
    quiet_at = last_paint + QUIET_MS * 1000;
    if (now >= quiet_at) {
        if (now - scheduled >= EARLY_MS * 1000) {
            g_source_set_ready_time (source, now);
            deferred_us = 0;
            return G_SOURCE_REMOVE;
        }
        // Quiet, but scheduled too recently: look again when it is old
        // enough, if nothing is drawn before.
        arm (scheduled + EARLY_MS * 1000 - now);
        return G_SOURCE_REMOVE;
    }
    if (due - now <= DEFER_MS * 1000 && deferred_us < MAX_DEFER_MS * 1000) {
        g_source_set_ready_time (source, MAX (due, now) + DEFER_MS * 1000);
        deferred_us += MAX (due, now) + DEFER_MS * 1000 - due;
    }
    arm (MIN (quiet_at, MAX (now, due - DEFER_MS * 1000)) - now);
    return G_SOURCE_REMOVE;
}

static void
on_after_paint (gpointer instance, gpointer a, gpointer b, gpointer data)
{
    last_paint = g_get_monotonic_time ();
    if (!check_id)
        check_id = g_timeout_add (CHECK_MS, check, NULL);
}

static void
kelp_heap_unwatch (GObject *object)
{
    if (paint_id && stage)
        g_signal_handler_disconnect (stage, paint_id);
    if (check_id)
        g_source_remove (check_id);
    g_clear_weak_pointer (&stage);
    paint_id = check_id = 0;
}

static void
kelp_heap_watch (GObject *object, GObject *watched)
{
    GjsContext *gjs = gjs_context_get_current ();

    kelp_heap_unwatch (object);
    if (!gjs || !watched)
        return;
    // GjsContextPrivate is the instance private data of GjsContext
    // (G_DEFINE_TYPE_WITH_PRIVATE in gjs/context.cpp), and the user data
    // of its timeout.
    gjs_private = G_STRUCT_MEMBER_P (gjs,
        g_type_class_get_instance_private_offset (G_OBJECT_GET_CLASS (gjs)));
    g_set_weak_pointer (&stage, watched);
    paint_id = g_signal_connect (watched, "after-paint", G_CALLBACK (on_after_paint), NULL);
}

static double
kelp_heap_gc_due (GObject *object)
{
    GSource *source = gc_source ();

    return source ? (g_source_get_ready_time (source) - g_get_monotonic_time ()) / 1000.0 : -1;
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
    g_signal_new_class_handler ("watch", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_heap_watch),
                                NULL, NULL, NULL, G_TYPE_NONE, 1, G_TYPE_OBJECT);
    g_signal_new_class_handler ("unwatch", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_heap_unwatch),
                                NULL, NULL, NULL, G_TYPE_NONE, 0);
    g_signal_new_class_handler ("gc-due", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_heap_gc_due),
                                NULL, NULL, NULL, G_TYPE_DOUBLE, 0);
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
