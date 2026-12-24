#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Stand-ins for GDM and BlueZ on the system bus of a container, for
dev/smoke.sh: GNOME Shell has a lock screen only with a GDM, and lib/airpods.js
talks to a pair of AirPods Pro 2 that this plays. Not for a real system bus.

  python3 dev/fakes/system.py

The messages of the AirPods are those lib/airpods.js describes. A test drives
them over D-Bus, at org.bluez /fake org.kelpshell.Fake:
  Reset()       as at the start: the AirPods are not paired yet
  Pair()        they are paired: their services, then their model, are known
  Send(s)       the AirPods send these bytes, in hex
  Sent() -> as  what they were sent since the last call, in hex
  Case(b, b)    an advertisement: the lid is open, both buds are inside
"""

import os
import socket

import dbus
import dbus.mainloop.glib
import dbus.service
from gi.repository import GLib

PROPERTIES = "org.freedesktop.DBus.Properties"
AAP = "74ec2172-0bad-4d01-8f77-997b2be0722a"
# The AirPods are with the second of two adapters.
OTHER_ADAPTER = "/org/bluez/hci0"
ADAPTER = "/org/bluez/hci1"
PODS = ADAPTER + "/dev_00_11_22_33_44_55"
ADVERT = ADAPTER + "/dev_4A_11_22_B9_FB_3C"
# The address of ADVERT is made with this IRK, and the battery (left 80,
# right 70, case 55 and charging) is encrypted with this ENC key.
KEYS = ("04000400310002"
        "01001000" "000102030405060708090a0b0c0d0e0f"
        "04001000" "101112131415161718191a1b1c1d1e1f")
BATTERY = "3418d529ea46b39768717a9b4df58f31"


def variant_dict(values):
    return dbus.Dictionary(values, signature="sv")


class Object(dbus.service.Object):
    """An object with the properties of one interface."""

    def __init__(self, bus, path, interface, values):
        super().__init__(bus, path)
        self.path, self.interface, self.values = path, interface, values

    @dbus.service.method(PROPERTIES, in_signature="ss", out_signature="v")
    def Get(self, _interface, name):
        return self.values[name]

    @dbus.service.method(PROPERTIES, in_signature="s", out_signature="a{sv}")
    def GetAll(self, _interface):
        return variant_dict(self.values)

    @dbus.service.method(PROPERTIES, in_signature="ssv")
    def Set(self, _interface, name, value):
        self.change({name: value})

    @dbus.service.signal(PROPERTIES, signature="sa{sv}as")
    def PropertiesChanged(self, interface, changed, invalidated):
        pass

    def change(self, values):
        self.values.update(values)
        self.PropertiesChanged(self.interface, variant_dict(values), dbus.Array([], signature="s"))


class DisplayManager(Object):
    @dbus.service.method("org.gnome.DisplayManager.Manager", in_signature="a{sv}")
    def RegisterSession(self, _details):
        pass

    @dbus.service.method("org.gnome.DisplayManager.Manager")
    def RegisterDisplay(self):
        pass


class Adapter(Object):
    @dbus.service.method("org.bluez.Adapter1", in_signature="a{sv}")
    def SetDiscoveryFilter(self, _filter):
        pass

    @dbus.service.method("org.bluez.Adapter1")
    def StartDiscovery(self):
        self.change({"Discovering": True})

    @dbus.service.method("org.bluez.Adapter1")
    def StopDiscovery(self):
        self.change({"Discovering": False})


class Profiles(dbus.service.Object):
    def __init__(self, *args):
        super().__init__(*args)
        self.profiles = {}

    @dbus.service.method("org.bluez.ProfileManager1", in_signature="osa{sv}", sender_keyword="sender")
    def RegisterProfile(self, path, uuid, _options, sender=None):
        self.profiles[str(uuid)] = (sender, path)

    @dbus.service.method("org.bluez.ProfileManager1", in_signature="o", sender_keyword="sender")
    def UnregisterProfile(self, path, sender=None):
        self.profiles = {u: p for u, p in self.profiles.items() if p != (sender, path)}


class AirPods(Object):
    sock = None
    sent = []

    @dbus.service.method("org.bluez.Device1")
    def Connect(self):
        self.change({"Connected": True})
        self.change({"ServicesResolved": True})

    @dbus.service.method("org.bluez.Device1")
    def Disconnect(self):
        if self.sock:
            self.sock.close()
        self.sock = None
        self.change({"Connected": False, "ServicesResolved": False})

    @dbus.service.method("org.bluez.Device1", in_signature="s")
    def ConnectProfile(self, uuid):
        if str(uuid) != AAP:              # the audio, which PipeWire would take
            return
        if AAP not in manager.profiles:
            raise dbus.DBusException("no such profile", name="org.bluez.Error.NotAvailable")
        sender, path = manager.profiles[AAP]
        self.sock, theirs = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.sock.setblocking(False)
        self.sent = []
        GLib.io_add_watch(self.sock.fileno(), GLib.IO_IN | GLib.IO_HUP, self.receive, self.sock)
        profile = dbus.Interface(self.connection.get_object(sender, path, introspect=False),
                                 "org.bluez.Profile1")
        profile.NewConnection(dbus.ObjectPath(PODS), dbus.types.UnixFd(theirs), variant_dict({}),
                              signature="oha{sv}",
                              reply_handler=lambda: None, error_handler=print)
        theirs.close()

    def receive(self, _fd, _condition, sock):
        if sock is not self.sock:
            return False
        try:
            data = sock.recv(4096)
        except ConnectionResetError:
            data = b""
        if not data:
            return False
        self.sent.append(data.hex())
        if data[4:6] == b"\x0f\x00":      # asked for every notification
            self.send("04000400040003" "0401500201" "0201460201" "0801370101")
            self.send("0400040006000000")
            self.send("0400040009000d02000000")
        elif data[4:6] == b"\x30\x00":
            self.send(KEYS)
        elif data[4:6] == b"\x09\x00":    # a setting: reported back
            self.send(data.hex())
        return True

    def send(self, text):
        self.sock.send(bytes.fromhex(text))


class Root(dbus.service.Object):
    @dbus.service.method("org.freedesktop.DBus.ObjectManager", out_signature="a{oa{sa{sv}}}")
    def GetManagedObjects(self):
        return dbus.Dictionary({dbus.ObjectPath(o.path): dbus.Dictionary(
            {o.interface: variant_dict(o.values)}, signature="sa{sv}")
            for o in (other_adapter, adapter, pods, advert)}, signature="oa{sa{sv}}")


class Fake(dbus.service.Object):
    @dbus.service.method("org.kelpshell.Fake")
    def Reset(self):
        pods.Disconnect()
        pods.change({"Paired": False, "UUIDs": dbus.Array([], signature="s"), "Modalias": ""})
        advert.values.pop("ManufacturerData", None)

    @dbus.service.method("org.kelpshell.Fake")
    def Pair(self):
        pods.change({"Paired": True, "UUIDs": dbus.Array([AAP], signature="s")})
        pods.change({"Modalias": "bluetooth:v004Cp2014d0100"})

    @dbus.service.method("org.kelpshell.Fake", in_signature="s")
    def Send(self, text):
        pods.send(text)

    @dbus.service.method("org.kelpshell.Fake", out_signature="as")
    def Sent(self):
        sent, pods.sent = pods.sent, []
        return dbus.Array(sent, signature="s")

    @dbus.service.method("org.kelpshell.Fake", in_signature="bb")
    def Case(self, lid_open, inside):
        data = bytes([0x07, 25, 0x01, 0x14, 0x20, 0x24 if inside else 0x20, 0x87, 0x05,
                      0x01 if lid_open else 0x09, 0x00, 0x00]) + bytes.fromhex(BATTERY)
        advert.change({"RSSI": dbus.Int16(-40), "ManufacturerData": dbus.Dictionary(
            {dbus.UInt16(0x4c): dbus.Array(data, signature="y")}, signature="qv")})


dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
bus = dbus.SystemBus()
names = [dbus.service.BusName(n, bus) for n in ("org.gnome.DisplayManager", "org.bluez")]
gdm = DisplayManager(bus, "/org/gnome/DisplayManager/Manager", "org.gnome.DisplayManager.Manager",
                     {"Version": "51.0"})
manager = Profiles(bus, "/org/bluez")
other_adapter = Adapter(bus, OTHER_ADAPTER, "org.bluez.Adapter1", {
    "Address": "02:00:00:00:00:02", "Alias": "other", "Name": "other", "Powered": True,
    "PowerState": "on", "Discovering": False, "UUIDs": dbus.Array([], signature="s"),
})
adapter = Adapter(bus, ADAPTER, "org.bluez.Adapter1", {
    "Address": "02:00:00:00:00:01", "Alias": "test", "Name": "test", "Powered": True,
    "PowerState": "on", "Discovering": False, "UUIDs": dbus.Array([], signature="s"),
})
pods = AirPods(bus, PODS, "org.bluez.Device1", {
    "Address": "00:11:22:33:44:55", "Alias": "Test AirPods", "Name": "Test AirPods",
    "Adapter": dbus.ObjectPath(ADAPTER), "Paired": False, "Trusted": True, "Connected": False,
    "ServicesResolved": False, "Modalias": "",
    "UUIDs": dbus.Array([], signature="s"),
})
advert = Object(bus, ADVERT, "org.bluez.Device1", {
    "Address": "4A:11:22:B9:FB:3C", "AddressType": "random", "Alias": "4A-11-22-B9-FB-3C",
    "Adapter": dbus.ObjectPath(ADAPTER), "Paired": False, "Trusted": False, "Connected": False,
    "UUIDs": dbus.Array([], signature="s"),
})
root, fake = Root(bus, "/"), Fake(bus, "/fake")
print("ready", os.getpid(), flush=True)
GLib.MainLoop().run()
