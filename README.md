# Kelpshell

A GNOME Shell extension that replaces the top bar with a sidebar and arranges windows in columns on a strip that scrolls sideways.

![The Kelpshell desktop: a sidebar of cards on the left and three window columns, the middle one in focus](docs/screenshots/desktop.png)

[Watch the one-minute showcase video](docs/showcase.mp4)

## Overview

Kelpshell changes how the GNOME desktop is laid out and keeps GNOME's apps, settings and session. It provides:

- **Sidebar**: clock, workspaces, media, notifications, downloads, privacy and status, as cards on the left edge
- **Scrolling window manager**: every window is a column, new windows open beside the focused one, and the view scrolls to it
- **Launcher**: apps, windows, browser history, files, settings, answers, verbs and commands from one search field
- **Clipboard history and emoji picker**: opened at the text cursor
- **Window switcher**: live thumbnails of every window on every workspace
- **Workspace overview**: every workspace as a row of its columns, to pick a window or move one to another place
- **Lock screen**: the same look as the desktop
- **One look for the shell**: everything the shell draws (cards, popups, menus, prompts, the volume popup, the input switcher) has the card material, with no grey from the GNOME theme. App windows keep their own look.
- **Light and dark**: follows the style chosen in Settings
- **Power saver**: in the power saver profile the cards stop blurring the windows under them and animations take 0.6 of their time (`powerSaver` in the config)

It needs GNOME Shell 51 on Wayland.

## Features

### Sidebar

Cards on the left edge of the primary monitor take the place of the top bar.

- **Clock**: time, date and the current week. A click opens the calendar and the notification list.
- **Workspaces**: one row per workspace with the icons of its windows in order. Click an icon to focus the window, click it again to minimize it. Drag an icon to move the window along its row or to another workspace. Hover for a live thumbnail. A secondary click opens New Window, Minimize, Close and Force Quit; Delete over an icon opens it with Force Quit chosen, and a second Delete ends the app.
- **Monitors**: one card for each further monitor, used the same way.
- **Media**: cover, title and controls of the player that is playing. With more than one player, the edge of a second card shows under it: a click on the edge or the mouse wheel over the card brings the next player forward.
- **Notifications**: the latest notifications. Click to open one, middle-click to dismiss it.
- **Downloads**: the newest files of the downloads folder as a pile.
- **System**: processor, memory, disk space, disk activity and network. Off by default, `sidebar.system` turns it on.
- **Privacy**: there while the screen is recorded or shared, or an app uses the microphone or a camera. A click stops the recording, stops the sharing, or mutes the microphone, and the pointer is a hand over those three. Under the pointer the microphone chip shows what a click makes of it.
- **Status**: network, Bluetooth, battery and volume. A click opens quick settings, a secondary click on the volume icon lists the output devices. AirPods there show their battery, and connected ones their listening modes and a row for their settings (name, press and hold, Conversation Awareness and the others the model has). Opening their case nearby shows a card with their battery, which goes when a bud comes out; taken out, they connect when no other device uses them, and with another device the card has a Connect button. Every AirPods model is known (AirPods 1 to 5, Pro 1 to 3, Max and Max 2), and the Beats that pair as Apple's do, each with its own picture and listening modes. They are shared with your iPhone and Mac as between Apple devices: the device that starts playing gets them, the media here pauses when another device takes them and plays again when it only borrowed them, and a notification offers to move them back. Taking a bud out pauses the media and putting it back plays it, and AirPods that are put in become the output. Switching and the case follow [EarPort](https://github.com/Anoryth/earport), which needs no change to the Bluetooth configuration. `install.sh` downloads Apple's pictures of them to `~/.local/share/kelpshell/airpods/`, and `dev/airpods-turntables.sh` renders the card's arrival animation (the case opening, or headphones turning in) from Apple's and Beats' AR models for every model that has one: all but AirPods 1 and 2, Max 2 in red and Beats Flex. The apps that run without a window and the drives that are plugged in are a row of icons there. A click lists them, each with a button to quit the app or eject the drive. An ext4 USB disk, which Fedora does not automount, is mounted when it is plugged in while the screen is unlocked.

`Super+B` collapses the sidebar to a strip of icons, and the windows move over with it. It hides while a window is fullscreen.

![The sidebar collapsed to icons, with two windows stacked in the first column](docs/screenshots/collapsed.png)

A monitor that is recorded or shared has a glow along its edges, red for a recording and purple for sharing, and a window has an outline. Around a recorded or shared area, and around a recorded window, the screen is darkened, as the shell does it around an area. None of it is in the recording.

The shell's panel for screenshots and recordings has the look of the cards. The selected area has the ring of the focused window around it. A window is chosen where it is on the screen, with a click on it or on its icon in the sidebar: the chosen one is clear with the ring and everything else is darkened, as around an area. It takes the focus and slides to the middle of the view, for a screenshot and for a recording. When a recording starts, the panel fades out on the screen and not in the recording.

