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

Your windows keep their places through a lock. To have your apps open again after a login
too, turn on **Restore the session** in the settings.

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

The microphone's slider also shows how loud you are: the orange part of its bar moves as
you speak. Kelpshell listens only while Control Center is open, and keeps none of it.

### Sound presets

Kelpshell can change the [EasyEffects](https://github.com/wwmm/easyeffects) preset with
the output: one for your speakers, another for your headphones.

1. Install `easyeffects` from your distribution. The Flatpak does not work for this.
2. Start it, and set it to start at login in its preferences.
3. Choose an output in Control Center, then load a preset for it in EasyEffects.
4. Do the same with your other outputs.

From then on, choosing an output or connecting a headset loads its preset. To turn this
off, set `sound.presetPerOutput` to `false`.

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

The launcher learns what you choose. After you open Firefox a few times with `firefox`,
`fi` and then `f` are enough. The first letters of the words find an app too, such as
`vsc` for Visual Studio Code.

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

### Pictures

Kelpshell comes without pictures of the devices, and shows an icon. To add your own:

1. Find your model in the list below, such as `airpods-pro-3.png`.
2. Save a square PNG with a transparent background under that name:

   ```sh
   mkdir -p ~/.local/share/kelpshell/airpods
   cp my-picture.png ~/.local/share/kelpshell/airpods/airpods-pro-3.png
   ```

3. Connect the AirPods or Beats again.

These are all the paths it looks at:

| Path | Format |
|---|---|
| `~/.local/share/kelpshell/airpods/NAME.png` | square PNG |
| `~/.local/share/kelpshell/airpods/NAME-turn.png` | square PNG of 100 frames, in 10 rows of 10 |
| `~/.local/share/kelpshell/airpods/symbols/kelp-airpods-symbolic.svg` | SVG icon |

<details>
<summary>Every NAME.png</summary>

| Model | File | `COLOUR` |
|---|---|---|
| AirPods 1 and 2 | `airpods-2.png` |  |
| AirPods 3 | `airpods-3.png` |  |
| AirPods 4 | `airpods-4.png` |  |
| AirPods 4 with noise cancellation | `airpods-4-anc.png` |  |
| AirPods 5 (A3531, A3532, A3533) | `airpods-5.png` |  |
| AirPods 5 (A3439, A3440, A3441) | `airpods-5-wcc.png` |  |
| AirPods Pro | `airpods-pro-1.png` |  |
| AirPods Pro 2 (Lightning) | `airpods-pro-2.png` |  |
| AirPods Pro 2 (USB-C) | `airpods-pro-2-usbc.png` |  |
| AirPods Pro 3 | `airpods-pro-3.png` |  |
| AirPods Max (Lightning) | `airpods-max-2020-COLOUR.png` | `spacegray`, `silver`, `skyblue`, `pink`, `green` |
| AirPods Max (USB-C) and Max 2 | `airpods-max-2024-COLOUR.png` | `midnight`, `starlight`, `blue`, `purple`, `orange`, `red` (Max 2) |
| Beats Flex | `beats-flex-COLOUR.png` | `black`, `yellow`, `gray`, `blue` |
| Beats Fit Pro | `beats-fit-pro.png` |  |
| Beats Studio Buds + | `beats-studio-buds-plus-COLOUR.png` | `black`, `ivory`, `transparent` |
| Beats Studio Pro | `beats-studio-pro-COLOUR.png` | `black`, `navy`, `sandstone`, `brown` |
| Powerbeats Pro 2 | `powerbeats-pro-2-COLOUR.png` | `black`, `sand`, `orange`, `purple` |
| Beats Solo 4 | `beats-solo-4-COLOUR.png` | `black`, `pink`, `blue` |
| Beats Solo Buds | `beats-solo-buds-COLOUR.png` | `black`, `purple`, `gray`, `red` |
| Powerbeats Fit | `powerbeats-fit-COLOUR.png` | `black`, `gray`, `pink`, `orange` |
| Beats 360 | `beats-360-COLOUR.png` | `black`, `cloud`, `sky`, `pink` |

`COLOUR` is `airpods.maxColor` (AirPods Max) or `airpods.color` (Beats) in
`~/.config/kelpshell/config.jsonc`, or the first one here.

</details>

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

Kelpshell works without these, and each one adds something. The installer finds the ones
you do not have and asks before it installs them.

| For | Ubuntu and Debian | Fedora | Arch |
|---|---|---|---|
| no crash of GNOME when a Bluetooth headset changes to its microphone, smoother drawing and scrolling, and the glow around a recording | `gcc` `libglib2.0-dev` | `gcc` `glib2-devel` | `gcc` `pkgconf` |
| how loud your microphone is, and AirPods that move between your devices | `pulseaudio-utils` `gjs` | `pulseaudio-utils` | comes with GNOME |
| copying text from the screen | `tesseract-ocr`, and `tesseract-ocr-fra` for French | `tesseract`, and `tesseract-langpack-fra` | `tesseract` `tesseract-data-eng`, and `tesseract-data-fra` |
| the brightness of external monitors | `ddcutil` | `ddcutil` | `ddcutil` |
| recording a window | `gstreamer1.0-tools` `gstreamer1.0-plugins-good` `gstreamer1.0-plugins-bad` | `gstreamer1-plugins-good` `gstreamer1-plugins-bad-free` `gstreamer1-plugin-openh264` | `gst-plugins-good` `gst-plugins-bad` `gst-plugin-pipewire` |

The installer picks the languages of text from those of GNOME. Without the last row's
`-bad` or `openh264` package, recordings are WebM in place of MP4.

On GNOME 49 and before, the first row also adds the smallest width of a window; on 47 and
before, new windows that open at their final size. After you install it by hand, run
the [`curl` command](../README.md#install) again.

The installer leaves these to you:

| For | Do this |
|---|---|
| copying text in a language that GNOME is not set to | install it, such as `tesseract-ocr-spa`, and set `copyText.languages` to `eng+spa` |
| a [sound preset](#sound-presets) for each speaker and headset | install `easyeffects` |
| the hotspot icon for an iPhone's Wi-Fi | install `iw` |
| your Firefox history in the launcher | install `python3`, which most systems have |

## Troubleshooting

| Problem | Do this |
|---|---|
| `gnome-extensions enable` does not find Kelpshell | log out and back in |
| windows jump around | turn off your other tiling extensions |
| drawing is less smooth after an upgrade of GNOME | run the [`curl` command](../README.md#install) again, then log out and back in |
| an app should not tile | press `Super+T`, or add it to `layout.float` |
| a headset sounds bad in calls | run the [`curl` command](../README.md#install) with `bash -s -- --a2dp-only` at its end; the headset's own microphone is then never used |
| something else | look for errors with `journalctl --user -b -g kelpshell` |

When you turn Kelpshell off, GNOME's own keys and settings come back.

<details>
<summary>What goes online</summary>

Kelpshell has no telemetry. It goes online by itself in three cases:

| When | To |
|---|---|
| you type a conversion between currencies | open.er-api.com, for the exchange rates |
| a player gives its cover as a web address | that address |
| every day, unless you installed from a clone | github.com, to see whether there is a new release |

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
| the extension | `~/.local/share/gnome-shell/extensions/kelpshell@aicheye` |
| `uninstall.sh`, and every option with its default | `~/.local/share/kelpshell` |
| your own [pictures](#pictures) | `~/.local/share/kelpshell/airpods` |
| clipboard history | in memory only |

</details>

To work on Kelpshell itself, see [CONTRIBUTING.md](../CONTRIBUTING.md).
