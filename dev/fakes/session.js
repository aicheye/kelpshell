// SPDX-License-Identifier: GPL-3.0-or-later
// Stand-ins on the session bus of a test shell, for dev/smoke-parity.sh:
// a media player, and the screen's brightness as the settings daemon had it
// before GNOME 49. dev/headless.sh run gjs dev/fakes/session.js
const {Gio, GLib} = imports.gi;

const PLAYER = `<node>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/>
    <property name="CanRaise" type="b" access="read"/>
    <property name="Identity" type="s" access="read"/>
    <property name="DesktopEntry" type="s" access="read"/>
  </interface>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="PlayPause"/>
    <method name="Next"/>
    <method name="Previous"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="Metadata" type="a{sv}" access="read"/>
  </interface>
</node>`;
const POWER = `<node>
  <interface name="org.gnome.SettingsDaemon.Power.Screen">
    <property name="Brightness" type="i" access="readwrite"/>
  </interface>
</node>`;

function serve(name, path, xml, object) {
    const all = Gio.DBusNodeInfo.new_for_xml(xml).interfaces.map(info => {
        const exported = Gio.DBusExportedObject.wrapJSObject(info, object);
        exported.export(Gio.DBus.session, path);
        return exported;
    });
    // Last: a client asks for everything as soon as the name is there.
    Gio.DBus.session.own_name(name, Gio.BusNameOwnerFlags.NONE, null, null);
    return all;
}

serve('org.mpris.MediaPlayer2.kelptest', '/org/mpris/MediaPlayer2', PLAYER, {
    CanRaise: false,
    Identity: 'Kelp test',
    DesktopEntry: 'kelptest',
    CanPlay: true,
    CanGoNext: true,
    CanGoPrevious: false,
    PlaybackStatus: 'Playing',
    Metadata: {
        'xesam:title': new GLib.Variant('s', 'A song'),
        'xesam:artist': new GLib.Variant('as', ['A singer']),
    },
});

let percent = 40;
const [power] = serve('org.gnome.SettingsDaemon.Power', '/org/gnome/SettingsDaemon/Power', POWER, {
    get Brightness() {
        return percent;
    },
    set Brightness(value) {
        percent = value;
        power.emit_property_changed('Brightness', new GLib.Variant('i', percent));
    },
});

new GLib.MainLoop(null, false).run();
