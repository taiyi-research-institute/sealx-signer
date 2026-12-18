// Pure PIN-strength policy for the LOGIN PIN (6 characters, letters + digits).
//
// The PIN is deliberately short — the product decided 6 characters is what a user can actually
// remember, and the pepper/KDF/throttle carry the rest of the load. That framing matters for what
// this module can and cannot do:
//
//   * a 6-digit PIN is 10^6 = ~20 bits, a 6-character mixed-case alphanumeric one is 62^6 = ~35.7
//     bits. Neither is generous, so the goal here is not "make it long enough" (impossible by
//     design) but "never let it be one of the handful of values an attacker tries first";
//   * it therefore guides, it does not gate: `weak` costs the user one extra confirmation, and they
//     may always proceed. Blocking would just push people onto paper, which is worse.
//
// The PIN is CASE-SENSITIVE end to end (`hashPin` hashes what was typed, the input never
// case-folds). test/pin-policy.test.mjs pins both the input normalization and the derived identity,
// because a silent mobile auto-capitalize would otherwise turn unlock into "wrong PIN" forever.

/** The PIN is exactly this many characters; the panel auto-submits at this length. */
export const PIN_LENGTH = 6

/** Values that pass every structural rule and are still in the first page of any wordlist. */
export const COMMON_WORDS = [
    '000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888',
    '999999', '123456', '654321', '123123', '112233', '001122', '121212', '123321', '111222',
    '223344', '696969', 'abc123', '123abc', 'a1b2c3', 'abcdef', 'fedcba', 'qwerty', 'asdfgh',
    'zxcvbn', 'password', 'monkey', 'dragon', 'sunshine', 'princess', 'football', 'baseball',
    'iloveyou', 'trustno1', 'welcome', 'admin123', 'letmein', '000001', '999998', 'qwertyuiop',
]

/**
 * A 6-character PIN can be the head of a longer wordlist entry, so match on the first six
 * characters too — 'passwo' (from "password") is exactly what people type when a field is short.
 */
const COMMON_PINS = new Set(
    COMMON_WORDS.flatMap((word) => [word.slice(0, PIN_LENGTH), word.slice(0, PIN_LENGTH).toLowerCase()]),
)

/** Keyboard rows; any 4-character window of these is a pattern, not a choice. */
const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']

/**
 * Rules that mean "this PIN has almost no entropy". Anything here is `weak` and costs a
 * confirmation. Rules outside this list only downgrade to `fair`.
 */
const WEAK_REASONS = ['empty', 'short', 'same-char', 'sequence', 'keyboard-row', 'repeated', 'common']

/** Human copy, kept next to the rules so the UI cannot render an unknown code as a blank line. */
export const PIN_REASON_COPY = Object.freeze({
    empty: 'Enter a PIN.',
    short: `A PIN is exactly ${PIN_LENGTH} characters.`,
    'same-char': 'Every character is the same.',
    sequence: 'Characters run in order (like 1234 or abcd) — the first thing anyone guesses.',
    'keyboard-row': 'It follows a keyboard row (like qwerty).',
    repeated: 'It repeats a short pattern (like ababab or 9999).',
    'short-run': 'It contains a tripled character, which people do type.',
    common: 'It is a well-known PIN or word.',
    'single-class': `Mixing digits with upper and lower case letters makes a ${PIN_LENGTH}-character PIN far harder to guess.`,
})

/**
 * The one place the 6-character / alphanumeric-only rule lives. The PIN boxes enforce it while
 * typing and report what was discarded, so a pasted value can never be silently mangled into a
 * different secret than the one the user meant.
 *
 * @param {unknown} raw
 * @returns {{ value: string, dropped: boolean }}
 */
export function sanitizePin(raw) {
    const text = typeof raw === 'string' ? raw : ''
    const value = text.replace(/[^a-zA-Z0-9]/g, '').slice(0, PIN_LENGTH)
    return { value, dropped: value !== text }
}

const classCount = (value) => (
    (/[a-z]/.test(value) ? 1 : 0)
    + (/[A-Z]/.test(value) ? 1 : 0)
    + (/[0-9]/.test(value) ? 1 : 0)
)