A window can be recorded, which the shell leaves out. The recording is of the window itself, also while another window covers it or the strip scrolls it away. A recorded window is drawn as the focused one for as long, with a red outline in place of the ring, and everything around it is darkened. Its icon in the sidebar has a red fill behind it, and the icon of a window that an app shares a purple one. A window that an app shares has a purple outline in place of the ring, keeps its full size without the focus, and is whole in what is shared wherever it is on the strip.

The calendar and quick settings open next to their cards.

<img src="docs/screenshots/calendar.png" width="640" alt="The calendar popup next to the clock card">

### Scrolling windows

Each workspace is a horizontal strip of columns, in the style of [niri](https://github.com/YaLTeR/niri) and [PaperWM](https://github.com/paperwm/PaperWM).

- A new window opens as a column to the right of the focused one.
- The view scrolls the least distance that shows the focused column. A column that scrolls off to the left runs on under the sidebar, blurred.
- A column holds one window or several stacked vertically.
- `Super+R` cycles the column width through 1/3, 1/2 and 2/3 of the screen. `Super+F` toggles full width. The width set for an app is remembered.
- A full-width or fullscreen window fills the view wherever its column is. When its column is moved, the window is nudged that way and settles back.
- A window sent to another workspace stays on screen and glides to its new place while the workspaces change behind it. A full-width or fullscreen one is nudged up or down. Back on a workspace it has been on, it takes the place it had there.
- At a login the apps of the last session start again, and each window comes back to its workspace and monitor, its column, its width and its place in a stack. Apps that start by themselves, such as a browser that restores its windows, are placed the same way. The layout is kept in `~/.local/state/kelpshell/session.json`; `layout.restoreSession` turns it off.
- Drag a window onto the middle of another to stack them, or onto its edge to put it beside it. An outline shows where it lands, and the other windows move to where they will be. Over a fullscreen window the places are the left edge, the right edge, and a stack with another window shown there.
- Dialogs, fixed-size windows and windows set always on top float. `Super+T` floats or tiles any window. The focus, move, align and width keys work on a floating window too.
- Workspaces are stacked vertically and slide with their wallpaper.
- A second monitor shows all of its windows side by side. The focus and move keys cross from one monitor to the next.

### Launcher

Tap `Super`. On an empty workspace, start typing.

<img src="docs/screenshots/launcher.png" width="640" alt="The launcher with results for the query cal">

- Searches apps, open windows and system actions (lock, blank screen, suspend, log out, restart, power off). Blank Screen, also in the power menu of quick settings, turns the displays off without a lock; any input turns them on again.
- Finds the sites you visit most in Firefox's history from the first letter: `x` gives x.com.
- Lists what GNOME's search providers find: files, settings panels and whatever else is turned on, except GNOME Software, in Settings > Search.
- Answers as you type, and Enter copies the answer: arithmetic, units (`5 km in mi`, `70f`, `3gb in mb`), currencies (`100 usd to cad`, with rates from open.er-api.com fetched at most once a day, only for such a query), times and dates (`now + 3h`, `time in tokyo`, `3pm est in london`, `days until dec 25`, `2026-12-25 - today`).
- Does what a verb says: to the window that had the focus (`close window`, `minimize`, `fullscreen`, `float`, `move to workspace 2`), to apps (`quit firefox`, `kill steam`), to settings (`wifi off`, `toggle bluetooth`, `dark mode`, `night light`, `volume 40`, `mute`, `brightness 60`), and `workspace 2`, `timer 10m tea` (a notification when it is up), `lock`, `sleep`, `screenshot`.
- `v ` searches the clipboard history and `:` emoji and symbols (`:fire`); a symbol is also found by its name (`em dash`, `degree`). Enter pastes it into the window, as the picker does.
- `!gh terms` searches a site: `!g`, `!gh`, `!yt`, `!w`, `!r`, `!a`, `!maps`, `!wa` and more; `!` lists them, `launcher.bangs` adds your own.
- A file found has Open With, Copy Path, Show in Folder and Move to Trash at its end: Tab goes through them.
- A query that starts with `>` runs a command. A typed web address opens in the browser.
- Enter opens the selected result. Ctrl+Enter opens a new window of an app that is already running.
- Learns what you pick: an app, site or system action chosen after typing `1` moves up for `1`, and less for similar text (`1p`, `pass`). A wrong pick is taken back: pick a row, then within a minute search something similar and pick another, and the second counts for both searches.

### Window switcher

`Alt+Tab` or `Super+Tab` fans out a picture of every window on every workspace like a hand of cards, most recently used first, with the selected window in front and the icon of every window in a row under it. ``Alt+` `` lists the windows of the focused app. `W` closes the selected window.

<img src="docs/screenshots/switcher.png" width="640" alt="The window switcher with four thumbnails">

### Workspace overview

`Super+Space` or `Super+O`, or the grid button between the collapse and search buttons at the bottom of the sidebar, zooms out to every workspace at once, one row each, with the columns of its strip in their order and at their widths, stacked windows still stacked. The row of the current workspace is lit, and an empty workspace is an empty row.

- Click a window to focus it, on its workspace and with its column in view. Click elsewhere in a row to go to that workspace.
- Drag a window between two columns of any row to move it there. The other windows make room while it is held.
- Escape, a click outside the rows or the key again goes back. More rows than fit scroll with the wheel.

### Clipboard, emoji and symbols

`Super+V` lists the text and images copied lately. `Super+.` opens the same picker on its emoji page. Tab moves between the pages: emoji, emoticons, symbols and clipboard.

<p>
  <img src="docs/screenshots/clipboard.png" width="49%" alt="The clipboard history at the text cursor">
  <img src="docs/screenshots/emoji.png" width="49%" alt="The emoji page of the picker">
</p>

- The picker opens at the text cursor and the window keeps the keyboard focus.
- Enter or a click pastes the entry into the window.
- Typing searches the page. The search accepts small spelling slips ("hart" finds the heart).
- What a password manager copies is left out, for programs that mark it.
- The history is kept in memory only and ends with the session.

### Downloads

The newest files of the downloads folder lie in a pile in the lower part of the sidebar. Under the pointer the pile spreads out. Click a file to open it, right-click to show it in the file manager, or drag it out and drop it on a window. A click on the folder fans the newest files out of the pile, each with its name.

<p>
  <img src="docs/screenshots/downloads.png" width="38%" alt="The downloads pile spread out, with the name of the file under the pointer">
  <img src="docs/screenshots/downloads-grid.png" width="60%" alt="The grid of the newest downloads">
</p>

### Shortcut sheet

`Super+/` shows every shortcut as it is set in the config file.

![The shortcut sheet](docs/screenshots/shortcuts.png)

### Lock screen

The lock screen has the clock of the sidebar on a blurred picture of the wallpaper, with media players and notifications as cards. The session comes back from a lock as it was left: no window moves or changes size.

![The lock screen with the clock and a media card](docs/screenshots/lock.png)

### Light and dark

Everything follows the style chosen in Settings > Appearance, the shell's own popups and banners included.

![The desktop in the light style](docs/screenshots/desktop-light.png)

### Gestures

| Gesture | Action |
| --- | --- |
| Three fingers sideways | Scroll the strip. The windows follow the fingers and settle on a column |
| Three fingers up or down | Switch workspace |
| Four fingers up or down | Open or close the launcher |
| Three fingers sideways over a fullscreen window | Bring the next window, or the sidebar, in over it |

During a swipe, the minimap's highlights of the active workspace and of the focused window move with the fingers. Between two workspaces their rows change with them too: the icons grow and shrink, and the title line opens and closes. The icon of a window that is moved slides to its new place, and the row of a workspace that is removed slides out of the card before the rows under it move up.

Two-finger scrolling is evened out between toolkits, so GTK, Firefox, Chromium and Visual Studio Code windows scroll the same distance for the same movement.

## Keybindings

Every key is set in the config file. These are the defaults.

| Key | Action |
| --- | --- |
| `Super+A` / `D`, or `Super+Left` / `Right` | Focus the column to the left or right, then the next monitor |
| `Super+W` / `S`, or `Super+Up` / `Down` | Focus the window above or below, then the next workspace |
| `Super+Home` / `End` | Focus the first or last column |
| `Super+Ctrl+A` / `D`, or `Super+Ctrl+Left` / `Right` | Move the column, then to the next monitor |
| `Super+Ctrl+W` / `S`, or `Super+Ctrl+Up` / `Down` | Move the window in its column, then to the next workspace |
| `Super+Ctrl+Home` / `End` | Move the column to the first or last place |
| `Super+[` / `]` | Stack the window into the neighbouring column, or take it out of a stack |
| `Super+R` | Cycle the column width through 1/3, 1/2 and 2/3 |
| `Super+-` / `=` | Narrow or widen the column |
| `Super+Shift+-` / `=` | Shrink or grow the window in a stack |
| `Super+F` | Toggle full width |
| `Super+Shift+F` | Fullscreen |
| `Super+C`, `Super+Shift+W` | Centre the column |
| `Super+Shift+A` / `D` | Slide the column to the left or right side of the screen |
| `Super+T` | Float or tile the window |
| `Super+Shift+S` | Minimize the window |
| `Super+Q` | Close the window |
| `Super+Shift+T` | Reopen the app whose window was closed last |
| `Super+Page Up` / `Page Down` | Previous or next workspace |
| `Super+1` to `9` | Go to a workspace |
| `Super+Ctrl+1` to `9` | Move the window to a workspace |
| `Super+Ctrl+Page Up` / `Page Down` | Move the window to the previous or next workspace |
| `Super+Space`, `Super+O` | Workspace overview |
| `Super` | Launcher |
| `Super+V` | Clipboard history |
| `Super+.` | Emoji and symbols |
| `Super+Return` | Terminal |
| `Super+E` | Files |
| `Super+B` | Collapse or expand the sidebar |
| `Super+/` | Shortcut sheet |
| `Alt+Tab`, `Super+Tab` | Window switcher |

GNOME uses some of these combinations itself (`Super+S`, `Super+Space`, `Super+1`). While Kelpshell is enabled it takes each conflicting combination out of the GNOME setting that holds it, and puts it back when it is disabled.

## Installation

### Prerequisites

- GNOME Shell 51 in a Wayland session
- Python 3
- Optional, for the native modules: `gcc` and the GLib headers (Fedora: `sudo dnf install gcc glib2-devel`)
- Optional, for recording a window: `gst-launch-1.0` with the PipeWire source (Fedora: `gstreamer1`, `pipewire-gstreamer`), and `openh264enc` or `vp8enc`

### Install

```bash
git clone https://github.com/aicheye/kelpshell.git
cd kelpshell
./install.sh
```

Then log out and back in, disable any other tiling extension, and run:

```bash
gnome-extensions enable kelpshell@aicheye
```

The script links the extension into `~/.local/share/gnome-shell/extensions`, so a `git pull` updates it at the next login. It also creates `~/.config/kelpshell/config.jsonc` if there is none.

`dev/reload.sh` loads the code in `lib/` and the stylesheets again in the running session, without logging out. A change to `extension.js` or to a native module still needs a new login.

### Native modules

Five small C modules add what a shell extension cannot do in JavaScript: a title bar for apps that would otherwise draw a fallback frame (Spotify and other Chromium apps), dragging a file from the downloads pile into a window, even touchpad scrolling, the right size for X11 windows (a fullscreen VLC, for example) after a monitor with another scale is connected or removed, and the glow on a monitor that is recorded or shared. `install.sh` builds them when `gcc` is installed. Everything else works without them.

They are built for the installed GNOME Shell version. Run `./install.sh` again after an upgrade of GNOME.

### Uninstall

```bash
./install.sh --uninstall
```

This disables the extension and removes the link. The top bar, the overview and every changed GNOME setting come back. The config file is kept.

## Configuration

Settings are in `~/.config/kelpshell/config.jsonc`. Saving the file applies it. A file that does not parse is reported in a notification and the previous settings stay in effect.

[config.example.jsonc](config.example.jsonc) lists every option with its default. A few of them:

```jsonc
{
  "sidebar": {
    "width": 164,                // px, card width when expanded
    "collapsed": false,          // start collapsed
    "downloads": true            // the downloads pile
  },
  "layout": {
    "gap": 8,                    // px between windows
    "presetWidths": [0.33333, 0.5, 0.66667],
    "defaultWidth": 0.5,         // width of a new column
    "float": ["pavucontrol"]     // apps that never tile
  },
  "keybindings": {
    "terminal": ["<Super>Return"]
  }
}
```

## Extras

[extras/](extras/) holds an optional Firefox theme in libadwaita's greys and a Ghostty stylesheet, with instructions.

## Development

A Wayland session loads extension code once, at login. `dev/headless.sh` runs the extension in a separate headless GNOME Shell with its own settings, so a change can be tried without touching the running session:

```bash
dev/headless.sh start
dev/headless.sh run gnome-text-editor
dev/headless.sh key Super_L space
dev/headless.sh shot /tmp/kelpshell.png
dev/headless.sh log
dev/headless.sh stop
```

### Code quality

```bash
npm install     # once: ESLint with GNOME Shell's own rule set
npm run lint
```

CI runs the linter, shellcheck on the scripts and a build of the native modules on every push.

Styles are written in Sass in `style/`: `_theme.scss` holds the design system (sizes, colours, motion) and one file per part uses it. Run `npm run css` after a change, which writes `stylesheet-dark.css` and `stylesheet-light.css`.

## Limitations

- GNOME Shell 51 on Wayland only. An X11 session and fractional display scales are not tested.
- Not on extensions.gnome.org: the native modules and the changes to the shell's own lock screen and overview are outside what that site accepts.
- The top bar is hidden, so anything that lives only there is not shown: app indicators from other extensions and the keyboard layout indicator.
- The window layout is kept across the lock screen but not across a logout.
- Copied files are kept in the clipboard history as the text of their paths.
- The emoji picker has no GIF page and no skin tones.
- A file dragged out of the downloads pile can be dropped on a Wayland window, not on one under Xwayland.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
