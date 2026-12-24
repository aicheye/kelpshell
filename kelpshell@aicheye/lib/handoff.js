// SPDX-License-Identifier: GPL-3.0-or-later

// AirPods between this computer and another device of the user: who has them
// (Owner), what is done about it (Handoff, Tipi), and which volume they get
// when they come back (PodsVolume). lib/airpods.js says how
// the switching works and tells these what the AirPods report. Nothing here
// needs the shell, see test/handoff.test.js.

import {shellClock} from './clock.js';
import {debug} from './debug.js';

// Switching, ms (EarPort's handoff.c and tipi.c, where each is explained).
// What plays here is paused only once another device has kept the AirPods
// this long. A phone takes them for a short sound of its own, a
// notification or its Spotify showing what plays here, and gives them
// back about 2 s later: with 150 ms that paused the music here each time.
export const HANDOFF_KEEP_MS = 3000;
// How long after the sound to the AirPods stopped they are taken for
// another device's, unless they say they play from here.
export const HANDOFF_LOST_MS = 1500;
// After a claim: the AirPods answered one in 130 ms.
const HANDOFF_PLAY_DELAY_MS = 150;
// AirPods that go to another device this soon after playback started here
// are taken back, at most HANDOFF_RECLAIMS times, and nothing is paused:
// a phone whose Spotify shows that it plays on this computer takes them
// for its own sound a second or two after it starts here, and pausing for
// that stopped what had just started.
const HANDOFF_SPURIOUS_MS = 5000;
const HANDOFF_RECLAIMS = 2;
export const HANDOFF_SETTLE_MS = 1500;
// A restart that did not bring the AirPods back is followed by the other
// way this long after it started.
const HANDOFF_CHECK_MS = 1200;
const TIPI_RECONNECT_FIRST_MS = 2000;
const TIPI_RECONNECT_NEXT_MS = 5000;
const TIPI_RECONNECT_TRIES = 3;
const TIPI_SWAP_WINDOW_MS = 10000;
const TIPI_AGAIN_MS = 10000;
// A claim nobody asked for (Tipi._claimIfPlaying) comes this long after the
// last claim at the earliest.
const TIPI_CLAIM_EVERY_MS = 5000;

// After AirPods that another device had play from here again, the volume
// kept here is sent back to them in place of one they send, see
// PodsVolume.back.
const VOLUME_KEEP_MS = 3000;

// In the hosts table.
const HOST_CONNECTED = 0x02;   // status
const HOST_PLAYS = 0x02;       // flags: the one they play from

function log(message) {
    debug(`AirPods: ${message}`);
}

/**
 * Whether the PipeWire output called name is the one of the device at
 * address: bluez_output.AA_BB_CC_DD_EE_FF.1, or bluez_output.AA:BB:CC:DD:EE:FF
 * where WirePlumber puts a loopback before it, as with hands-free on.
 */
export function isOutputOf(address, name) {
    return !!address && (name ?? '').toUpperCase().replace(/:/g, '_').includes(address.toUpperCase().replace(/:/g, '_'));
}

/**
 * Who has a pair of AirPods, as far as this computer knows. Every other
 * part asks this one: Handoff and Tipi below, and Pods and AirPods of
 * lib/airpods.js. What the AirPods report comes in through
 * report(), hosts() and closed() only, and the rest is worked out from it.
 */
export class Owner {
    /** left: another device had them last, as kept from before. onLeft(left): that has changed. */
    constructor(left = false, onLeft = null) {
        this._left = left;
        this._onLeft = onLeft;
        /** When they were last told that this computer plays, ms. */
        this.claimedAt = -Infinity;
        /** 'computer' or 'other': who played to them last, on this channel or one before, or null. */
        this.lastPlayed = null;
        this.opened();
    }

    /** Their control channel opened: what they said on another one is void. */
    opened() {
        /** Where they play from: 'computer', 'other', 'none', or null: not reported, or no channel. */
        this.source = null;
        /** They have played from here on this channel. */
        this.playedHere = false;
        /** They were given the volume shown here since another device played, or since the channel opened. */
        this.levelSent = false;
        this._clearHosts();
    }

    _clearHosts() {
        /** The hosts table has this computer. */
        this.listed = false;
        /** The hosts table has this computer as the one they play from. */
        this.markedHere = false;
        /** The address of the other host they are connected to, or ''. */
        this.other = '';
    }

    /** They play from source now. Returns the source before. */
    report(source) {
        const was = this.source;
        this.source = source;
        if (source === 'computer' || source === 'other')
            this.lastPlayed = source;
        if (source === 'other')
            this.levelSent = false;
        if (source === 'computer') {
            this.playedHere = true;
            this.leftForOther = false;
        }
        return was;
    }

