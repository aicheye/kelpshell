// SPDX-License-Identifier: GPL-3.0-or-later

// What the launcher works out from the query itself: arithmetic ("2^10"),
// units ("5 km in mi", "70f"), currencies ("100 usd to cad"), and times and
// dates ("now + 3h", "time in tokyo", "days until dec 25",
// "2026-12-25 - today", "3pm est in london").
//
// Each answer is {title, subtitle, copy, icon}: copy is the text Enter puts
// on the clipboard.
//
// Exchange rates come from open.er-api.com, which needs no key. They are
// asked for only when a query names two currencies and the rates kept are
// older than a day, and kept in $XDG_CACHE_HOME/kelpshell/rates.json. The
// request carries nothing but the base currency.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {onDisable} from './cleanup.js';
import {privateFolder} from './private.js';

// ---- arithmetic ----

// + - * / % ^, parentheses, and a few functions and constants.
const FUNCTIONS = {
    sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan,
    ln: Math.log, log: Math.log10, abs: Math.abs, round: Math.round,
    floor: Math.floor, ceil: Math.ceil,
};
const CONSTANTS = {pi: Math.PI, e: Math.E};

/**
 * The numbers of a text with a point for the decimals and nothing between
 * the thousands. A comma before three digits is between thousands ("1,000",
 * "1,234.5"), and any other is a decimal comma ("1,5", "0,125").
 */
export function plainNumbers(text) {
    return text
        .replace(/(?<![\d.,])[1-9]\d{0,2}(?:,\d{3})+(?![\d,])/g, n => n.replace(/,/g, ''))
        .replace(/,/g, '.');
}

export function evaluate(expression) {
    const plain = plainNumbers(expression.toLowerCase());
    const tokens = plain.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[a-z]+|[-+*/%^()]/g);
    if (!tokens || tokens.join('') !== plain.replace(/\s+/g, ''))
        return null;
    let pos = 0;
    const peek = () => tokens[pos];
    const take = () => tokens[pos++];

    function primary() {
        const t = take();
        if (t === undefined)
            throw new Error('end');
        if (t === '(') {
            const v = sum();
            if (take() !== ')')
                throw new Error('paren');
            return v;
        }
        if (t === '-')
            return -power();
        if (t === '+')
            return power();
        if (/^[a-z]+$/.test(t)) {
            if (Object.hasOwn(CONSTANTS, t))
                return CONSTANTS[t];
            if (Object.hasOwn(FUNCTIONS, t) && peek() === '(') {
                take();
                const v = sum();
                if (take() !== ')')
                    throw new Error('paren');
                return FUNCTIONS[t](v);
            }
            throw new Error('name');
        }
        const n = Number(t);
        if (Number.isNaN(n))
            throw new Error('number');
        return n;
    }
    function power() {
        const base = primary();
        if (peek() === '^') {
            take();
            return base ** power();
        }
        return base;
    }
    function product() {
        let v = power();
        while (['*', '/', '%'].includes(peek())) {
            const op = take();
            const r = power();
            if (op === '*')
                v *= r;
            else if (op === '/')
                v /= r;
            else
                v %= r;
        }
        return v;
    }
    function sum() {
        let v = product();
        while (['+', '-'].includes(peek())) {
            const op = take();
            const r = product();
            v = op === '+' ? v + r : v - r;
        }
        return v;
    }
    try {
        const v = sum();
        if (pos !== tokens.length || !Number.isFinite(v))
            return null;
        return v;
    } catch {
        return null;
    }
}

export function formatNumber(v, digits = 12) {
    return String(Number(v.toPrecision(digits)));
}

