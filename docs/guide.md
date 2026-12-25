# Kelpshell guide

**Only remember one key: `Super+/`** It shows every key, as you have them set.

![The sheet of all keys](screenshots/shortcuts.png)

| I want to | Go to |
|---|---|
| move, resize and stack windows | [Windows](#windows) |
| switch between workspaces | [Workspaces](#workspaces) |
| see my day, or change the volume | [Sidebar](#sidebar) |
| find or calculate something | [Launcher](#launcher) |
| paste something from earlier, or an emoji | [Clipboard and emoji](#clipboard-and-emoji) |
| open or drag a download | [Downloads](#downloads) |
| copy text or a colour, or record a window | [Screen](#screen) |
| use AirPods | [AirPods](#airpods) |
| change keys, sizes or colours | [Settings](#settings) |
| fix a problem | [Troubleshooting](#troubleshooting) |

## Windows

![Three columns, with the middle one in focus](screenshots/desktop.png)

A new window opens as a column to the right of the one in focus. The arrow keys work
in place of `W` `A` `S` `D`.

**Focus and move**

| Key | Does |
|---|---|
| `Super+A` `D` | go to the column on the left, right |
| `Super+W` `S` | go to the window above, below, then to the next workspace |
| `Super+Home` `End` | go to the first, last column |
| `Super+Ctrl` with any of these | move the column or window there |
| `Super+[` `]` | stack the window in the next column, or take it out |
| `Alt+Tab` | choose from all windows |

**Resize**

| Key | Does |
|---|---|
| `Super+R` | a third, half or two thirds of the screen |
| `Super+-` `=` | narrower, wider |
| `Super+Shift+-` `=` | shorter, taller in a stack |
| `Super+F` | full width |
| `Super+Shift+F` | fullscreen |
| `Super+C` | centre the column |

**Window**

| Key | Does |
|---|---|
| `Super+T` | float the window, or tile it again |
| `Super+Q` | close |
| `Super+Shift+T` | reopen the app you closed last |
| `Super+Shift+S` `W` | minimize, restore |
| `Super+Return` | open a terminal |
| `Super+E` | open your files |

You can also drag a window onto another one to stack them, or beside it to make a new
column.

After a login, your apps open again in the columns they had.

### Choose a window

![Alt+Tab, with the windows fanned out like a hand of cards](screenshots/switcher.png)

Hold `Alt` and press `Tab` to go through the windows, with the last used one first.
`W` closes the chosen one.

## Workspaces

![The overview, with each workspace as a row](screenshots/overview.png)

| Key | Does |
|---|---|
| `Super+Space` | show all workspaces |
| `Super+1` to `9` | go to a workspace |
| `Super+PgUp` `PgDn` | go to the one above, below |
| `Super+Ctrl` with any of these numbers or keys | send the window there |

In the overview, click a window to go to it, or drag it to another place. Minimized
windows are at the end of their row.

**On a touchpad**

| Swipe | Does |
|---|---|
| three fingers sideways | scroll the strip |
| three fingers up or down | switch workspace |
| four fingers up, down | open, close the launcher |

Over a fullscreen window, three fingers sideways bring in the window beside it or the
sidebar.

## Sidebar

`Super+B` collapses it to a strip of icons.

![The sidebar as a strip of icons](screenshots/collapsed.png)

In the workspace card, click an icon to go to that window, or drag it to another
workspace. Rest the pointer on it for a preview.

A card also appears while an app records your screen, microphone or camera. It can stop
the recording and mute the microphone.

### Today

![The calendar, events and notifications](screenshots/today.png)

`Super+N`, or a click on the clock, opens the calendar with the events of the day, your
world clocks, the weather and your notifications. **Focus** keeps notifications quiet
until the time you choose.

### Control Center

![Tiles for Wi-Fi, power and Focus, over a brightness slider](screenshots/control-center.png)

`Super+I` opens Wi-Fi, Bluetooth, sound, brightness and power. The arrow on a tile opens
its page.

## Launcher

![The launcher with results for "cal"](screenshots/launcher.png)

Tap `Super`, push the pointer into the top left corner, or start typing on an empty
workspace.

| Type | To |
|---|---|
| `calc` | open an app, window, file, setting or page you visit often |
| `2^10`, `5 km in miles`, `100 usd to cad` | calculate and convert |
| `time in tokyo`, `days until dec 25` | work with times and dates |
| `close window`, `move to workspace 2` | act on the window you were in |
| `quit firefox`, `kill steam` | end an app |
| `wifi off`, `dark mode`, `volume 40`, `brightness 60` | change a setting |
| `timer 10m tea` | start a timer |
| `!gh kelpshell`, `!w kelp` | search GitHub, Wikipedia and other sites |
| `:smile` | find an emoji |
| `v kayak` | search the clipboard history |
| `>gnome-text-editor` | run a command |

`Enter` opens the result, or copies an answer. `Ctrl+Enter` opens a new window of an app
that already runs.

The launcher puts what you choose often first.

## Clipboard and emoji

![The clipboard history](screenshots/clipboard.png)

| Key | Does |
|---|---|
| `Super+V` | show what you copied |
| `Super+.` | show emoji, emoticons and symbols |
| `Tab` | go to the next page |
| `Enter` | paste |
| `Delete` | remove the entry |

The history keeps the last 25 texts and pictures until you log out. It leaves out what a
password manager marks as a password.

![The emoji page](screenshots/emoji.png)

## Downloads

![The pile of downloads, spread out](screenshots/downloads.png)

The newest downloads lie in a pile in the sidebar. Rest the pointer on it to spread it
out. Then:

- Click a file to open it.
- Drag a file into a window.
- Right-click a file to show it in its folder.
- Click the folder for the ten newest files.

![The newest downloads beside the sidebar](screenshots/downloads-fan.png)

## Screen

| Key | Does |
|---|---|
| <kbd>Super</kbd>+<kbd>`</kbd> | show or hide the drop-down terminal |
| `Super+Shift+X` | copy the text in an area |
| `Super+Shift+C` | copy the colour of a pixel |
| `Print` | take a screenshot, or record a screen, area or window |

### Copy a colour

![The magnifier beside the pointer, with the colour under it](screenshots/colour.png)

The magnifier stays beside the pointer. The arrow keys move the pointer by one pixel, and
the scroll wheel zooms. `Enter` or a click copies the colour, and a notification shows it.

### Record or share

While your screen is recorded or shared, its edges glow: red for a recording, purple for
sharing. The glow is not in the recording.

## Lock screen

![The lock screen with the clock and the music that plays](screenshots/lock.png)

Closing the lid locks the laptop when no other display is connected.

## AirPods

Kelpshell shows the battery of AirPods and Beats, and changes their listening mode. Taking
a bud out pauses your music.

AirPods also move between this computer, your iPhone and your Mac: the device that starts
playing gets them.

## Settings

```sh
gnome-extensions prefs kelpshell@aicheye
```

![The settings window](screenshots/settings.png)

Everything in this window is also in `~/.config/kelpshell/config.jsonc`, which applies when
you save it. For example:

```jsonc
{
  "layout": {
    "gap": 12,
    "float": ["pavucontrol"]              // never tile this app
  },
  "windows": {
    "rules": [
      {"match": "slack", "workspace": 2, "width": 0.33}
    ]
  },
  "keybindings": {
    "terminal": ["<Super>Return", "<Super>x"],
    "center-column": []                   // no key
  }
}
```

[config.example.jsonc](../config.example.jsonc) lists every option with its default.

If a value is not valid, a notification says so and Kelpshell uses the nearest number or
the default.

## Other programs

Kelpshell works without these. Each one adds something:

| Program | Adds |
|---|---|
| `gcc`, `pkg-config` and the GLib headers | smoother drawing and scrolling, and the glow around a recording. On GNOME 49 and before, also the smallest width of a window; on 47 and before, new windows that open at their final size |
| `tesseract` | copying text from the screen |
| `ddcutil` | the brightness of external monitors |
| `python3` | your Firefox history in the launcher |
| GStreamer with its PipeWire plugin | recording a window |

For the first row, install the packages and run `./install.sh` again:

| System | Command |
|---|---|
| Fedora | `sudo dnf install gcc glib2-devel` |
| Ubuntu | `sudo apt install gcc pkg-config libglib2.0-dev` |

## Troubleshooting

| Problem | Do this |
|---|---|
| `gnome-extensions enable` does not find Kelpshell | log out and back in |
| windows jump around | turn off your other tiling extensions |
| drawing is less smooth after an upgrade of GNOME | run `./install.sh` again, then log out and back in |
| an app should not tile | press `Super+T`, or add it to `layout.float` |
| a headset sounds bad in calls | run `./install.sh --a2dp-only`; the headset's own microphone is then never used |
| something else | look for errors with `journalctl --user -b -g kelpshell` |

When you turn Kelpshell off, GNOME's own keys and settings come back.

<details>
<summary>What goes online</summary>

Kelpshell has no telemetry. It goes online by itself in three cases:

| When | To |
|---|---|
| you type a conversion between currencies | open.er-api.com, for the exchange rates |
| a player gives its cover as a web address | that address |
| every day, after `./install.sh --auto-update` | github.com, for a new release |

The launcher reads your Firefox history on this computer and sends it nowhere.
`launcher.browserHistory` turns that off.

</details>

<details>
<summary>Where Kelpshell keeps its data</summary>

| What | Where |
|---|---|
| settings | `~/.config/kelpshell/config.jsonc` |
| widths, the last session, what you choose in the launcher | `~/.local/state/kelpshell` |
| exchange rates | `~/.cache/kelpshell` |
| the release that `./install.sh --auto-update` runs | `~/.local/share/kelpshell/release` |
| clipboard history | in memory only |

</details>

To work on Kelpshell itself, see [Develop](../README.md#develop).
