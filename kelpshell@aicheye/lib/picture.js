// SPDX-License-Identifier: GPL-3.0-or-later

// A small picture of an image file or of image data, with its proportions
// kept: the files of the downloads pile and the images of the clipboard
// list.
//
// St.Icon is not used for these. It draws a GFileIcon or a GBytesIcon as a
// square of the icon size, so a picture of 640 x 400 was squeezed to 56 x 56.
//
// The image is decoded off the main thread, at twice the size it is shown
// at, and kept in a small cache, so a pile that is drawn again after the
// folder changed shows its pictures at once.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

const CACHE_SIZE = 48;
const cache = new Map();   // key -> St.ImageContent, the oldest first

/** Forget every decoded picture. */
export function clearPictures() {
    cache.clear();
}

/** Forget the decoded picture of that key. */
export function forgetPicture(key) {
    cache.delete(key);
}

function remember(key, content) {
    cache.delete(key);
    cache.set(key, content);
    while (cache.size > CACHE_SIZE)
        cache.delete(cache.keys().next().value);
}

/** pixbuf with `margin` clear texels added on each side. */
function withMargin(pixbuf, margin) {
    const source = pixbuf.get_has_alpha() ? pixbuf : pixbuf.add_alpha(false, 0, 0, 0);
    const width = source.get_width();
    const height = source.get_height();
    const padded = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8,
        width + 2 * margin, height + 2 * margin);
    padded.fill(0);
    source.copy_area(0, 0, width, height, padded, margin, margin);
    return padded;
}

function decode(stream, size, margin, cancellable) {
    return new Promise((resolve, reject) => {
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, size, size, true, cancellable,
            (_source, result) => {
                try {
                    let pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
                    pixbuf = pixbuf.apply_embedded_orientation() ?? pixbuf;
                    if (margin)
                        pixbuf = withMargin(pixbuf, margin);
                    const width = pixbuf.get_width();
                    const height = pixbuf.get_height();
                    const content = St.ImageContent.new_with_preferred_size(width, height);
                    // A GLib.Bytes made here from a copy of the pixels. One
                    // that another function returned is not passed on, see
                    // the clipboard callback in lib/clipboard.js.
                    content.set_bytes(
                        global.stage.context.get_backend().get_cogl_context(),
                        new GLib.Bytes(pixbuf.get_pixels()),
                        pixbuf.get_has_alpha()
                            ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                        width, height, pixbuf.get_rowstride());
                    resolve(content);
                } catch (e) {
                    reject(e);
                }
            });
    });
}

function openFile(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.read_async(GLib.PRIORITY_LOW, cancellable, (_f, result) => {
            try {
                resolve(file.read_finish(result));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/**
 * An actor that shows the picture in `file` (a Gio.File) or in `bytes` (a
 * GLib.Bytes), scaled to fit in width x height stage pixels.
 *
 * key: names the picture in the cache. It has to change when the picture
 * does.
 * hug: the actor takes the size of the scaled picture. Without it the actor
 * is width x height, with the picture in its middle.
 * fallback: called with the actor when the picture cannot be read.
 * loaded: called with the actor when a picture that had to be decoded is
 * shown, which with hug changes the actor's size.
 * margin: with hug, clear texels added around the picture, which the actor
 * draws past its edges, from a child at a negative position. A picture that is turned is
 * drawn as a rectangle whose edges have no anti-aliasing: with a clear
 * border those edges fall on clear texels, and the edge of the picture is
 * smoothed by the texture filter.
 */
export function picture({
    key, file = null, bytes = null, width, height, hug = false, fallback = null, loaded = null,
    margin = 0,
}) {
    margin = hug ? margin : 0;
    key = margin ? `${key} margin ${margin}` : key;
    const actor = new Clutter.Actor({
        width, height,
        content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
    });
    // What draws the picture: the actor, or with a margin a child of it.
    let drawn = actor;
    if (margin) {
        drawn = new Clutter.Actor({content_gravity: Clutter.ContentGravity.RESIZE_ASPECT});
        actor.content_gravity = Clutter.ContentGravity.RESIZE_FILL;
        actor.add_child(drawn);
    }
    drawn.set_content_scaling_filters(
        Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
    const show = content => {
        drawn.set_content(content);
        if (!hug)
            return;
        const [, w, h] = content.get_preferred_size();
        const k = Math.min(width / (w - 2 * margin), height / (h - 2 * margin));
        const edge = margin * k;
        actor.set_size(Math.round((w - 2 * margin) * k), Math.round((h - 2 * margin) * k));
        if (drawn !== actor) {
            drawn.set_position(-edge, -edge);
            drawn.set_size(actor.width + 2 * edge, actor.height + 2 * edge);
        }
    };
    const known = cache.get(key);
    if (known) {
        show(known);
        return actor;
    }

    const cancellable = new Gio.Cancellable();
    let alive = true;
    actor.connect('destroy', () => {
        alive = false;
        cancellable.cancel();
    });
    (async () => {
        let stream = null;
        try {
            stream = file
                ? await openFile(file, cancellable)
                : Gio.MemoryInputStream.new_from_bytes(bytes);
            const content = await decode(stream, 2 * Math.max(width, height), margin, cancellable);
            remember(key, content);
            if (alive) {
                show(content);
                loaded?.(actor);
            }
        } catch {
            if (alive && !cancellable.is_cancelled())
                fallback?.(actor);
        } finally {
            // Also after a file that could not be read as a picture.
            stream?.close_async(GLib.PRIORITY_LOW, null, null);
        }
    })();
    return actor;
}
