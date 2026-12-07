# Kelpshell

Kelpshell is a GNOME Shell extension that turns the desktop into a scrolling, tiling workspace with a sidebar in place of the top bar.

Every window opens as a column on a strip that scrolls sideways, in the style of [niri](https://github.com/YaLTeR/niri) and [PaperWM](https://github.com/paperwm/PaperWM), so no window is ever squeezed to make room for another. A sidebar of translucent cards on the left edge holds the clock, a live map of your workspaces, media controls, notifications, downloads and status. A launcher, a clipboard history, an emoji picker, a window switcher and a workspace overview complete the shell, and all of them share one look in both the light and the dark style. GNOME's own apps, settings and session stay exactly as they are.

![The Kelpshell desktop: a sidebar of cards on the left and three window columns, the middle one in focus](docs/screenshots/desktop.png)

[Watch the one-minute showcase video](docs/showcase.mp4)

Kelpshell needs GNOME Shell 51 in a Wayland session.

## Features

### Scrolling windows

A new window opens as a column to the right of the one in focus, and the view scrolls just far enough to show it. A column holds a single window or several stacked on top of each other. `Super+R` cycles the width of a column through a third, a half and two thirds of the screen, `Super+F` makes it fill the screen, and Kelpshell remembers the width you chose for each app.

You can drag a window onto another to stack the two, or onto its edge to place it beside it, and the other windows move to their new places while you drag. Dialogs and fixed-size windows float above the strip, and `Super+T` floats or tiles any window. Workspaces are stacked vertically, and a window you send to another workspace glides there while the workspaces slide behind it. Each monitor has a strip of its own, and the focus and move keys cross from one monitor to the next.

When you log in, the apps of your last session start again and each window returns to its workspace, its column and its width.

### Sidebar

The sidebar replaces the top bar on the primary monitor. Its clock card shows the time, the date and the current week, and a click on it opens the calendar and the notification list. The workspace card is a live map of every workspace, with the icons of its windows in the order of the strip. You click an icon to focus its window, drag it to move the window to another place or workspace, and hover over it to see a thumbnail.

Below these sit the media card, the latest notifications, a pile of your newest downloads and an optional system monitor. A privacy card appears while the screen is recorded or shared or an app uses the microphone or a camera, and one click on it stops the recording or mutes the microphone. The status card shows the network, Bluetooth, battery and volume, and it opens the quick settings. AirPods get their battery, listening modes and a pop-up when their case opens, and they switch between this computer and your iPhone or Mac as they do between Apple devices, through [EarPort](https://github.com/Anoryth/earport).

`Super+B` collapses the sidebar to a narrow strip of icons, and the windows move over with it.

<p>
  <img src="docs/screenshots/collapsed.png" width="49%" alt="The sidebar collapsed to icons, with two windows stacked in the first column">
  <img src="docs/screenshots/calendar.png" width="49%" alt="The calendar popup next to the clock card">
</p>

### Launcher

The launcher opens when you tap `Super`, or when you start typing on an empty workspace. It finds apps, open windows, files, settings panels and the sites you visit most in Firefox, so typing `x` is enough to reach x.com.

<img src="docs/screenshots/launcher.png" width="640" alt="The launcher with results for the query cal">

The launcher also answers questions as you type. It converts units and currencies, does arithmetic, and tells you the time in another city or the number of days until a date, and Enter copies the answer. It understands verbs as well, so `quit firefox`, `move to workspace 2`, `dark mode`, `volume 40` and `timer 10m tea` all do what they say. A query that starts with `!gh` searches a site, one that starts with `>` runs a command, `v ` searches the clipboard and `:` finds an emoji. Over time the launcher learns which result you pick for what you type and puts it first.

### Window switcher and overview

`Alt+Tab` fans out every window on every workspace like a hand of cards, with the most recently used one in front. `Super+Space` zooms out to all workspaces at once, each shown as a row of its columns. In the overview you click a window to jump to it, or drag it to another place on any workspace.

<img src="docs/screenshots/switcher.png" width="640" alt="The window switcher with four thumbnails">

### Clipboard, emoji and symbols

`Super+V` opens the clipboard history at the text cursor, and `Super+.` opens the same picker on its emoji page. The picker also has pages for emoticons and symbols, its search forgives small spelling mistakes, and Enter pastes the entry into the window you were typing in. Passwords that a password manager copies are left out, and the history lives only in memory.

<p>
  <img src="docs/screenshots/clipboard.png" width="49%" alt="The clipboard history at the text cursor">
  <img src="docs/screenshots/emoji.png" width="49%" alt="The emoji page of the picker">
</p>

### Downloads

Your newest downloads lie in a pile at the bottom of the sidebar, and the pile spreads out when the pointer moves over it. You can click a file to open it or drag it straight into a window. A click on the folder fans all of the newest files out beside the sidebar.

<p>
  <img src="docs/screenshots/downloads.png" width="38%" alt="The downloads pile spread out, with the name of the file under the pointer">
  <img src="docs/screenshots/downloads-grid.png" width="60%" alt="The grid of the newest downloads">
</p>

### Screen recording

Kelpshell can record a single window, and the recording continues while the window is covered or scrolled out of view. A monitor that is recorded glows red along its edges, and one that is shared glows purple. The area outside a recording is shaded, and none of these marks appear in the recording itself.

### Lock screen, light and dark

The lock screen has the same look as the desktop, and when you unlock it every window is where you left it. The whole shell follows the style you choose in Settings, under Appearance.

<p>
  <img src="docs/screenshots/lock.png" width="49%" alt="The lock screen with the clock and a media card">
  <img src="docs/screenshots/desktop-light.png" width="49%" alt="The desktop in the light style">
</p>

### Gestures

| Gesture | Action |
| --- | --- |
| Three fingers sideways | Scroll the strip |
| Three fingers up or down | Switch workspace |
| Four fingers up or down | Open or close the launcher |
| Three fingers sideways over a fullscreen window | Bring the next window or the sidebar in over it |

Kelpshell also evens out two-finger scrolling, so GTK apps, Firefox, Chromium and VS Code scroll the same distance for the same movement.

## Keybindings

Every key can be changed in the config file, and `Super+/` shows a sheet of the keys as they are currently set. These are the defaults.

| Key | Action |
| --- | --- |
| `Super+A` / `D` or `Left` / `Right` | Focus the column to the left or right |
| `Super+W` / `S` or `Up` / `Down` | Focus the window above or below, then the next workspace |
| `Super+Ctrl` with a direction | Move the column or the window |
| `Super+[` / `]` | Stack the window into the next column, or take it out |
| `Super+R` | Cycle the column width |
| `Super+-` / `=` | Narrow or widen the column |
| `Super+F` / `Super+Shift+F` | Full width / fullscreen |
| `Super+C` | Centre the column |
| `Super+T` | Float or tile the window |
| `Super+Q` | Close the window |
| `Super+Shift+T` | Reopen the app that was closed last |
| `Super+1`–`9` / `Super+Ctrl+1`–`9` | Go to / move the window to a workspace |
| `Super+Space`, `Super+O` | Workspace overview |
| `Super` | Launcher |
| `Super+V` / `Super+.` | Clipboard history / emoji |
| `Super+Return` / `Super+E` | Terminal / Files |
| `Super+B` | Collapse or expand the sidebar |
| `Alt+Tab` | Window switcher |

While Kelpshell is enabled it takes over any GNOME shortcut that uses the same keys, and it gives each one back when it is disabled.

## Installation

Kelpshell needs GNOME Shell 51 on Wayland and Python 3. The native modules also need `gcc` and the GLib headers, and recording a window needs GStreamer with the PipeWire source. Both are optional.

```bash
git clone https://github.com/aicheye/kelpshell.git
cd kelpshell
./install.sh
```

After the install, log out and back in, disable any other tiling extension, and enable Kelpshell:

```bash
gnome-extensions enable kelpshell@aicheye
```

The install script links the extension into place, so a `git pull` updates it at the next login. It also builds the native modules when `gcc` is installed. These modules give Chromium apps a proper title bar, let you drag a file out of the downloads pile, even out touchpad scrolling, fix the size of X11 windows after a scale change, and draw the recording glow. Everything else works without them. Run `./install.sh` again after an upgrade of GNOME so that they are rebuilt for the new version.

`./install.sh --uninstall` disables the extension and removes the link. The top bar, the overview and every GNOME setting that Kelpshell changed come back, and your config file is kept.

## Configuration

The settings live in `~/.config/kelpshell/config.jsonc`, and they take effect as soon as you save the file. If the file does not parse, a notification says so and the previous settings stay in effect. [config.example.jsonc](config.example.jsonc) lists every option with its default value.

```jsonc
{
  "sidebar": { "width": 164, "collapsed": false, "downloads": true },
  "layout": {
    "gap": 8,
    "presetWidths": [0.33333, 0.5, 0.66667],
    "defaultWidth": 0.5,
    "float": ["pavucontrol"]
  },
  "keybindings": { "terminal": ["<Super>Return"] }
}
```

The [extras/](extras/) folder holds a Firefox theme and a Ghostty stylesheet that match the shell.

## Development

`dev/reload.sh` loads the code in `lib/` and the stylesheets again in the running session, without a logout. `dev/headless.sh` runs the extension in a separate headless GNOME Shell, so a change can be tried without touching your session.

```bash
dev/headless.sh start
dev/headless.sh run gnome-text-editor
dev/headless.sh shot /tmp/kelpshell.png
dev/headless.sh stop
```

`npm run lint` checks the code, and `npm run css` builds the stylesheets from the Sass in `style/`. CI runs the linter, shellcheck and a build of the native modules on every push.

## Limitations

Kelpshell runs only on GNOME Shell 51 under Wayland, and X11 sessions and fractional scaling are untested. It is not on extensions.gnome.org, because the native modules and the changes to the lock screen fall outside what that site accepts. Anything that lives only in the top bar, such as the app indicators of other extensions and the keyboard layout indicator, is hidden. The emoji picker has no GIF page and no skin tones. A file dragged out of the downloads pile can be dropped on a Wayland window but not on an Xwayland one.

## License

Kelpshell is licensed under GPL-3.0-or-later. See [LICENSE](LICENSE).