    /** list: [{address, status, flags}]; me: this computer's address. */
    hosts(list, me) {
        this._clearHosts();
        let connected = false;
        for (const host of list) {
            if (me && host.address === me) {
                this.listed = true;
                this.markedHere = (host.flags & HOST_PLAYS) !== 0;
            } else if (host.status !== 0 && !connected) {
                this.other = host.address;
                connected = host.status === HOST_CONNECTED;
            }
        }
    }

    /** They play from this computer, by either of the two reports. */
    get playsHere() {
        return this.source === 'computer' || this.markedHere;
    }

    /** They played from this computer on this channel, and from no other device since. */
    get lastHere() {
        return this.playedHere && this.lastPlayed === 'computer';
    }

    /**
     * Another device took them from here, and nothing has played here or
     * chosen them here since: they are that device's, as AirPods stay with
     * the device they were last used with. An opened case then leaves them
     * to it (AirPods._maybeConnect).
     */
    get leftForOther() {
        return this._left;
    }

    set leftForOther(left) {
        if (left === this._left)
            return;
        this._left = left;
        this._onLeft?.(left);
    }
}

/**
 * Pause and play again around another device having the AirPods
 * (EarPort's handoff.c). callbacks: pause(), resume(), restart(how),
 * hold(on), kept(), called when another device has kept them, and reclaim().
 */
export class Handoff {
    constructor(owner, callbacks, clock = shellClock) {
        this._owner = owner;
        this._cb = callbacks;
        this._clock = clock;
        this._timers = {};
        // The sound to them stopped and nothing has played to them since:
        // their output stays broken until it is started again, also after
        // their channel closed and opened.
        this._lostSound = false;
        this._call = false;
        this._paused = false;
        this._triedAgain = false;
        this._how = 'streams';
        this._startedAt = 0;    // ms: playback last started here
        this._reclaims = 0;     // times taken back since then
    }

    _cancel(name) {
        this._timers[name]?.();
        this._timers[name] = null;
    }

    _after(name, ms, fn) {
        this._cancel(name);
        this._timers[name] = this._clock.after(ms, () => {
            this._timers[name] = null;
            fn();
        });
    }

    destroy() {
        for (const name of Object.keys(this._timers))
            this._cancel(name);
    }

    _restartIn(ms, how = 'output') {
        this._cancel('check');
        this._how = how;
        this._after('restart', ms, () => {
            this._triedAgain = false;
            this._cb.restart(this._how);
            this._after('check', HANDOFF_CHECK_MS, () => this._check());
        });
    }

    _check() {
        // AirPods that report no source give no sign the sound came back:
        // one restart is enough.
        if (this._owner.source === 'computer' || this._triedAgain || this._owner.source === null)
            return;
        // The AirPods did not come back: once more, with the streams.
        this._triedAgain = true;
        this._cb.restart('streams');
        this._after('check', HANDOFF_CHECK_MS, () => this._check());
    }

    /** The owner has a new source, or the same one again; was: the one before. */
    sourceChanged(was, call) {
        const {source} = this._owner;
        // A ringing iPhone may start as media: a call until they are let go.
        if (call && source === 'other' && !this._call)
            this._call = true;
        if (source === was)
            return;
        const wasHere = was === 'computer';

        if (source === 'other' && !call && this._startedAt &&
            this._clock.now() - this._startedAt < HANDOFF_SPURIOUS_MS &&
            this._reclaims < HANDOFF_RECLAIMS) {
            this._reclaims++;
            log('another device took the AirPods as playback started here: taking them back');
            this._cb.reclaim();
            return;
        }
        if (source === 'other') {
            this._cancel('restart');
            this._cancel('resume');
            this._cancel('check');
            if (this._paused)
                this._call ||= call;
            else
                this._call = call;
            if (!this._timers.keep) {
                this._after('keep', HANDOFF_KEEP_MS, () => {
                    if (this._paused)
                        return;
                    log('another device kept the AirPods: pausing here');
                    this._paused = true;
                    this._cb.pause();
                    this._cb.hold(true);
                    this._cb.kept(wasHere);
                });
            }
        } else if (source === 'none') {
            if (this._timers.keep) {
                // Only for a moment: what was playing here plays again.
                this._cancel('keep');
                this._restartIn(HANDOFF_SETTLE_MS);
            } else if (this._paused && this._call) {
                // A call on the other device ended: back here, as on a Mac.
                // Not after media there: a pause between two tracks on the
                // iPhone is no end of it.
                this._after('resume', HANDOFF_SETTLE_MS, () => {
                    log('the call on the other device ended: playing again here');
                    this._paused = false;
                    this._cb.hold(false);
                    this._cb.resume();
                    this._restartIn(HANDOFF_PLAY_DELAY_MS);
                });
            }
        } else {
            // Back here, or the channel closed.
            for (const name of Object.keys(this._timers))
                this._cancel(name);
            this._cb.hold(false);
            if (source === 'computer')
                this._lostSound = false;
            this._call = false;
            this._paused = false;
        }
    }