/** The answer for arithmetic, or null. */
export function arithmetic(raw) {
    if (!/\d/.test(raw) || !/[-+*/%^(]|[a-z]\(/i.test(raw))
        return null;
    const value = evaluate(raw);
    if (value === null)
        return null;
    const text = formatNumber(value);
    return {title: text, subtitle: `${raw} =`, copy: text, icon: 'accessories-calculator-symbolic'};
}

// ---- units ----

// [kind, size in the unit of the kind, names]. The first name is the one
// shown. Names are matched without spaces and in lower case.
const UNIT_TABLE = [
    ['length', 1e-9, 'nm nanometer nanometers nanometre nanometres'],
    ['length', 1e-6, 'µm um micrometer micrometers micrometre micrometres micron microns'],
    ['length', 1e-3, 'mm millimeter millimeters millimetre millimetres'],
    ['length', 0.01, 'cm centimeter centimeters centimetre centimetres'],
    ['length', 1, 'm meter meters metre metres'],
    ['length', 1000, 'km kilometer kilometers kilometre kilometres'],
    ['length', 0.0254, 'in inch inches "'],
    ['length', 0.3048, "ft foot feet '"],
    ['length', 0.9144, 'yd yard yards'],
    ['length', 1609.344, 'mi mile miles'],
    ['length', 1852, 'nmi nauticalmile nauticalmiles'],
    ['mass', 1e-3, 'mg milligram milligrams'],
    ['mass', 1, 'g gram grams gr'],
    ['mass', 1000, 'kg kilogram kilograms kilo kilos'],
    ['mass', 1e6, 't tonne tonnes ton tons'],
    ['mass', 28.349523125, 'oz ounce ounces'],
    ['mass', 453.59237, 'lb lbs pound pounds'],
    ['mass', 6350.29318, 'st stone stones'],
    ['temperature', 0, '°C c celsius degc degreesc ℃'],
    ['temperature', 0, '°F f fahrenheit degf degreesf ℉'],
    ['temperature', 0, 'K kelvin kelvins'],
    ['volume', 1e-3, 'ml milliliter milliliters millilitre millilitres'],
    ['volume', 0.01, 'cl centiliter centiliters'],
    ['volume', 0.1, 'dl deciliter deciliters'],
    ['volume', 1, 'l liter liters litre litres'],
    ['volume', 1000, 'm³ m3 cubicmeter cubicmeters'],
    ['volume', 0.00492892159375, 'tsp teaspoon teaspoons'],
    ['volume', 0.01478676478125, 'tbsp tablespoon tablespoons'],
    ['volume', 0.0295735295625, 'fl oz floz fluidounce fluidounces'],
    ['volume', 0.2365882365, 'cup cups'],
    ['volume', 0.473176473, 'pt pint pints'],
    ['volume', 0.946352946, 'qt quart quarts'],
    ['volume', 3.785411784, 'gal gallon gallons'],
    ['data', 1 / 8, 'bit bits'],
    ['data', 1, 'B byte bytes'],
    ['data', 1e3, 'kB kb kilobyte kilobytes'],
    ['data', 1e6, 'MB mb megabyte megabytes'],
    ['data', 1e9, 'GB gb gigabyte gigabytes'],
    ['data', 1e12, 'TB tb terabyte terabytes'],
    ['data', 1e15, 'PB pb petabyte petabytes'],
    ['data', 1024, 'KiB kib kibibyte kibibytes'],
    ['data', 1024 ** 2, 'MiB mib mebibyte mebibytes'],
    ['data', 1024 ** 3, 'GiB gib gibibyte gibibytes'],
    ['data', 1024 ** 4, 'TiB tib tebibyte tebibytes'],
    ['data', 1e3 / 8, 'kbit kilobit kilobits'],
    ['data', 1e6 / 8, 'Mbit mbit megabit megabits'],
    ['data', 1e9 / 8, 'Gbit gbit gigabit gigabits'],
    ['speed', 1, 'm/s mps meterspersecond'],
    ['speed', 1 / 3.6, 'km/h kmh kph kmph kilometersperhour'],
    ['speed', 0.44704, 'mph milesperhour'],
    ['speed', 0.514444, 'kn knot knots kt'],
    ['speed', 0.3048, 'ft/s fps feetpersecond'],
    ['time', 1e-3, 'ms millisecond milliseconds'],
    ['time', 1, 's sec secs second seconds'],
    ['time', 60, 'min mins minute minutes'],
    ['time', 3600, 'h hr hrs hour hours'],
    ['time', 86400, 'd day days'],
    ['time', 604800, 'wk week weeks'],
    ['time', 2629746, 'mo month months'],
    ['time', 31556952, 'yr year years'],
    ['area', 1e-6, 'mm² mm2'],
    ['area', 1e-4, 'cm² cm2'],
    ['area', 1, 'm² m2 sqm squaremeter squaremeters'],
    ['area', 1e4, 'ha hectare hectares'],
    ['area', 1e6, 'km² km2 squarekilometer squarekilometers'],
    ['area', 0.09290304, 'ft² ft2 sqft squarefoot squarefeet'],
    ['area', 4046.8564224, 'acre acres'],
    ['area', 2589988.110336, 'mi² mi2 sqmi squaremile squaremiles'],
];

const UNITS = new Map();
for (const [kind, size, names] of UNIT_TABLE) {
    const list = names.split(' ');
    const unit = {kind, size, name: list[0]};
    for (const name of list)
        UNITS.set(name.toLowerCase(), unit);
}

// The unit a bare amount ("70f", "5 km") is turned into.
const OTHER = {
    '°C': '°F', '°F': '°C', 'km': 'mi', 'mi': 'km', 'm': 'ft', 'ft': 'm', 'cm': 'in',
    'in': 'cm', 'kg': 'lb', 'lb': 'kg', 'g': 'oz', 'oz': 'g', 'l': 'gal', 'gal': 'l',
    'ml': 'fl oz', 'fl oz': 'ml', 'km/h': 'mph', 'mph': 'km/h', 'yd': 'm', 'st': 'kg',
};

function unitOf(text) {
    return UNITS.get(text.toLowerCase().replace(/\s+/g, '').replace(/\.$/, '')) ?? null;
}

function toKelvin(value, name) {
    if (name === '°C')
        return value + 273.15;
    if (name === '°F')
        return (value - 32) * 5 / 9 + 273.15;
    return value;
}

function fromKelvin(value, name) {
    if (name === '°C')
        return value - 273.15;
    if (name === '°F')
        return (value - 273.15) * 9 / 5 + 32;
    return value;
}

/** An amount: a number or arithmetic, null for neither. */
function amountOf(text) {
    const t = plainNumbers(text.trim());
    if (!t)
        return null;
    if (/^[-+]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t))
        return Number(t);
    return /\d/.test(t) ? evaluate(t) : null;
}

// "5 km in mi", "70f to c", "3gb in mb"; the amount can be arithmetic.
const CONVERT_RE = /^(.*\d[\d.,)]*)\s*([^\d\s(][^]*?)\s+(?:in|to|as|into|->|=)\s+([^\d][^]*?)$/i;
const BARE_RE = /^([-+]?(?:\d[\d,]*\.?\d*|[.,]\d+))\s*([^\d\s][^]*)$/i;

function unitText(value, unit) {
    const text = formatNumber(value, 7);
    return unit.kind === 'temperature' && unit.name !== 'K' ? `${text}${unit.name}` : `${text} ${unit.name}`;
}

/** The answer for a conversion of units, or null. */
export function convertUnits(raw) {
    let amount, from, to;
    const m = CONVERT_RE.exec(raw);
    if (m) {
        amount = amountOf(m[1]);
        from = unitOf(m[2]);
        to = unitOf(m[3]);
    } else {
        const bare = BARE_RE.exec(raw);
        if (!bare)
            return null;
        amount = amountOf(bare[1]);
        from = unitOf(bare[2]);
        to = from && OTHER[from.name] ? unitOf(OTHER[from.name]) : null;
    }
    if (amount === null || !from || !to || from.kind !== to.kind || from === to)
        return null;
    const value = from.kind === 'temperature'
        ? fromKelvin(toKelvin(amount, from.name), to.name)
        : amount * from.size / to.size;
    if (!Number.isFinite(value))
        return null;
    return {
        title: unitText(value, to),
        subtitle: `${unitText(amount, from)} =`,
        copy: formatNumber(value, 7),
        icon: 'accessories-calculator-symbolic',
    };
}

// ---- currencies ----

// The codes open.er-api.com has rates for.
const CURRENCIES = new Set(('AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD ' +
    'BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD ' +
    'EGP ERN ETB EUR FJD FKP FOK GBP GEL GGP GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ' +
    'ILS IMP INR IQD IRR ISK JEP JMD JOD JPY KES KGS KHR KID KMF KRW KWD KYD KZT LAK LBP LKR ' +
    'LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR ' +
    'NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE ' +
    'SLL SOS SRD SSP STN SYP SZL THB TJS TMT TND TOP TRY TTD TVD TWD TZS UAH UGX USD UYU UZS ' +
    'VES VND VUV WST XAF XCD XDR XOF XPF YER ZAR ZMW ZWL').split(' '));
const CURRENCY_WORDS = {
    '$': 'USD', 'dollar': 'USD', 'dollars': 'USD', '€': 'EUR', 'euro': 'EUR', 'euros': 'EUR',
    '£': 'GBP', 'pound': 'GBP', 'pounds': 'GBP', '¥': 'JPY', 'yen': 'JPY', '₹': 'INR',
    'rupee': 'INR', 'rupees': 'INR', '₩': 'KRW', 'won': 'KRW', '₽': 'RUB', 'ruble': 'RUB',
    'rubles': 'RUB', 'yuan': 'CNY', 'rmb': 'CNY', 'franc': 'CHF', 'francs': 'CHF',
    'c$': 'CAD', 'ca$': 'CAD', 'a$': 'AUD', 'au$': 'AUD', 'us$': 'USD', '₺': 'TRY',
    '₪': 'ILS', '฿': 'THB', '₱': 'PHP', '₫': 'VND', '₴': 'UAH', '₦': 'NGN',
};

function currencyOf(text) {
    const t = text.trim().toLowerCase();
    if (Object.hasOwn(CURRENCY_WORDS, t))
        return CURRENCY_WORDS[t];
    const code = t.toUpperCase();
    return CURRENCIES.has(code) ? code : null;
}

const MONEY_RE = /^([^\d\s]*?)\s*(\d[\d.,]*)?\s*([^\d\s]*?)\s+(?:in|to|as|into|->|=)\s+(\S+)$/i;

/**
 * A query that converts currencies: {amount, from, to}, or null. Its
 * amount is 1 when none is given ("usd to cad").
 */
export function currencyQuery(raw) {
    const m = MONEY_RE.exec(raw.trim());
    if (!m || (m[1] && m[3]))
        return null;
    const from = currencyOf(m[1] || m[3] || '');
    const to = currencyOf(m[4]);
    if (!from || !to)
        return null;
    const amount = m[2] ? Number(plainNumbers(m[2])) : 1;
    return Number.isFinite(amount) ? {amount, from, to} : null;
}

function money(value) {
    const abs = Math.abs(value);
    if (abs >= 1 || abs === 0)
        return value.toFixed(2);
    return formatNumber(value, 4);
}

const RATES_URL = 'https://open.er-api.com/v6/latest/USD';
const RATES_MAX_AGE_S = 24 * 3600;
// s after a failed request before the next one.
const RATES_RETRY_S = 60;

/** The exchange rates, read from the cache file and fetched once a day. */
export class Rates {
    /** onChanged: called when other rates are known, or the request failed. */
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'kelpshell']);
        this._path = GLib.build_filenamev([this._dir, 'rates.json']);
        this._data = null;        // {fetched, updated, rates}: s since the epoch, rates against USD
        this._read = false;
        this._failedAt = 0;
        this.failed = false;
        this._cancellable = new Gio.Cancellable();
        this._session = null;
        this._busy = false;
    }

    destroy() {
        this._cancellable.cancel();
        this._session?.abort();
        this._session = null;
        this._onChanged = null;
    }

    /**
     * The rates as {rates, updated}, or null while they are not known.
     * A first call reads the cache, and fetches when it is old.
     */
    get() {
        if (!this._read) {
            this._read = true;
            try {
                const [ok, bytes] = GLib.file_get_contents(this._path);
                const data = ok ? JSON.parse(new TextDecoder().decode(bytes)) : null;
                if (data?.rates && typeof data.fetched === 'number')
                    this._data = data;
            } catch {
                // No file yet.
            }
        }
        const now = GLib.get_real_time() / 1e6;
        if ((!this._data || now - this._data.fetched > RATES_MAX_AGE_S) && !this._busy &&
            now - this._failedAt > RATES_RETRY_S)
            this._fetch();
        return this._data;
    }

    _fetch() {
        this._busy = true;
        this._session ??= new Soup.Session({timeout: 15, user_agent: 'kelpshell'});
        const message = Soup.Message.new('GET', RATES_URL);
        this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, this._cancellable,
            (session, result) => {
                this._busy = false;
                try {
                    const bytes = session.send_and_read_finish(result);
                    if (message.get_status() !== Soup.Status.OK)
                        throw new Error(`HTTP ${message.get_status()}`);
                    const json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
                    if (json.result !== 'success' || !json.rates?.USD)
                        throw new Error('no rates in the answer');
                    this._data = {
                        fetched: GLib.get_real_time() / 1e6,
                        updated: json.time_last_update_unix ?? GLib.get_real_time() / 1e6,
                        rates: json.rates,
                    };
                    this.failed = false;
                    this._save();
                } catch (e) {
                    if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.warn(`kelpshell: exchange rates: ${e.message}`);
                    this._failedAt = GLib.get_real_time() / 1e6;
                    this.failed = true;
                }
                this._onChanged?.();
            });
    }

    _save() {
        try {
            privateFolder(this._dir);
            GLib.file_set_contents(this._path, JSON.stringify(this._data));
        } catch (e) {
            console.warn(`kelpshell: ${this._path}: ${e.message}`);
        }
    }
}

