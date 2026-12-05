// SPDX-License-Identifier: GPL-3.0-or-later

// AES-128 on one 16-byte block (FIPS-197), for lib/airpods.js: the address
// of an AirPods advertisement is checked with their IRK, and its battery
// block is decrypted with their ENC key. GLib has no cipher, and a block or
// two per advertisement is little work.

const SBOX = new Uint8Array(256);
const INVERSE = new Uint8Array(256);

{
    const rotl = (x, s) => ((x << s) | (x >> (8 - s))) & 0xff;
    let p = 1, q = 1;
    do {
        p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
        q ^= q << 1;
        q ^= q << 2;
        q ^= q << 4;
        q &= 0xff;
        if (q & 0x80)
            q ^= 0x09;
        const x = q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4);
        SBOX[p] = x ^ 0x63;
    } while (p !== 1);
    SBOX[0] = 0x63;
    for (let i = 0; i < 256; i++)
        INVERSE[SBOX[i]] = i;
}

function times(a, b) {
    let out = 0;
    for (; b; b >>= 1) {
        if (b & 1)
            out ^= a;
        a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
    }
    return out;
}

/** The 11 round keys of a 16-byte key, one after the other. */
function expand(key) {
    const w = new Uint8Array(176);
    w.set(key);
    let rcon = 1;
    for (let i = 16; i < 176; i += 4) {
        let t = w.slice(i - 4, i);
        if (i % 16 === 0) {
            t = Uint8Array.of(SBOX[t[1]] ^ rcon, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]);
            rcon = times(rcon, 2);
        }
        for (let j = 0; j < 4; j++)
            w[i + j] = w[i - 16 + j] ^ t[j];
    }
    return w;
}

function addKey(s, w, round) {
    for (let i = 0; i < 16; i++)
        s[i] ^= w[round * 16 + i];
}

// The state is in the order of the block: byte c * 4 + r is row r of column c.
function shift(s, inverse) {
    const t = s.slice();
    for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
            const from = inverse ? (c - r + 4) % 4 : (c + r) % 4;
            s[c * 4 + r] = t[from * 4 + r];
        }
    }
}

function mix(s, m) {
    for (let c = 0; c < 4; c++) {
        const a = s.slice(c * 4, c * 4 + 4);
        for (let r = 0; r < 4; r++) {
            s[c * 4 + r] = times(a[0], m[(4 - r) % 4]) ^ times(a[1], m[(5 - r) % 4]) ^
                times(a[2], m[(6 - r) % 4]) ^ times(a[3], m[(7 - r) % 4]);
        }
    }
}

const MIX = [2, 3, 1, 1];
const UNMIX = [14, 11, 13, 9];

/** key, block: 16 bytes each. Returns the encrypted block. */
export function aesEncrypt(key, block) {
    const w = expand(key);
    const s = Uint8Array.from(block);
    addKey(s, w, 0);
    for (let round = 1; round <= 10; round++) {
        for (let i = 0; i < 16; i++)
            s[i] = SBOX[s[i]];
        shift(s, false);
        if (round < 10)
            mix(s, MIX);
        addKey(s, w, round);
    }
    return s;
}

/** key, block: 16 bytes each. Returns the decrypted block. */
export function aesDecrypt(key, block) {
    const w = expand(key);
    const s = Uint8Array.from(block);
    addKey(s, w, 10);
    for (let round = 9; round >= 0; round--) {
        shift(s, true);
        for (let i = 0; i < 16; i++)
            s[i] = INVERSE[s[i]];
        addKey(s, w, round);
        if (round > 0)
            mix(s, UNMIX);
    }
    return s;
}