    /**
     * The sound to the AirPods stopped while players here played, and the
     * AirPods said nothing of another device: one took them all the same.
     */
    transportLost() {
        if (this._paused || this._owner.source === 'other')
            return;
        // The sound stops for a moment also when the AirPods switch codec or
        // the sound here is started again: they are taken only if they do
        // not say a while later that they play from here.
        this._after('lost', HANDOFF_LOST_MS, () => {
            if (this._paused || this._owner.source === 'other' || this._owner.playsHere)
                return;
            this._lost();
        });
    }

    _lost() {
        log('the sound to the AirPods stopped while playing: another device took them');
        this._lostSound = true;
        this._call = false;
        this._paused = true;
        this._cb.pause(() => this._cb.kept(true));
        this._cb.hold(true);
    }

    /** The user wants them here: what was paused plays, the sound comes back. */
    useHere() {
        this._cancel('resume');
        this._cb.hold(false);
        if (this._paused) {
            this._paused = false;
            this._cb.resume();
        }
        this._restartIn(HANDOFF_PLAY_DELAY_MS);
    }

    playbackStarted() {
        const now = this._clock.now();
        if (now - this._startedAt > HANDOFF_SPURIOUS_MS)
            this._reclaims = 0;
        this._startedAt = now;
        // Only AirPods that report their source say whether another device
        // still has them. After the sound to them stopped, playback started
        // here starts their output again whatever they report: PipeWire
        // leaves it in an error state until then.
        if ((this._owner.lastPlayed === 'other' && this._owner.source !== null) || this._lostSound) {
            this._paused = false;
            this._cb.hold(false);
            this._restartIn(HANDOFF_PLAY_DELAY_MS);
        }
    }
}

/**
 * Keeping the AirPods shared with another Apple device (EarPort's tipi.c).
 * callbacks: claim(), which tells the AirPods this computer plays, and
 * reconnect().
 */
export class Tipi {
    constructor(owner, callbacks, clock = shellClock) {
        this._owner = owner;
        this._cb = callbacks;
        this._clock = clock;
        this._stopReconnect = null;
        this._stopClaim = null;
        this._tries = 0;
        this._reconnecting = false;
        this._backAt = 0;
        this._reset();
    }

    _reset() {
        this._primaryIn = false;
        this._secondaryIn = false;
        this._primaryOutAt = 0;
        this._inCase = false;
        this._stopClaim?.();
        this._stopClaim = null;
    }

    _cancelReconnect() {
        this._stopReconnect?.();
        this._stopReconnect = null;
        this._tries = 0;
        this._reconnecting = false;
    }

    destroy() {
        this._cancelReconnect();
        this._reset();
    }

    /** Both buds are in the case. */
    get inCase() {
        return this._inCase;
    }

    linkOpened() {
        this._backAt = this._reconnecting ? this._clock.now() : 0;
        this._cancelReconnect();
        this._reset();
    }

    /** The owner has a new table of hosts. */
    hostsChanged() {
        this._claimIfPlaying();
    }

    earsChanged(primaryIn, secondaryIn, inCase) {
        this._inCase = inCase;
        if (this._primaryIn && !primaryIn)
            this._primaryOutAt = this._clock.now();
        else if (primaryIn)
            this._primaryOutAt = 0;
        this._primaryIn = primaryIn;
        this._secondaryIn = secondaryIn;
    }

    /** The hosts table has another device, and not this one as the one they play from. */
    get _unclaimed() {
        return this._owner.listed && !!this._owner.other && !this._owner.markedHere;
    }

    /** A player started here: tell the AirPods this computer plays. */
    playbackStarted() {
        if (!this._unclaimed)
            return;
        log('playback started here: claiming the AirPods');
        this._cb.claim();
    }

    sourceChanged() {
        this._claimIfPlaying();
    }

    /**
     * They play from here while the hosts table has another device as the
     * one they play from: claimed, as a Mac does. Unclaimed, they went back
     * to the iPhone some 30 s later and dropped this computer. After another
     * claim the AirPods have TIPI_CLAIM_EVERY_MS to change the table, and
     * it is looked at again then: they send no table that has not changed.
     */
    _claimIfPlaying() {
        this._stopClaim?.();
        this._stopClaim = null;
        if (this._owner.source !== 'computer' || !this._unclaimed)
            return;
        const wait = this._owner.claimedAt + TIPI_CLAIM_EVERY_MS - this._clock.now();
        if (wait > 0) {
            this._stopClaim = this._clock.after(wait, () => this._claimIfPlaying());
            return;
        }
        log('playing from here with another device marked in use: claiming the AirPods');
        this._cb.claim();
    }