/** The answer for a currency query with the rates known, or one that says they are on their way. */
export function convertCurrency({amount, from, to}, rates) {
    const icon = 'accessories-calculator-symbolic';
    const data = rates.get();
    if (!data) {
        return {
            title: `${money(amount)} ${from} in ${to}`,
            subtitle: rates.failed ? 'The exchange rates could not be fetched' : 'Fetching exchange rates…',
            copy: null, icon,
        };
    }
    if (!data.rates[from] || !data.rates[to])
        return null;
    const value = amount * data.rates[to] / data.rates[from];
    const date = GLib.DateTime.new_from_unix_local(Math.round(data.updated)).format('%-d %b %Y');
    return {
        title: `${money(value)} ${to}`,
        subtitle: `${money(amount)} ${from}  ·  rates from ${date}`,
        copy: money(value),
        icon,
    };
}

// ---- times and dates ----

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const HOLIDAYS = {
    'christmas': [12, 25], 'xmas': [12, 25], 'christmas eve': [12, 24], 'new year': [1, 1],
    'new years': [1, 1], 'new year\'s': [1, 1], 'new years eve': [12, 31], 'halloween': [10, 31],
    'valentines': [2, 14], 'valentine\'s day': [2, 14], 'valentines day': [2, 14],
};
// Seconds of each unit of a duration. Months and years are added as
// calendar months and years (addDuration).
const DURATION_UNITS = [
    [/^(s|sec|secs|second|seconds)$/, 's'],
    [/^(m|min|mins|minute|minutes)$/, 'min'],
    [/^(h|hr|hrs|hour|hours)$/, 'h'],
    [/^(d|day|days)$/, 'd'],
    [/^(w|wk|wks|week|weeks)$/, 'w'],
    [/^(mo|mos|month|months)$/, 'mo'],
    [/^(y|yr|yrs|year|years)$/, 'y'],
];
const SECONDS = {s: 1, min: 60, h: 3600, d: 86400, w: 604800};
const UNIT_WORDS = {s: 'second', min: 'minute', h: 'hour', d: 'day', w: 'week', mo: 'month', y: 'year'};