/** Longest ascending/descending run by character code, case-folded (1234, dcba). */
const longestRun = (value) => {
    const folded = value.toLowerCase()
    let best = 1
    let up = 1
    let down = 1
    for (let i = 1; i < folded.length; i += 1) {
        const d = folded.charCodeAt(i) - folded.charCodeAt(i - 1)
        up = d === 1 ? up + 1 : 1
        down = d === -1 ? down + 1 : 1
        if (up > best) best = up
        if (down > best) best = down
    }
    return folded.length === 0 ? 0 : best
}

/** Longest single-character streak (aaaa). */
const longestRepeat = (value) => {
    let best = 1
    let run = 1
    for (let i = 1; i < value.length; i += 1) {
        run = value[i] === value[i - 1] ? run + 1 : 1
        if (run > best) best = run
    }
    return value.length === 0 ? 0 : best
}

/**
 * 'ababab' (2-unit) and 'abcabc' (3-unit) — a short unit tiled across the whole PIN. A 6-character
 * space is small enough that these carry a fraction of the entropy they appear to.
 */
const isPatternTile = (value) => {
    if (value.length !== PIN_LENGTH) return false
    for (const unitLength of [2, 3]) {
        const unit = value.slice(0, unitLength)
        if (new Set(unit).size === 1) continue // already same-char
        let tiled = true
        for (let i = unitLength; i < value.length; i += 1) {
            if (value[i] !== unit[i % unitLength]) tiled = false
        }
        if (tiled) return true
    }
    return false
}

const hasKeyboardRow = (value) => {
    const folded = value.toLowerCase()
    return KEYBOARD_ROWS.some((row) => {
        for (let i = 0; i + 4 <= row.length; i += 1) {
            if (folded.includes(row.slice(i, i + 4))) return true
        }
        return false
    })
}

/**
 * Rate a PIN. Returns stable reason codes (copy in {@link PIN_REASON_COPY}) and a level:
 * `weak` (show it, require an explicit "use it anyway"), `fair` (show it, no dialog),
 * `strong` (say nothing).
 *
 * @param {unknown} raw
 * @returns {{ level: 'weak'|'fair'|'strong', reasons: string[], classes: number, complete: boolean }}
 */
export function evaluatePin(raw) {
    const { value } = sanitizePin(raw)
    const reasons = []

    if (value.length === 0) reasons.push('empty')
    else if (value.length < PIN_LENGTH) reasons.push('short')

    if (value.length > 0) {
        const run = longestRepeat(value)
        if (run >= value.length && value.length >= 3) reasons.push('same-char')
        else if (longestRun(value) >= 4) reasons.push('sequence')
        if (hasKeyboardRow(value)) reasons.push('keyboard-row')
        if (isPatternTile(value) || run >= 4) reasons.push('repeated')
        else if (run >= 3) reasons.push('short-run')
        if (COMMON_PINS.has(value) || COMMON_PINS.has(value.toLowerCase())) reasons.push('common')
    }

    const classes = classCount(value)
    const complete = value.length === PIN_LENGTH
    if (complete && classes < 3) reasons.push('single-class')

    // Any hard reason needs a confirmation; any remaining reason is worth a line of advice but no
    // dialog. `complete` stays out of the level so the UI can suppress mid-typing noise itself.
    let level = 'strong'
    if (reasons.some((r) => WEAK_REASONS.includes(r))) level = 'weak'
    else if (reasons.length > 0) level = 'fair'

    return { level, reasons, classes, complete }
}

/** Sentence for one reason code. */
export function pinReasonCopy(code) {
    return PIN_REASON_COPY[code] || 'This PIN is easy to guess.'
}

/**
 * The advisory line for the PIN screens: the strongest reason only (one line, not a wall of text),
 * in weak > common > sequence/keyboard/repeated > single-class order.
 * @param {{ level: string, reasons: string[] }} evaluation
 */
export function pinAdvice(evaluation) {
    if (!evaluation || evaluation.level === 'strong') return ''
    const priority = ['same-char', 'common', 'sequence', 'keyboard-row', 'repeated', 'short-run', 'single-class', 'short', 'empty']
    const pick = priority.find((code) => evaluation.reasons.includes(code))
    return pick ? pinReasonCopy(pick) : 'This PIN is easy to guess.'
}