    /** left: the AirPods closed the channel, not this computer. */
    linkClosed(left) {
        const now = this._clock.now();
        const swapping = this._secondaryIn && this._primaryOutAt > 0 &&
            now - this._primaryOutAt < TIPI_SWAP_WINDOW_MS;
        const again = this._backAt > 0 && now - this._backAt < TIPI_AGAIN_MS;
        const dropped = left && this._unclaimed && swapping && !again;
        this._reset();
        if (!dropped || this._stopReconnect)
            return;
        // Left for the other device as the pods switched: back, as an iPhone does.
        this._tries = 0;
        this._reconnecting = true;
        const attempt = () => {
            this._tries++;
            this._cb.reconnect();
            const last = this._tries >= TIPI_RECONNECT_TRIES;
            this._stopReconnect = this._clock.after(last ? TIPI_AGAIN_MS : TIPI_RECONNECT_NEXT_MS, () => {
                this._stopReconnect = null;
                if (last)
                    this._reconnecting = false;
                else
                    attempt();
            });
        };
        this._stopReconnect = this._clock.after(TIPI_RECONNECT_FIRST_MS, attempt);
    }
}

/**
 * The volume of a pair of AirPods around another device having them. That
 * device sets them to its own level and tells this computer nothing, so the
 * slider would show one level while they play at another, and as they come
 * back they send that level, which PipeWire would show. The volume here is
 * remembered while the sound is held back, and is theirs again when they
 * play from here, until the user picks another one.
 *
 * callbacks: output(), the output's {volume, level, muted} or null, volume
 * in the mixer's units and level the same in the units of BlueZ;
 * levelOf(volume), the same conversion; setOutput(volume); and send(level,
 * force), which sets the transport.
 */
export class PodsVolume {
    constructor(callbacks, clock = shellClock) {
        this._cb = callbacks;
        this._clock = clock;
        this._held = null;     // the volume from before the sound was held back
        this._stopRestore = null;
        this._keep = null;     // {level, until}: sent again in place of one they send
    }

    /** The sound to them is held back: another device has them. */
    hold() {
        // Taken again before the volume was back: the output can have the
        // other device's level already.
        if (this._stopRestore) {
            this._cancelRestore();
            return;
        }
        this._held = this._cb.output()?.volume ?? null;
    }

    /** The sound goes to them again. Their level follows it for a moment, so the output is set after. */
    letGo() {
        if (this._held === null || this._stopRestore)
            return;
        this._stopRestore = this._clock.after(HANDOFF_SETTLE_MS, () => this._restore());
    }

    /**
     * They play from here again: they get the volume of here at once, and
     * again for VOLUME_KEEP_MS each time they send another. It is sent to
     * the transport, as BlueZ sends it on: the output of PipeWire may have
     * that level already, and setting it there sends nothing. Returns the
     * level sent, or null without an output.
     */
    back() {
        const output = this._cb.output();
        if (output?.muted || (!output && this._held === null))
            return null;
        const level = this._held === null ? output.level : this._cb.levelOf(this._held);
        this._keep = {level, until: this._clock.now() + VOLUME_KEEP_MS};
        this._cb.send(level, true);
        return level;
    }

    /**
     * The transport has a new level, or null, or started. Returns whether
     * the level is to be shown: not one of the other device, which is
     * answered with the one kept.
     */
    changed(level, started) {
        if (level !== null && this._isUsers(level)) {
            this._keep = null;
            this._cancelRestore();
            this._held = null;
        }
        const keep = this._keep && this._clock.now() <= this._keep.until ? this._keep : null;
        this._keep = keep;
        if (!keep)
            return level !== null;
        const other = level !== null && Math.abs(level - keep.level) > 1;
        if (other || started)
            this._cb.send(keep.level, false);
        return level !== null && !other;
    }

    /**
     * Whether level comes from a key or the slider here: the output has it
     * already, and it is not the one being brought back. One the AirPods
     * send reaches the output only after the transport.
     */
    _isUsers(level) {
        const wanted = this._keep?.level ??
            (this._stopRestore ? this._cb.levelOf(this._held) : null);
        if (wanted === null || Math.abs(level - wanted) <= 1)
            return false;
        const output = this._cb.output();
        return !!output && !output.muted && Math.abs(output.level - level) <= 1;
    }

    _cancelRestore() {
        this._stopRestore?.();
        this._stopRestore = null;
    }

    _restore() {
        this._cancelRestore();
        const held = this._held;
        this._held = null;
        const output = this._cb.output();
        if (held !== null && output && output.volume !== held)
            this._cb.setOutput(held);
    }

    /** Nothing is held or kept from here on: a volume still to be set is set now. */
    destroy() {
        if (this._stopRestore)
            this._restore();
        this._held = this._keep = null;
    }
}