/**
 * A duration: "10m", "1h 30m", "2 days", "1.5 hours". Returns
 * [[amount, unit], ...] with the units of DURATION_UNITS, or null.
 */
export function parseDuration(text) {
    const t = text.trim().toLowerCase().replace(/\band\b|,/g, ' ');
    if (!t)
        return null;
    const parts = [];
    const re = /(\d+(?:\.\d+)?)\s*([a-z]+)\s*/gy;
    let m;
    let end = 0;
    while ((m = re.exec(t))) {
        const word = m[2];
        const unit = DURATION_UNITS.find(([r]) => r.test(word))?.[1];
        if (!unit)
            return null;
        parts.push([Number(m[1]), unit]);
        end = re.lastIndex;
    }
    return parts.length > 0 && end === t.length ? parts : null;
}

/** The seconds of a duration, months and years as their mean length. */
export function durationSeconds(parts) {
    return parts.reduce((sum, [n, unit]) =>
        sum + n * (SECONDS[unit] ?? (unit === 'mo' ? 2629746 : 31556952)), 0);
}

/** A duration in words: "1 hour 30 minutes". */
export function durationText(parts) {
    return parts.map(([n, unit]) =>
        `${formatNumber(n, 6)} ${UNIT_WORDS[unit]}${n === 1 ? '' : 's'}`).join(' ');
}

