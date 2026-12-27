// SPDX-License-Identifier: GPL-3.0-or-later

// Every option with its default, and how the text of the config file is read.
//
// The shell (lib/config.js) and the settings window (prefs.js), which is a
// process of its own, both load this file, so it imports nothing.

export const DEFAULTS = {
    sidebar: {
        width: 164,           // px, expanded card width
        collapsedWidth: 52,   // px, collapsed card width
        margin: 8,            // px between screen edge and cards
        gap: 8,               // px between cards, as between windows
        collapsed: false,
        previewDelay: 350,    // ms hover before a window thumbnail shows
        notifications: 3,     // rows shown in the notification card
        system: false,        // processor, memory, disk and network meters
        downloads: true,      // the pile of the newest files in the downloads folder
        downloadsDir: '',     // empty: XDG_DOWNLOAD_DIR
        // Icons that fill the status row up to four places, in this order:
        // 'powerMode', 'bluetooth', 'nightLight'.
        statusFill: ['powerMode', 'bluetooth'],
    },
    layout: {
        gap: 8,
        presetWidths: [0.33333, 0.5, 0.66667],
        defaultWidth: 0.5,
        rememberWidths: true, // a new window opens at the width last set for its app
        restoreSession: false, // true: at a login the apps of the last session open in their columns
        centerSingleColumn: true,
        centerColumns: true,  // columns narrower than the view together sit in the middle
        centerFocusedColumn: 'never',   // 'never' | 'always'
        verticalWorkspaces: true,
        scrollSecondary: true,    // true: a secondary monitor scrolls like the primary; false: it fits its columns
        float: [],            // substrings of an app's name, wm_class or title that never tile
        above: ['1password'], // substrings of an app's name or wm_class whose windows off the strip stay over the other windows
    },
    focusRing: {
        enabled: true,
        width: 2,
        radius: 15,       // corner radius of the windows the ring surrounds
        color: 'rgba(255,255,255,0.55)',
        colorLight: 'rgba(0,0,0,0.4)',   // the same in the light style
    },
    windows: {
        clipCorners: true,    // cut every window's corners to focusRing.radius
        outline: true,        // a one pixel outline on every window, light in the dark style and dark in the light one
        unfocusedScale: 0.99, // a tiled window without focus is drawn this much smaller; 1 turns it off
        // Wayland windows whose frame the shell replaces, by wm_class
        // substring. top, right, bottom, left: the thickness in px of the
        // frame the client draws, cut off when the client cannot be told
        // to leave it out. titlebar: draw a title bar. See lib/crop.js.
        crop: [{match: 'spotify', top: 26, right: 5, bottom: 5, left: 5, titlebar: true}],
        // How the windows of an app open, by a substring of its name, wm_class
        // or title: {match: 'slack', workspace: 2, width: 0.33, float: false}.
        // The first rule that matches a window counts.
        rules: [],
    },
    dropdown: {
        command: '',          // what drops down; empty: the terminal
        width: 0.6,           // share of the monitor's view
        height: 0.6,
    },
    copyText: {
        languages: '',        // tesseract's names, joined with +: 'eng+fra'; empty: the session's
    },
    animation: {
        stiffness: 800,       // spring stiffness; omega = sqrt(stiffness)
        damping: 1.0,         // 1 = critically damped, below 1 overshoots
    },
    theme: {
        tint: '#16181d',      // colour the blurred wallpaper is mixed toward, dark style
        tintLight: '#e8eaee', // the same in the light style
        opacity: 0.95,        // of the cards: 1 = opaque
        tintStrength: 0.72,   // 0 = raw blurred wallpaper, 1 = flat tint
        saturation: 1.6,      // wallpaper colour boost before tinting
        blur: 6,              // number of half-resolution blur passes
        liveBlur: true,       // the sidebar's cards blur the windows under them; false: windows are only darkened under the sidebar
        liveBlurTint: 0.7,    // how far the blurred windows are mixed toward the tint; 1 = no blur to see
        shade: 0.35,          // how far windows under the sidebar are darkened towards black at the edge of the monitor, less under a sidebar narrower than 200 px; 0 = off, 1 = black
        shadeRamp: 0.1,       // where the blur starts to lessen, as a share of the width under the sidebar
        lockTint: 0.15,       // how far the lock screen's wallpaper is mixed toward the tint; 0 = the blurred wallpaper as it is
    },
    launcher: {
        width: 640,
        maxResults: 8,        // apps, windows and actions; other rows come after these
        searchProviders: true,  // files, settings and the rest of Settings > Search
        browserHistory: true,   // the pages Firefox ranks highest, read from its profile on this computer
        hotCorner: true,      // the pointer pushed into the top left corner opens it
        typeToOpen: true,     // a letter or a digit typed on a monitor with no window opens it
        webSearch: 'https://www.google.com/search?q=%s',  // %s is the query; '' turns it off
        bangs: {},            // more "!name terms" searches, name -> address with %s, or {name, url}
        swipeLog: false,      // a line in the journal for each step of a four-finger swipe
    },
    scroll: {
        speed: 1,             // touchpad scroll distance, as a factor on what the touchpad reports
        likeFirefox: true,    // every window scrolls as far, and goes on as long, as Firefox
        // Windows whose toolkit is not found by itself, by wm_class substring:
        // {match: 'name', toolkit: 'firefox' | 'gtk4' | 'chromium' | 'code' | 'none'}.
        apps: [],
        log: false,           // write what the touchpad sent and what the windows were sent to ~/.cache/kelpshell/scroll-log.json
    },
    clipboard: {
        size: 25,             // entries kept
        forgetAfter: 0,       // minutes an entry is kept after it was copied; 0 = until the logout
        paste: true,          // paste the chosen entry into the focused window; false: only copy it
    },
    notifications: {
        bannerPosition: 'sidebar', // 'sidebar' | 'left' | 'center' | 'right'
    },
    powerSaver: {
        liveBlur: false,      // in the power saver profile the cards keep blurring the windows under them (theme.liveBlur)
        animationTime: 0.6,   // in the power saver profile animations take this share of their time; 1 = as long as always
    },
    privacy: {
        marks: true,          // a glow on a monitor, a line around an area and an outline on a window that is recorded or shared
    },
    lock: {
        onLidClose: true,     // closing the lid locks at once when the laptop's panel is the only display, also when no suspend follows
    },
    sound: {
        pauseOnOutputChange: true,  // another output device pauses the media players
        presetPerOutput: true,      // and loads the EasyEffects preset last used with it
    },
    airpods: {
        earDetection: true,   // taking a bud out, or AirPods Max off, pauses the media players; putting it back plays them
        switchOutput: true,   // AirPods that are put in become the output device
        conversationVolume: 0.3,  // share of the volume while Conversation Awareness hears the wearer speak
        popup: true,          // a card with the battery levels next to the sidebar when AirPods connect, and when their case opens nearby
        switching: true,      // share the AirPods with the user's iPhone and Mac: the device that starts playing gets them, as between Apple devices
        caseOpen: true,       // AirPods whose case opens nearby show their card, and connect once a bud is out when no other device uses them; an LE scan runs while none is connected
        maxColor: '',         // the colour of AirPods Max in their picture: 'midnight', 'starlight', 'blue', 'purple', 'orange' (AirPods Max 2 also 'red'); Lightning ones: 'spacegray', 'silver', 'skyblue', 'pink', 'green'
        color: '',            // the colour of Beats in their picture, one of the model's in lib/airpods.js ('black', 'ivory', 'sand', ...); empty: the first
    },
    commands: {
        terminal: '',         // empty: first of ptyxis, kgx, gnome-terminal, ...
        files: '',            // empty: the default file manager
    },
    gestures: {
        swipeScroll: true,    // three-finger horizontal swipe scrolls the strip
        launcherSwipe: true,  // four-finger swipe up opens the launcher, down closes it
        sensitivity: 1,       // 1: a swipe of 1200 touchpad units scrolls one view width
    },
    keybindings: {
        'focus-left': ['<Super>a', '<Super>Left'],
        'focus-right': ['<Super>d', '<Super>Right'],
        'focus-up': ['<Super>w', '<Super>Up'],
        'focus-down': ['<Super>s', '<Super>Down'],
        'focus-first': ['<Super>Home'],
        'focus-last': ['<Super>End'],
        'move-left': ['<Super><Control>a', '<Super><Control>Left'],
        'move-right': ['<Super><Control>d', '<Super><Control>Right'],
        'move-up': ['<Super><Control>w', '<Super><Control>Up'],
        'move-down': ['<Super><Control>s', '<Super><Control>Down'],
        'move-first': ['<Super><Control>Home'],
        'move-last': ['<Super><Control>End'],
        'consume-or-expel-left': ['<Super>bracketleft'],
        'consume-or-expel-right': ['<Super>bracketright'],
        'cycle-width': ['<Super>r'],
        'width-decrease': ['<Super>minus'],
        'width-increase': ['<Super>equal'],
        'height-decrease': ['<Super><Shift>minus'],
        'height-increase': ['<Super><Shift>equal'],
        'maximize-column': ['<Super>f'],
        'fullscreen': ['<Super><Shift>f'],
        'center-column': ['<Super>c'],
        // The window in focus to a side of the screen, or to its middle.
        'align-left': ['<Super><Shift>a'],
        'align-right': ['<Super><Shift>d'],
        'align-center': [],
        'minimize-window': ['<Super><Shift>s'],
        // The window minimized last on the workspace in view.
        'unminimize-window': ['<Super><Shift>w'],
        'toggle-float': ['<Super>t'],
        'close-window': ['<Super>q'],
        'blank-screen': [],
        'reopen-closed': ['<Super><Shift>t'],
        'workspace-up': ['<Super>Page_Up'],
        'workspace-down': ['<Super>Page_Down'],
        'move-to-workspace-up': ['<Super><Control>Page_Up'],
        'move-to-workspace-down': ['<Super><Control>Page_Down'],
        'workspace-1': ['<Super>1'],
        'workspace-2': ['<Super>2'],
        'workspace-3': ['<Super>3'],
        'workspace-4': ['<Super>4'],
        'workspace-5': ['<Super>5'],
        'workspace-6': ['<Super>6'],
        'workspace-7': ['<Super>7'],
        'workspace-8': ['<Super>8'],
        'workspace-9': ['<Super>9'],
        'move-to-workspace-1': ['<Super><Control>1'],
        'move-to-workspace-2': ['<Super><Control>2'],
        'move-to-workspace-3': ['<Super><Control>3'],
        'move-to-workspace-4': ['<Super><Control>4'],
        'move-to-workspace-5': ['<Super><Control>5'],
        'move-to-workspace-6': ['<Super><Control>6'],
        'move-to-workspace-7': ['<Super><Control>7'],
        'move-to-workspace-8': ['<Super><Control>8'],
        'move-to-workspace-9': ['<Super><Control>9'],
        'launcher': [],      // tapping Super alone opens it
        'overview': ['<Super>space', '<Super>o'],
        'clipboard': ['<Super>v'],
        'emoji': ['<Super>period'],
        'terminal': ['<Super>Return'],
        'files': ['<Super>e'],
        'drop-down': ['<Super>grave'],
        'copy-text': ['<Super><Shift>x'],
        'pick-colour': ['<Super><Shift>c'],
        'toggle-sidebar': ['<Super>b'],
        'control-center': ['<Super>i'],
        'today': ['<Super>n'],
        'shortcuts': ['<Super>slash'],
    },
};

