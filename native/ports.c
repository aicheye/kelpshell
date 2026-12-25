// SPDX-License-Identifier: GPL-3.0-or-later

// A stream of libgvc always has the port it is on in its list of ports.
//
// libgvc is what GNOME Shell knows the sound devices by. It reads the ports
// of a stream once, when the stream comes. A Bluetooth headset that goes from
// music to calls keeps its stream and takes another port, which is not in
// that list. gvc_mixer_control_lookup_device_from_stream() then reads through
// a NULL pointer. libgvc calls it itself each time the default stream changes
// its port, so choosing the microphone of AirPods crashed the shell.
//
// Here the port is added to the list. GObjectClass.notify of the streams is
// set for that, because it runs before every handler of notify::port. GObject
// skips it for an object that has no such handler, see lib/outputs.js.
//
// The extension reaches the module through a GObject of the type KelpPorts,
// which it finds by name. Its action signal:
//
//   complete (on: boolean)   start or stop; returns FALSE when libgvc is not
//                            loaded or not as expected

#define _GNU_SOURCE
#include <dlfcn.h>
#include <gio/gio.h>

// GvcMixerStreamPort (gvc-mixer-stream.h), the same in GNOME 46 to 51.
typedef struct {
    char *port;
    char *human_port;
    guint priority;
    gboolean available;
} StreamPort;

static const GList *(*get_ports) (GObject *stream);
static const char *const type_names[] = { "GvcMixerSink", "GvcMixerSource" };

static void
complete_ports (GObject *stream, GParamSpec *pspec)
{
    GList *ports;
    StreamPort *added;
    char *port = NULL;

    if (!g_str_equal (pspec->name, "port"))
        return;
    // A stream without ports, as of a network, has no list to look in.
    ports = (GList *) get_ports (stream);
    if (!ports)
        return;
    g_object_get (stream, "port", &port, NULL);
    for (GList *l = ports; l; l = l->next) {
        if (g_strcmp0 (((StreamPort *) l->data)->port, port) == 0) {
            g_free (port);
            return;
        }
    }
    // Freed with the stream, as the others.
    added = g_slice_new0 (StreamPort);
    added->port = port;
    added->human_port = g_strdup (port);
    added->available = TRUE;
    // The list is not empty, so its first link, which the stream has, stays.
    ports = g_list_append (ports, added);
    (void) ports;
}

static gboolean
kelp_ports_complete (GObject *object, gboolean on)
{
    for (guint i = 0; i < G_N_ELEMENTS (type_names); i++) {
        GType type = g_type_from_name (type_names[i]);
        // Not peeked: at a login there is no stream yet.
        static GObjectClass *classes[G_N_ELEMENTS (type_names)];
        GObjectClass *klass;

        if (!type)
            return FALSE;
        if (!classes[i])
            classes[i] = g_type_class_ref (type);
        klass = classes[i];
        if (!get_ports) {
            // libgvc is loaded for the shell's introspection only: its
            // functions are found through one that the class has.
            Dl_info info;
            void *lib = dladdr ((void *) klass->finalize, &info)
                ? dlopen (info.dli_fname, RTLD_LAZY | RTLD_NOLOAD) : NULL;

            if (lib)
                get_ports = (const GList *(*) (GObject *)) dlsym (lib, "gvc_mixer_stream_get_ports");
            if (!get_ports)
                return FALSE;
        }
        if (on && !klass->notify)
            klass->notify = complete_ports;
        else if (!on && klass->notify == complete_ports)
            klass->notify = NULL;
    }
    return TRUE;
}

// ------------------------------------------------------------------- module

typedef GObject KelpPorts;
typedef GObjectClass KelpPortsClass;

static void
kelp_ports_class_init (gpointer klass, gpointer data)
{
    g_signal_new_class_handler ("complete", G_TYPE_FROM_CLASS (klass),
                                G_SIGNAL_RUN_LAST | G_SIGNAL_ACTION,
                                G_CALLBACK (kelp_ports_complete),
                                NULL, NULL, NULL, G_TYPE_BOOLEAN, 1, G_TYPE_BOOLEAN);
}

void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;

    if (loaded)
        return;
    loaded = TRUE;
    g_type_module_use (G_TYPE_MODULE (module));
    g_type_register_static_simple (G_TYPE_OBJECT, "KelpPorts",
                                   sizeof (KelpPortsClass), kelp_ports_class_init,
                                   sizeof (KelpPorts), NULL, 0);
}

void
g_io_module_unload (GIOModule *module)
{
}