/** Seconds as the largest two units: "4 min 32 s", "2 d 3 h". */
export function secondsText(total) {
    let s = Math.max(0, Math.round(total));
    const out = [];
    for (const [unit, size] of [['d', 86400], ['h', 3600], ['min', 60], ['s', 1]]) {
        const n = Math.floor(s / size);
        s -= n * size;
        if (n > 0 || (out.length === 0 && unit === 's'))
            out.push(`${n} ${unit}`);
    }
    return out.slice(0, 2).join(' ');
}

function addDuration(dt, parts, sign) {
    let out = dt;
    for (const [n, unit] of parts) {
        if (unit === 'mo' && Number.isInteger(n))
            out = out.add_months(sign * n);
        else if (unit === 'y' && Number.isInteger(n))
            out = out.add_years(sign * n);
        else
            out = out.add_seconds(sign * durationSeconds([[n, unit]]));
    }
    return out;
}

let interface_ = null;
onDisable(() => (interface_ = null));
function clock24() {
    interface_ ??= new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    return interface_.get_string('clock-format') !== '12h';
}

function timeText(dt) {
    return dt.format(clock24() ? '%H:%M' : '%-l:%M %p').trim();
}

function dateText(dt) {
    return dt.format('%A %-d %B %Y');
}

function midnight(dt) {
    return GLib.DateTime.new(dt.get_timezone(), dt.get_year(), dt.get_month(), dt.get_day_of_month(), 0, 0, 0);
}

/** Whole days from a to b, both local dates. */
function daysBetween(a, b) {
    return Math.round(midnight(b).difference(midnight(a)) / 864e8);
}

/**
 * A point in time: {dt, timed}. timed is false for a day ("today",
 * "dec 25"), which is its midnight.
 */
function parseDate(text, now = GLib.DateTime.new_now_local()) {
    let t = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^(the|on) /, '');
    if (t === 'now')
        return {dt: now, timed: true};
    const today = midnight(now);
    if (t === 'today')
        return {dt: today, timed: false};
    if (t === 'tomorrow')
        return {dt: today.add_days(1), timed: false};
    if (t === 'yesterday')
        return {dt: today.add_days(-1), timed: false};
    const day = (y, mo, d) => {
        if (mo < 1 || mo > 12 || d < 1 || d > 31)
            return null;
        let dt = null;
        try {
            dt = GLib.DateTime.new_local(y, mo, d, 0, 0, 0);
        } catch {
            return null;
        }
        return dt && dt.get_day_of_month() === d ? {dt, timed: false} : null;
    };
    // The next one from today.
    const next = (mo, d) => {
        const y = now.get_year();
        const date = day(y, mo, d);
        if (date && daysBetween(now, date.dt) < 0)
            return day(y + 1, mo, d);
        return date;
    };
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t](\d{1,2}):(\d{2}))?$/.exec(t);
    if (m) {
        const date = day(Number(m[1]), Number(m[2]), Number(m[3]));
        if (date && m[4] !== undefined)
            return {dt: date.dt.add_hours(Number(m[4])).add_minutes(Number(m[5])), timed: true};
        return date;
    }
    if (Object.hasOwn(HOLIDAYS, t))
        return next(...HOLIDAYS[t]);
    t = t.replace(/,/g, '').replace(/(\d)(st|nd|rd|th)\b/g, '$1');
    const month = word => {
        const i = MONTHS.indexOf(word.slice(0, 3));
        return i >= 0 && (word.length === 3 || 'january february march april may june july august september october november december'.split(' ')[i].startsWith(word)) ? i + 1 : 0;
    };
    // "dec 25", "december 25 2027", "25 dec", "25 december 2027"
    m = /^([a-z]+)\.? (\d{1,2})(?: (\d{4}))?$/.exec(t);
    if (m && month(m[1]))
        return m[3] ? day(Number(m[3]), month(m[1]), Number(m[2])) : next(month(m[1]), Number(m[2]));
    m = /^(\d{1,2}) ([a-z]+)\.?(?: (\d{4}))?$/.exec(t);
    if (m && month(m[2]))
        return m[3] ? day(Number(m[3]), month(m[2]), Number(m[1])) : next(month(m[2]), Number(m[1]));
    // "friday", "next friday": the next one after today.
    m = /^(?:next )?([a-z]+)$/.exec(t);
    if (m && m[1].length >= 3) {
        const i = WEEKDAYS.indexOf(m[1].slice(0, 3));
        const full = 'monday tuesday wednesday thursday friday saturday sunday'.split(' ')[i];
        if (i >= 0 && full.startsWith(m[1])) {
            const ahead = ((i + 1 - now.get_day_of_week()) + 7) % 7 || 7;
            return {dt: today.add_days(ahead), timed: false};
        }
    }
    return null;
}

function pointText({dt, timed}) {
    return timed ? `${dateText(dt)}, ${timeText(dt)}` : dateText(dt);
}