/** Remove // and block comments and trailing commas, leaving strings intact. */
export function stripJsonc(text) {
    let out = '';
    let comma = -1;   // the place in out of a comma with only blanks after it, or -1
    let i = 0;
    const n = text.length;
    while (i < n) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (j < n && text[j] !== '"') {
                if (text[j] === '\\')
                    j++;
                j++;
            }
            out += text.slice(i, j + 1);
            comma = -1;
            i = j + 1;
        } else if (c === '/' && text[i + 1] === '/') {
            while (i < n && text[i] !== '\n')
                i++;
        } else if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? n : end + 2;
        } else {
            if (c === ',')
                comma = out.length;
            else if ((c === '}' || c === ']') && comma >= 0)
                out = out.slice(0, comma) + out.slice(comma + 1);
            if (c !== ',' && !/\s/.test(c))
                comma = -1;
            out += c;
            i++;
        }
    }
    return out;
}

/** The object in the text of a config file. An empty file, or one of comments only, is {}. */
export function parseConfig(text) {
    const json = stripJsonc(text).trim();
    const user = json ? JSON.parse(json) : {};
    if (!isPlainObject(user))
        throw new SyntaxError('The file is not an object');
    return user;
}

export function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The values of `over` on those of `base`. One of another type is left out. */
export function merge(base, over) {
    const result = {};
    for (const key of Object.keys(base)) {
        const b = base[key];
        const o = over?.[key];
        if (o === undefined)
            result[key] = isPlainObject(b) ? merge(b, {}) : b;
        else if (isPlainObject(b) && isPlainObject(o))
            result[key] = merge(b, o);
        else if (!isPlainObject(b) && o !== null && typeof o === typeof b && Array.isArray(o) === Array.isArray(b))
            result[key] = o;
        else
            result[key] = isPlainObject(b) ? merge(b, {}) : b;
    }
    // Keys the defaults do not list are kept only for free-form maps.
    if (isPlainObject(over)) {
        for (const key of Object.keys(over)) {
            if (!(key in base))
                result[key] = over[key];
        }
    }
    return result;
}
