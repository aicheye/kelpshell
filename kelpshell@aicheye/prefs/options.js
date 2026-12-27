// SPDX-License-Identifier: GPL-3.0-or-later

// What the settings window shows: every option of lib/defaults.js, with its
// name and the kind of row it has (prefs/rows.js). dev/options-check.js
// fails for an option that is missing here.
//
// A row is [path, title, type, more]. The types:
//   bool
//   number   min, max, step, digits
//   choice   choices: [value, label] pairs
//   color    alpha: whether it can be transparent
//   text     check: whether a text is valid
//   keys     a list of shortcuts
//   list     of: the type of its items, or fields: the rows of each item,
//            which is an object known by its "match"
//   bangs    launcher.bangs, a map

const share = more => ({min: 0, max: 1, step: 0.05, digits: 2, ...more});
const px = (min, max) => ({min, max, step: 1, digits: 0, subtitle: 'Pixels'});
const isShare = value => value > 0 && value <= 1;
const isAddress = text => text === '' || text.includes('%s');

const toShortcut = ([name, title, subtitle]) => [`keybindings.${name}`, title, 'keys', {subtitle}];
const nine = (name, title) => Array.from({length: 9}, (_v, i) => [`${name}-${i + 1}`, `${title} ${i + 1}`]);

export const PAGES = [
    {
        title: 'Sidebar', icon: 'sidebar-show-symbolic', groups: [
            {
                title: 'Sidebar', rows: [
                    ['sidebar.collapsed', 'Collapsed', 'bool', {subtitle: 'Start as a strip of icons'}],
                    ['sidebar.width', 'Width', 'number', px(80, 600)],
                    ['sidebar.collapsedWidth', 'Collapsed width', 'number', px(32, 200)],
                    ['sidebar.margin', 'Margin', 'number', {...px(0, 64), subtitle: 'Pixels between the screen edge and the cards'}],
                    ['sidebar.gap', 'Gap', 'number', {...px(0, 64), subtitle: 'Pixels between cards'}],
                    ['sidebar.previewDelay', 'Preview delay', 'number', {
                        min: 0, max: 5000, step: 50, digits: 0,
                        subtitle: 'Milliseconds of hover before a window thumbnail shows',
                    }],
                ],
            },
            {
                title: 'Cards', rows: [
                    ['sidebar.notifications', 'Notifications', 'number', {
                        min: 0, max: 20, step: 1, digits: 0, subtitle: 'Rows shown in the notification card',
                    }],
                    ['sidebar.system', 'System meters', 'bool', {subtitle: 'Processor, memory, disk and network'}],
                    ['sidebar.downloads', 'Downloads', 'bool', {subtitle: 'The pile of the newest files'}],
                    ['sidebar.downloadsDir', 'Downloads folder (empty: the default one)', 'text'],
                    ['sidebar.statusFill', 'Status icons', 'list', {
                        subtitle: 'Fill the status row up to four places, in this order',
                        of: ['choice', {
                            choices: [
                                ['powerMode', 'Power mode'],
                                ['bluetooth', 'Bluetooth'],
                                ['nightLight', 'Night light'],
                            ],
                        }],
                    }],
                ],
            },
        ],
    },
    {
        title: 'Windows', icon: 'focus-windows-symbolic', groups: [
            {
                title: 'Layout', rows: [
                    ['layout.gap', 'Gap', 'number', {...px(0, 100), subtitle: 'Pixels between windows and around the strip'}],
                    ['layout.defaultWidth', 'Default width', 'number', share({min: 0.1, subtitle: 'Of a new column, as a share of the view'})],
                    ['layout.presetWidths', 'Width steps', 'list', {
                        subtitle: 'What the cycle width shortcut goes through, as shares of the view',
                        of: ['text', {numeric: true, check: isShare}],
                        add: 'Add a width, from 0 to 1',
                    }],
                    ['layout.rememberWidths', 'Remember widths', 'bool', {subtitle: 'A new window opens at the width last set for its app'}],
                    ['layout.restoreSession', 'Restore the session', 'bool', {subtitle: 'At a login, the apps of the last session open in their columns'}],
                    ['layout.centerSingleColumn', 'Centre a lone column', 'bool'],
                    ['layout.centerColumns', 'Centre columns', 'bool', {subtitle: 'While they are narrower than the screen together'}],
                    ['layout.centerFocusedColumn', 'Centre the focused column', 'choice', {choices: [['never', 'Never'], ['always', 'Always']]}],
                    ['layout.verticalWorkspaces', 'Vertical workspaces', 'bool', {subtitle: 'Workspaces slide up and down'}],
                    ['layout.scrollSecondary', 'Scroll secondary monitors', 'bool', {subtitle: 'Off: their columns share the width and nothing scrolls'}],
                ],
            },
            {
                title: 'Apps', rows: [
                    ['layout.float', 'Never tile', 'list', {
                        subtitle: 'Parts of an app’s name, window class or title',
                        of: ['text'], add: 'Add an app',
                    }],
                    ['layout.above', 'Keep above', 'list', {
                        subtitle: 'Windows of these apps that are not in a column stay over the others',
                        of: ['text'], add: 'Add an app',
                    }],
                    ['windows.rules', 'Window rules', 'list', {
                        subtitle: 'How the windows of an app open. The first rule that matches counts',
                        add: 'Add an app, by its name, window class or title',
                        fields: [
                            ['match', 'App', 'text'],
                            ['workspace', 'Workspace (empty: any)', 'text', {
                                numeric: true, optional: true, check: v => Number.isInteger(v) && v >= 1,
                            }],
                            ['width', 'Width, from 0 to 1 (empty: the usual)', 'text', {numeric: true, optional: true, check: isShare}],
                            ['float', 'Tiling', 'choice', {choices: [[undefined, 'As usual'], [true, 'Never tile'], [false, 'Always tile']]}],
                        ],
                    }],
                    ['windows.crop', 'Replaced frames', 'list', {
                        subtitle: 'Wayland apps that draw a frame of their own, and its thickness in pixels',
                        add: 'Add a window class',
                        fields: [
                            ['match', 'Window class', 'text'],
                            ['titlebar', 'Draw a title bar', 'bool'],
                            ['top', 'Top', 'number', px(0, 200)],
                            ['right', 'Right', 'number', px(0, 200)],
                            ['bottom', 'Bottom', 'number', px(0, 200)],
                            ['left', 'Left', 'number', px(0, 200)],
                        ],
                    }],
                ],
            },
        ],
    },
    {
        title: 'Appearance', icon: 'applications-graphics-symbolic', groups: [
            {
                title: 'Windows', rows: [
                    ['windows.clipCorners', 'Round corners', 'bool', {subtitle: 'Cut every window’s corners to the corner radius'}],
                    ['focusRing.radius', 'Corner radius', 'number', px(0, 64)],
                    ['windows.outline', 'Outline', 'bool', {subtitle: 'A one pixel line around every window'}],
                    ['windows.unfocusedScale', 'Unfocused scale', 'number', {
                        min: 0.5, max: 1, step: 0.01, digits: 2,
                        subtitle: 'Size a tiled window without focus is drawn at. 1 turns it off',
                    }],
                ],
            },
            {
                title: 'Focus ring', rows: [
                    ['focusRing.enabled', 'Focus ring', 'bool'],
                    ['focusRing.width', 'Width', 'number', px(0, 20)],
                    ['focusRing.color', 'Colour, dark style', 'color', {alpha: true}],
                    ['focusRing.colorLight', 'Colour, light style', 'color', {alpha: true}],
                ],
            },
            {
                title: 'Cards', rows: [
                    ['theme.tint', 'Tint, dark style', 'color'],
                    ['theme.tintLight', 'Tint, light style', 'color'],
                    ['theme.tintStrength', 'Tint strength', 'number', share({subtitle: '0: the blurred wallpaper. 1: a flat tint'})],
                    ['theme.opacity', 'Opacity', 'number', share()],
                    ['theme.saturation', 'Saturation', 'number', {
                        min: 0, max: 4, step: 0.1, digits: 1, subtitle: 'Of the wallpaper, before the tint',
                    }],
                    ['theme.blur', 'Blur', 'number', {min: 0, max: 6, step: 1, digits: 0}],
                    ['theme.liveBlur', 'Live blur', 'bool', {subtitle: 'Blur the windows under the sidebar'}],
                    ['theme.liveBlurTint', 'Live blur tint', 'number', share({subtitle: '1: no blur to see'})],
                    ['theme.shade', 'Shade', 'number', share({subtitle: 'How far windows under the sidebar are darkened'})],
                    ['theme.shadeRamp', 'Shade ramp', 'number', {
                        min: 0, max: 0.999, step: 0.05, digits: 2,
                        subtitle: 'Where the blur starts to lessen, as a share of the width under the sidebar',
                    }],
                    ['theme.lockTint', 'Lock screen tint', 'number', share()],
                ],
            },
            {
                title: 'Animation', rows: [
                    ['animation.stiffness', 'Stiffness', 'number', {
                        min: 1, max: 5000, step: 50, digits: 0, subtitle: 'Higher is faster',
                    }],
                    ['animation.damping', 'Damping', 'number', {
                        min: 0.2, max: 3, step: 0.05, digits: 2, subtitle: 'Below 1 bounces',
                    }],
                ],
            },
            {
                title: 'Power saver', rows: [
                    ['powerSaver.liveBlur', 'Live blur', 'bool', {subtitle: 'Keep it on in the power saver profile'}],
                    ['powerSaver.animationTime', 'Animation time', 'number', share({
                        min: 0.1, subtitle: 'Share of their time animations take in the power saver profile',
                    })],
                ],
            },
        ],
    },
    {
        title: 'Tools', icon: 'system-search-symbolic', groups: [
            {
                title: 'Launcher', rows: [
                    ['launcher.width', 'Width', 'number', px(300, 2000)],
                    ['launcher.maxResults', 'Results', 'number', {
                        min: 1, max: 30, step: 1, digits: 0, subtitle: 'Most apps, windows and actions shown',
                    }],
                    ['launcher.searchProviders', 'Search providers', 'bool', {subtitle: 'Files, settings and the rest of Settings > Search'}],
                    ['launcher.browserHistory', 'Browser history', 'bool', {subtitle: 'The pages Firefox ranks highest, read on this computer'}],
                    ['launcher.hotCorner', 'Hot corner', 'bool', {subtitle: 'The pointer in the top left corner opens the launcher'}],
                    ['launcher.typeToOpen', 'Type to open', 'bool', {subtitle: 'A letter typed on a monitor with no window opens it'}],
                    ['launcher.webSearch', 'Web search address, %s is the query (empty: off)', 'text', {check: isAddress}],
                    ['launcher.bangs', 'Bangs', 'bangs', {subtitle: 'More searches for “!name terms”'}],
                    ['launcher.swipeLog', 'Log swipes', 'bool', {subtitle: 'A line in the journal for each step of a four-finger swipe'}],
                ],
            },
            {
                title: 'Clipboard', rows: [
                    ['clipboard.size', 'Entries kept', 'number', {min: 1, max: 200, step: 1, digits: 0}],
                    ['clipboard.forgetAfter', 'Forget entries after', 'number', {min: 0, max: 1440, step: 5, digits: 0, subtitle: 'In minutes. 0: when you log out'}],
                    ['clipboard.paste', 'Paste the chosen entry', 'bool', {subtitle: 'Off: only copy it'}],
                ],
            },
            {
                title: 'Drop-down window', rows: [
                    ['dropdown.command', 'Command (empty: the terminal)', 'text'],
                    ['dropdown.width', 'Width', 'number', share({min: 0.2, subtitle: 'Share of the view'})],
                    ['dropdown.height', 'Height', 'number', share({min: 0.2, subtitle: 'Share of the view'})],
                ],
            },
            {
                title: 'Commands', rows: [
                    ['commands.terminal', 'Terminal (empty: the first one installed)', 'text'],
                    ['commands.files', 'Files (empty: the default file manager)', 'text'],
                    ['copyText.languages', 'Languages of copied text, as eng+fra (empty: those of GNOME)', 'text'],
                ],
            },
        ],
    },
    {
        title: 'System', icon: 'preferences-system-symbolic', groups: [
            {
                title: 'Scrolling and gestures', rows: [
                    ['scroll.speed', 'Scroll speed', 'number', {
                        min: 0.05, max: 10, step: 0.05, digits: 2, subtitle: 'Factor on what the touchpad reports',
                    }],
                    ['scroll.likeFirefox', 'Scroll like Firefox', 'bool', {subtitle: 'Every window scrolls as far, and goes on as long'}],
                    ['scroll.apps', 'Toolkits', 'list', {
                        subtitle: 'For windows whose toolkit is not recognized',
                        add: 'Add a window class',
                        fields: [
                            ['match', 'Window class', 'text'],
                            ['toolkit', 'Toolkit', 'choice', {
                                choices: [
                                    ['none', 'None'],
                                    ['firefox', 'Firefox'],
                                    ['gtk4', 'GTK 4'],
                                    ['chromium', 'Chromium'],
                                    ['code', 'Visual Studio Code'],
                                ],
                            }],
                        ],
                        initial: {toolkit: 'none'},
                    }],
                    ['scroll.log', 'Log scrolls', 'bool', {subtitle: 'To ~/.cache/kelpshell/scroll-log.json'}],
                    ['gestures.swipeScroll', 'Swipe to scroll', 'bool', {subtitle: 'Three fingers sideways scroll the strip'}],
                    ['gestures.launcherSwipe', 'Swipe to the launcher', 'bool', {subtitle: 'Four fingers up open it, down close it'}],
                    ['gestures.sensitivity', 'Swipe sensitivity', 'number', {min: 0.1, max: 10, step: 0.1, digits: 1}],
                ],
            },
            {
                title: 'Notifications, privacy and lock', rows: [
                    ['notifications.bannerPosition', 'Banner position', 'choice', {
                        choices: [
                            ['sidebar', 'Next to the sidebar'],
                            ['left', 'Top left'],
                            ['center', 'Top centre'],
                            ['right', 'Top right'],
                        ],
                    }],
                    ['privacy.marks', 'Mark what is recorded', 'bool', {subtitle: 'On a monitor, an area or a window that is recorded or shared'}],
                    ['lock.onLidClose', 'Lock when the lid closes', 'bool', {subtitle: 'While the laptop’s panel is the only display'}],
                ],
            },
            {
                title: 'Sound', rows: [
                    ['sound.pauseOnOutputChange', 'Pause when the output changes', 'bool'],
                    ['sound.presetPerOutput', 'EasyEffects preset per output', 'bool', {subtitle: 'Load the preset last used with the device'}],
                ],
            },
            {
                title: 'AirPods', rows: [
                    ['airpods.earDetection', 'Ear detection', 'bool', {subtitle: 'Taking a bud out pauses the media players'}],
                    ['airpods.switchOutput', 'Switch the output', 'bool', {subtitle: 'AirPods that are put in become the output device'}],
                    ['airpods.conversationVolume', 'Conversation volume', 'number', share({subtitle: 'Share of the volume kept while you speak'})],
                    ['airpods.popup', 'Battery card', 'bool', {subtitle: 'When they connect, and when their case opens nearby'}],
                    ['airpods.switching', 'Share with iPhone and Mac', 'bool', {subtitle: 'The device that starts playing gets them'}],
                    ['airpods.caseOpen', 'Connect when the case opens', 'bool', {subtitle: 'Scans over Bluetooth while none is connected'}],
                    ['airpods.maxColor', 'AirPods Max colour', 'choice', {
                        choices: [
                            ['', 'Default'],
                            ['midnight', 'Midnight'],
                            ['starlight', 'Starlight'],
                            ['blue', 'Blue'],
                            ['purple', 'Purple'],
                            ['orange', 'Orange'],
                            ['red', 'Red (AirPods Max 2)'],
                            ['spacegray', 'Space grey (Lightning)'],
                            ['silver', 'Silver (Lightning)'],
                            ['skyblue', 'Sky blue (Lightning)'],
                            ['pink', 'Pink (Lightning)'],
                            ['green', 'Green (Lightning)'],
                        ],
                    }],
                    ['airpods.color', 'Beats colour, such as black or ivory (empty: the first)', 'text'],
                ],
            },
        ],
    },
    {
        title: 'Shortcuts', icon: 'input-keyboard-symbolic', groups: [
            {
                title: 'Focus', rows: [
                    ['focus-left', 'Column to the left'],
                    ['focus-right', 'Column to the right'],
                    ['focus-up', 'Window above'],
                    ['focus-down', 'Window below'],
                    ['focus-first', 'First column'],
                    ['focus-last', 'Last column'],
                ].map(toShortcut),
            },
            {
                title: 'Move', rows: [
                    ['move-left', 'Move left'],
                    ['move-right', 'Move right'],
                    ['move-up', 'Move up'],
                    ['move-down', 'Move down'],
                    ['move-first', 'Move to the start'],
                    ['move-last', 'Move to the end'],
                    ['consume-or-expel-left', 'Into or out of a stack, left'],
                    ['consume-or-expel-right', 'Into or out of a stack, right'],
                    ['center-column', 'Centre the column'],
                    ['align-left', 'To the left side of the screen'],
                    ['align-right', 'To the right side of the screen'],
                    ['align-center', 'To the middle of the screen'],
                ].map(toShortcut),
            },
            {
                title: 'Size', rows: [
                    ['cycle-width', 'Cycle width'],
                    ['width-decrease', 'Narrower'],
                    ['width-increase', 'Wider'],
                    ['height-decrease', 'Shorter'],
                    ['height-increase', 'Taller'],
                    ['maximize-column', 'Full width'],
                    ['fullscreen', 'Fullscreen'],
                ].map(toShortcut),
            },
            {
                title: 'Window', rows: [
                    ['toggle-float', 'Float or tile'],
                    ['minimize-window', 'Minimize'],
                    ['unminimize-window', 'Restore the last minimized'],
                    ['close-window', 'Close'],
                    ['reopen-closed', 'Reopen the last closed'],
                ].map(toShortcut),
            },
            {
                title: 'Open', rows: [
                    ['launcher', 'Launcher', 'Tapping Super alone always opens it'],
                    ['overview', 'Workspace overview'],
                    ['clipboard', 'Clipboard'],
                    ['emoji', 'Emoji and symbols'],
                    ['terminal', 'Terminal'],
                    ['files', 'Files'],
                    ['drop-down', 'Drop-down window'],
                    ['copy-text', 'Copy text from the screen'],
                    ['pick-colour', 'Pick a colour'],
                    ['toggle-sidebar', 'Collapse the sidebar'],
                    ['control-center', 'Control Center'],
                    ['today', 'Today'],
                    ['shortcuts', 'Shortcut sheet'],
                    ['blank-screen', 'Blank the screen'],
                ].map(toShortcut),
            },
            {
                title: 'Workspaces', rows: [
                    ['workspace-up', 'Previous workspace'],
                    ['workspace-down', 'Next workspace'],
                    ['move-to-workspace-up', 'Send window to the previous'],
                    ['move-to-workspace-down', 'Send window to the next'],
                    ...nine('workspace', 'Workspace'),
                    ...nine('move-to-workspace', 'Send window to workspace'),
                ].map(toShortcut),
            },
        ],
    },
];