// Zones by city, from the system's time zone tables, and more names for them.
const ZONE_NAMES = {
    'utc': 'UTC', 'gmt': 'UTC', 'zulu': 'UTC',
    'est': 'America/New_York', 'edt': 'America/New_York', 'et': 'America/New_York', 'eastern': 'America/New_York',
    'cst': 'America/Chicago', 'cdt': 'America/Chicago', 'ct': 'America/Chicago', 'central': 'America/Chicago',
    'mst': 'America/Denver', 'mdt': 'America/Denver', 'mt': 'America/Denver', 'mountain': 'America/Denver',
    'pst': 'America/Los_Angeles', 'pdt': 'America/Los_Angeles', 'pt': 'America/Los_Angeles',
    'pacific': 'America/Los_Angeles', 'akst': 'America/Anchorage', 'hst': 'Pacific/Honolulu',
    'bst': 'Europe/London', 'cet': 'Europe/Paris', 'cest': 'Europe/Paris', 'eet': 'Europe/Athens',
    'ist': 'Asia/Kolkata', 'jst': 'Asia/Tokyo', 'kst': 'Asia/Seoul', 'hkt': 'Asia/Hong_Kong',
    'sgt': 'Asia/Singapore', 'aest': 'Australia/Sydney', 'aedt': 'Australia/Sydney',
    'awst': 'Australia/Perth', 'nzst': 'Pacific/Auckland', 'nzdt': 'Pacific/Auckland',
    'nyc': 'America/New_York', 'new york city': 'America/New_York', 'la': 'America/Los_Angeles',
    'sf': 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles', 'seattle': 'America/Los_Angeles',
    'portland': 'America/Los_Angeles', 'san diego': 'America/Los_Angeles', 'las vegas': 'America/Los_Angeles',
    'boston': 'America/New_York', 'washington': 'America/New_York', 'dc': 'America/New_York',
    'miami': 'America/New_York', 'atlanta': 'America/New_York', 'philadelphia': 'America/New_York',
    'austin': 'America/Chicago', 'dallas': 'America/Chicago', 'houston': 'America/Chicago',
    'ottawa': 'America/Toronto', 'montreal': 'America/Toronto', 'waterloo': 'America/Toronto',
    'calgary': 'America/Edmonton', 'beijing': 'Asia/Shanghai', 'shenzhen': 'Asia/Shanghai',
    'delhi': 'Asia/Kolkata', 'new delhi': 'Asia/Kolkata', 'mumbai': 'Asia/Kolkata',
    'bangalore': 'Asia/Kolkata', 'bengaluru': 'Asia/Kolkata', 'osaka': 'Asia/Tokyo', 'kyoto': 'Asia/Tokyo',
    'munich': 'Europe/Berlin', 'frankfurt': 'Europe/Berlin', 'hamburg': 'Europe/Berlin',
    'barcelona': 'Europe/Madrid', 'milan': 'Europe/Rome', 'geneva': 'Europe/Zurich',
    'st petersburg': 'Europe/Moscow', 'rio': 'America/Sao_Paulo', 'rio de janeiro': 'America/Sao_Paulo',
    'hawaii': 'Pacific/Honolulu', 'melbourne': 'Australia/Melbourne', 'canberra': 'Australia/Sydney',
    'us': 'America/New_York', 'usa': 'America/New_York', 'america': 'America/New_York',
    'uk': 'Europe/London', 'england': 'Europe/London', 'britain': 'Europe/London',
    'scotland': 'Europe/London', 'canada': 'America/Toronto', 'australia': 'Australia/Sydney',
    'brazil': 'America/Sao_Paulo', 'russia': 'Europe/Moscow', 'china': 'Asia/Shanghai',
    'korea': 'Asia/Seoul', 'south korea': 'Asia/Seoul', 'mexico': 'America/Mexico_City',
    'germany': 'Europe/Berlin', 'spain': 'Europe/Madrid', 'india': 'Asia/Kolkata',
};
// Names of ZONE_NAMES written in capitals.
const ABBREVIATIONS = new Set(Object.keys(ZONE_NAMES).filter(n => n.length <= 4 && n !== 'rio'));
let zones = null;
onDisable(() => (zones = null));

function zoneTable() {
    if (zones)
        return zones;
    zones = new Map();
    const read = name => {
        try {
            const [ok, bytes] = GLib.file_get_contents(`/usr/share/zoneinfo/${name}`);
            return ok ? new TextDecoder().decode(bytes).split('\n').filter(l => l && !l.startsWith('#')) : [];
        } catch {
            return [];
        }
    };
    const countries = new Map(read('iso3166.tab').map(l => l.split('\t')));
    const byCountry = new Map();
    // zone.tab first: it has the main zone of a country first.
    for (const line of [...read('zone.tab'), ...read('zone1970.tab')]) {
        const [codes, , id] = line.split('\t');
        if (!id)
            continue;
        const city = id.split('/').pop().replace(/_/g, ' ').toLowerCase();
        if (!zones.has(city))
            zones.set(city, id);
        for (const code of codes.split(',')) {
            if (!byCountry.has(code))
                byCountry.set(code, id);
        }
    }
    for (const [code, id] of byCountry) {
        const name = countries.get(code)?.toLowerCase();
        if (!name)
            continue;
        for (const form of [name, name.replace(/\s*\(.*\)/, '')]) {
            if (!zones.has(form))
                zones.set(form, id);
        }
    }
    for (const [name, id] of Object.entries(ZONE_NAMES))
        zones.set(name, id);
    return zones;
}

