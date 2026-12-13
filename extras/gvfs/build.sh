#!/usr/bin/env bash
# Builds GIO's gvfs client module (libgvfsdbus.so) with
# invalidate-on-unmounted.patch, from the source package of the installed
# gvfs, and with --install puts it in place of the system's copy (sudo).
#
# The module keeps a cache of mounts in every process that uses GIO. An
# entry is dropped only when the backend process disconnects or when the
# same process unmounts it, so after gvfsd-http unmounted an idle mount
# (600 s), every later read of that address failed with "Object does not
# exist at path /org/gtk/vfs/mount/N". The patch drops the entry on the
# mount tracker's Unmounted signal.
#
# A gvfs update puts the stock module back: run this again after one.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
version=$(rpm -q --qf '%{VERSION}' gvfs-client)
work=$(mktemp -d "${TMPDIR:-/tmp}/kelp-gvfs.XXXXXX")
echo "building in $work"
cd "$work"

dnf download --source -q "gvfs-client-$version" 2>/dev/null || dnf download --source -q gvfs
rpm2cpio gvfs-*.src.rpm | cpio -idm --quiet
tar xf "gvfs-$version.tar.xz"
patch -d "gvfs-$version" -p1 < "$here/invalidate-on-unmounted.patch"

# Only the client module is built. The daemon needs these two packages'
# development files, the module does not, so pkg-config gets stubs.
mkdir pc
printf 'Name: gsettings-desktop-schemas\nDescription: stub\nVersion: 99\n' > pc/gsettings-desktop-schemas.pc
printf 'session_bus_services_dir=/usr/share/dbus-1/services\nName: dbus-1\nDescription: stub\nVersion: 99\n' > pc/dbus-1.pc
off=()
for o in admin afc cdda dnssd goa gphoto2 http mtp nfs onedrive sftp smb udisks2 wsdd \
         bluray fuse gcr gcrypt gudev keyring logind libusb; do
    off+=("-D$o=false")
done
PKG_CONFIG_PATH="$work/pc" meson setup build "gvfs-$version" --prefix=/usr --libdir=lib64 \
    -Dsystemduserunitdir=no -Dtmpfilesdir=no "${off[@]}" \
    -Dc_link_args=-Wl,-rpath,/usr/lib64/gvfs > meson.log
ninja -C build client/libgvfsdbus.so > ninja.log
# It finds libgvfscommon.so in /usr/lib64/gvfs, as the system's module does.
readelf -d build/client/libgvfsdbus.so | grep -q 'RUNPATH.*/usr/lib64/gvfs'
echo "built $work/build/client/libgvfsdbus.so"

if [[ ${1:-} == --install ]]; then
    target=/usr/lib64/gio/modules/libgvfsdbus.so
    sudo install -m 755 build/client/libgvfsdbus.so "$target"
    echo "installed $target; processes started from now on use it"
fi
