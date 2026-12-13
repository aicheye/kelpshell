# SPDX-License-Identifier: GPL-3.0-or-later
# Record the shell's profiler (org.gnome.Sysprof3.Profiler) for a while:
#   python3 record.py OUT SECONDS
# It runs on the session bus of the environment, see dev/bench.sh.
import os
import sys
import time

from gi.repository import Gio, GLib

out, seconds = sys.argv[1], float(sys.argv[2])
NAME, PATH, IFACE = 'org.gnome.Shell', '/org/gnome/Sysprof3/Profiler', 'org.gnome.Sysprof3.Profiler'
fd = os.open(out, os.O_RDWR | os.O_CREAT | os.O_TRUNC, 0o600)
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
fds = Gio.UnixFDList.new()
index = fds.append(fd)
bus.call_with_unix_fd_list_sync(NAME, PATH, IFACE, 'Start', GLib.Variant('(a{sv}h)', ({}, index)),
                                None, Gio.DBusCallFlags.NONE, -1, fds, None)
time.sleep(seconds)
bus.call_sync(NAME, PATH, IFACE, 'Stop', None, None, Gio.DBusCallFlags.NONE, -1, None)
os.close(fd)