/** {tz, name} of a place or a zone's name, or null. */
function zoneOf(text) {
    const t = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^the /, '');
    if (!t)
        return null;
    if (t === 'local' || t === 'here')
        return {tz: GLib.TimeZone.new_local(), name: 'here'};
    const id = zoneTable().get(t);
    if (!id)
        return null;
    let tz = null;
    try {
        tz = GLib.TimeZone.new_identifier(id);
    } catch {
        tz = null;
    }
    if (!tz)
        return null;
    // The name as it was typed, with capitals.
    const name = ABBREVIATIONS.has(t) ? t.toUpperCase() : t.replace(/(^|\s)\p{L}/gu, c => c.toUpperCase());
    return {tz, name};
}

function offsetText(dt) {
    const minutes = Math.round(dt.get_utc_offset() / 6e7);
    const sign = minutes < 0 ? '−' : '+';
    const h = Math.floor(Math.abs(minutes) / 60);
    const min = Math.abs(minutes) % 60;
    return `UTC${sign}${h}${min ? `:${String(min).padStart(2, '0')}` : ''}`;
}

/** How far a zone's clock is from the local one: "14 h ahead". */
function aheadText(there, here) {
    const diff = (there.get_utc_offset() - here.get_utc_offset()) / 36e8;
    if (diff === 0)
        return 'same time as here';
    const n = formatNumber(Math.abs(diff), 4);
    return `${n} h ${diff > 0 ? 'ahead' : 'behind'}`;
}

/** A time of day typed: "3pm", "15:30", "9:05 am". [hour, minute] or null. */
function parseClock(text) {
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(text.trim().toLowerCase());
    if (!m || (!m[2] && !m[3]))
        return null;
    let h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    if (m[3]) {
        if (h < 1 || h > 12)
            return null;
        h = h % 12 + (m[3].startsWith('p') ? 12 : 0);
    }
    return h < 24 && min < 60 ? [h, min] : null;
}

/** The time now in a place: "time in tokyo", "tokyo time", "what time is it in paris". */
function timeIn(t, now) {
    const m = /^(?:what )?(?:time|clock)(?: is it)? (?:in|at) (.+)$/.exec(t) ?? /^(.+) time$/.exec(t) ??
        /^(?:time|now) (.+)$/.exec(t);
    const zone = m ? zoneOf(m[1]) : null;
    if (!zone)
        return null;
    const there = now.to_timezone(zone.tz);
    const days = daysBetween(now, GLib.DateTime.new_local(there.get_year(), there.get_month(),
        there.get_day_of_month(), 0, 0, 0));
    const day = days === 0 ? '' : `${days > 0 ? 'tomorrow' : 'yesterday'}, `;
    return {
        title: timeText(there),
        subtitle: `in ${zone.name}  ·  ${day}${there.format('%A %-d %B')}  ·  ${offsetText(there)}, ${aheadText(there, now)}`,
        copy: timeText(there),
        icon: 'find-location-symbolic',
    };
}

/** A time from one zone in another: "3pm est in london", "15:00 in tokyo". */
function clockIn(t, now) {
    const m = /^(.+?)\s+(?:in|to)\s+(.+)$/.exec(t);
    if (!m)
        return null;
    const to = zoneOf(m[2]);
    if (!to)
        return null;
    const at = /^(\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?)(?:\s+(.+))?$/.exec(m[1]);
    const clock = at ? parseClock(at[1]) : null;
    const from = at?.[2] ? zoneOf(at[2]) : {tz: GLib.TimeZone.new_local(), name: 'here'};
    if (!clock || !from)
        return null;
    const fromNow = now.to_timezone(from.tz);
    const source = GLib.DateTime.new(from.tz, fromNow.get_year(), fromNow.get_month(),
        fromNow.get_day_of_month(), clock[0], clock[1], 0);
    if (!source)
        return null;
    const there = source.to_timezone(to.tz);
    const shift = daysBetween(source, GLib.DateTime.new(from.tz, there.get_year(), there.get_month(),
        there.get_day_of_month(), 0, 0, 0));
    let day = '';
    if (shift !== 0)
        day = shift > 0 ? '  ·  the next day' : '  ·  the day before';
    return {
        title: timeText(there),
        subtitle: `in ${to.name}  ·  ${timeText(source)} ${from.name}${day}`,
        copy: timeText(there),
        icon: 'find-location-symbolic',
    };
}

/**
 * The answer for a time or a date, or null. bare: whether the answer is
 * only the current time or date ("now", "today"), which ranks under an
 * app of that name.
 */
export function timeAnswer(raw) {
    const t = raw.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[?.]$/, '');
    const now = GLib.DateTime.new_now_local();
    const clockIcon = 'preferences-system-time-symbolic';
    const dateIcon = 'x-office-calendar-symbolic';

    if (['now', 'time', 'date', 'today'].includes(t)) {
        return {
            title: t === 'time' ? timeText(now) : dateText(now),
            subtitle: t === 'time' ? dateText(now) : `${timeText(now)}  ·  week ${now.get_week_of_year()}`,
            copy: t === 'time' ? timeText(now) : now.format('%Y-%m-%d'),
            icon: t === 'time' ? clockIcon : dateIcon,
            bare: true,
        };
    }
    if (/^(unix|epoch|timestamp)( time)?$/.test(t)) {
        const s = String(Math.floor(now.to_unix()));
        return {title: s, subtitle: 'Unix time now', copy: s, icon: clockIcon};
    }
    let m = /^(?:unix|epoch|timestamp) (\d{1,12})$/.exec(t);
    if (m) {
        const dt = GLib.DateTime.new_from_unix_local(Number(m[1]));
        return {title: `${dateText(dt)}, ${timeText(dt)}`, subtitle: `Unix time ${m[1]}`, copy: dt.format_iso8601(), icon: dateIcon};
    }

    const answer = timeIn(t, now) ?? clockIn(t, now);
    if (answer)
        return answer;

    // "days until dec 25", "weeks since 2026-01-01", "how many days until christmas"
    m = /^(?:how many )?(seconds|minutes|hours|days|weeks|months|years) (until|till|til|to|since|from|before|after) (.+)$/.exec(t);
    if (m) {
        const point = parseDate(m[3], now);
        if (!point)
            return null;
        const since = ['since', 'after'].includes(m[2]);
        const days = since ? daysBetween(point.dt, now) : daysBetween(now, point.dt);
        const seconds = (since ? now.difference(point.dt) : point.dt.difference(now)) / 1e6;
        const unit = m[1];
        let n;
        if (unit === 'days')
            n = days;
        else if (unit === 'weeks')
            n = days / 7;
        else if (unit === 'months')
            n = days / 30.436875;
        else if (unit === 'years')
            n = days / 365.2425;
        else
            n = seconds / {seconds: 1, minutes: 60, hours: 3600}[unit];
        const text = formatNumber(Math.round(n * 10) / 10, 8);
        return {
            title: `${text} ${Math.abs(n) === 1 ? unit.slice(0, -1) : unit}`,
            subtitle: `${since ? 'since' : 'until'} ${pointText(point)}`,
            copy: text,
            icon: dateIcon,
        };
    }

    // "3 days ago", "in 2 weeks", "2 hours from now"
    m = /^in (.+)$/.exec(t) ?? /^(.+) (?:from now|later)$/.exec(t);
    let parts = m ? parseDuration(m[1]) : null;
    let sign = 1;
    if (!parts) {
        m = /^(.+) ago$/.exec(t);
        parts = m ? parseDuration(m[1]) : null;
        sign = -1;
    }
    if (parts) {
        const timed = parts.some(([, unit]) => SECONDS[unit] < 86400);
        const point = {dt: addDuration(timed ? now : midnight(now), parts, sign), timed};
        return {
            title: pointText(point),
            subtitle: `${durationText(parts)} ${sign > 0 ? 'from now' : 'ago'}`,
            copy: timed ? point.dt.format('%Y-%m-%d %H:%M') : point.dt.format('%Y-%m-%d'),
            icon: dateIcon,
        };
    }

    // "now + 3h", "dec 25 - 2 weeks", "2026-12-25 - today"
    m = /^(.+?) ([-+−]) (.+)$/.exec(t) ?? /^(now|today|tomorrow|yesterday)\s*([-+])\s*(.+)$/.exec(t);
    if (m) {
        const a = parseDate(m[1], now);
        if (!a)
            return null;
        const minus = m[2] !== '+';
        const duration = parseDuration(m[3]);
        if (duration) {
            const timed = a.timed || duration.some(([, unit]) => SECONDS[unit] < 86400);
            const point = {dt: addDuration(a.dt, duration, minus ? -1 : 1), timed};
            return {
                title: pointText(point),
                subtitle: `${raw.trim()} =`,
                copy: timed ? point.dt.format('%Y-%m-%d %H:%M') : point.dt.format('%Y-%m-%d'),
                icon: dateIcon,
            };
        }
        const b = minus ? parseDate(m[3], now) : null;
        if (!b)
            return null;
        if (!a.timed && !b.timed) {
            const days = daysBetween(b.dt, a.dt);
            const weeks = Math.abs(days) >= 14 ? `  ·  ${formatNumber(days / 7, 3)} weeks` : '';
            return {
                title: `${days} day${Math.abs(days) === 1 ? '' : 's'}`,
                subtitle: weeks ? `${raw.trim()}${weeks}` : `${raw.trim()} =`,
                copy: String(days),
                icon: dateIcon,
            };
        }
        const seconds = a.dt.difference(b.dt) / 1e6;
        return {
            title: `${seconds < 0 ? '−' : ''}${secondsText(Math.abs(seconds))}`,
            subtitle: `${raw.trim()} =`,
            copy: String(Math.round(seconds)),
            icon: dateIcon,
        };
    }

    // A date by itself: "dec 25", "2027-01-01", "tomorrow".
    if (/\d/.test(t) || ['tomorrow', 'yesterday'].includes(t) || Object.hasOwn(HOLIDAYS, t)) {
        const point = parseDate(t, now);
        if (point) {
            const days = daysBetween(now, point.dt);
            let when = 'today';
            if (days !== 0)
                when = days > 0 ? `in ${days} day${days === 1 ? '' : 's'}` : `${-days} day${days === -1 ? '' : 's'} ago`;
            return {
                title: pointText(point),
                subtitle: `${when}  ·  week ${point.dt.get_week_of_year()}`,
                copy: point.dt.format('%Y-%m-%d'),
                icon: dateIcon,
            };
        }
    }
    return null;
}
