// Pure recovery-password policy for BACKUP EXPORT. Not the login PIN (see P3 / pin-policy).
//
// Why this exists: the export envelope's ONLY secret is this password. The per-install pepper is
// deliberately kept out of the bundle key (docs/wallet-kdf-migration.md) so a backup survives a
// reinstall, which means nothing but the password stands between a stolen `sealx.key` file and the
// private key — offline, on the attacker's own hardware, with no throttle, no lockout and no expiry.
// The old rule ("at least 6 characters") is ~40 bits: reachable by exactly the kind of attacker who
// steals a crypto backup, and the guess can be repeated forever. So the export screen generates one
// from the CSPRNG (~116 bits) by default, and the hand-written path is only accepted when it clears
// the floor below.
//
// Import deliberately keeps NO minimum: backups written under the old rule must stay restorable
// forever, or this "security improvement" would brick people's only copy of their key.

/** Default length of a generated password: 20 × log2(56) ≈ 116 bits. */
export const GENERATED_LENGTH = 20

/** Floor for a hand-written password. Below this we refuse the custom path outright. */
export const MIN_RECOVERY_LENGTH = 12

/**
 * Alphabet used for generated passwords: confusable characters removed.
 * Dropped: I, O, l, o, 0 and 1 — the families that get mis-copied, because this string is expected
 * to be stored offline and possibly written down, and one mis-copied character makes the backup
 * permanently un-openable. 'i' survives because every character it could be confused with
 * ('I', 'l', '1') is out of the set.
 * 24 + 24 + 8 = 56 symbols ⇒ 20 characters ≈ 116 bits. No modulo bias: see `generateRecoveryPassword`.
 */
export const GENERATED_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'

/** Substrings that make a password a dictionary hit for a wallet backup, checked case-insensitively. */
const FORBIDDEN_SUBSTRINGS = ['password', 'passw0rd', 'sealx', 'recovery', 'backup', 'wallet', 'secret']

/** Whole values that pass every structural rule and are still the first thing an attacker tries. */
const COMMON_PASSWORDS = new Set([
    '123456789012', '1234567890123', 'abcdefghijkl', 'abcdefghijklmnopqrst',
    'qwertyuiop1234', 'qwertyasdfgh', 'letmeinletmein', 'iloveyouiloveyou',
    'trustno1trustno1', 'welcome1welcome1', 'changeme123456', 'summer2024winter',
    'monkeymonkey12', 'dragon1234dragon', 'sunshine12345678', 'princess12345678',
    'football12345678', 'baseball12345678', 'superman12345678', 'batman12345678',
    'abcabcabcabcabca', 'aaaa1111bbbb2222', 'zaq12wsx3edc4rfv',
])

/** Home-row runs; a 4-char window of any of these is a keyboard pattern, not entropy. */
const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']

const CLASS_LOWER = /[a-z]/
const CLASS_UPPER = /[A-Z]/
const CLASS_DIGIT = /[0-9]/
const CLASS_SYMBOL = /[^a-zA-Z0-9]/

/** Bits of a score that are worth showing; 4 ≈ a generated password. */
const SCORE_THRESHOLDS = [45, 60, 75, 90]

/**
 * Human copy per reason code, kept next to the rule so the UI cannot silently drop one.
 * Exported so a test can assert every emitted code has copy.
 */
export const RECOVERY_REASON_COPY = Object.freeze({
    empty: 'Enter a recovery password.',
    'too-short': `A recovery password must be at least ${MIN_RECOVERY_LENGTH} characters.`,
    'not-mixed': 'Mix at least three kinds of characters: lower case, UPPER CASE, digits and symbols.',
    common: 'That is a well-known password. Pick something nobody would guess.',
    repeated: 'Avoid long runs of the same character.',
    sequence: 'Avoid runs like abc or 123 — they carry almost no entropy.',
    'keyboard-row': 'Avoid keyboard rows such as qwerty.',
    predictable: 'Avoid common words related to wallets or passwords.',
    'leading-space': 'Remove the leading space — a copied password must not depend on invisible characters.',
    'trailing-space': 'Remove the trailing space — a copied password must not depend on invisible characters.',
    'not-plain-ascii': 'Use plain ASCII only — an invisible, accented, or look-alike character cannot be re-typed exactly, which would make the backup un-openable.',
})

/** Count how many of the four character classes a value uses. */
const classCount = (value) => {
    let n = 0
    if (CLASS_LOWER.test(value)) n += 1
    if (CLASS_UPPER.test(value)) n += 1
    if (CLASS_DIGIT.test(value)) n += 1
    if (CLASS_SYMBOL.test(value)) n += 1
    return n
}

/** Longest ascending/descending run by character code (case-folded), e.g. 'abcd' or '4321'. */
const longestRun = (value) => {
    const folded = value.toLowerCase()
    let best = 1
    let up = 1
    let down = 1
    for (let i = 1; i < folded.length; i += 1) {
        const d = folded.charCodeAt(i) - folded.charCodeAt(i - 1)
        up = d === 1 ? up + 1 : 1
        down = d === -1 ? down + 1 : 1
        best = Math.max(best, up, down)
    }
    return folded.length === 0 ? 0 : best
}

/** Longest single-character streak, e.g. 'aaaa' → 4. */
const longestRepeat = (value) => {
    let best = 1
    let run = 1
    for (let i = 1; i < value.length; i += 1) {
        run = value[i] === value[i - 1] ? run + 1 : 1
        if (run > best) best = run
    }
    return value.length === 0 ? 0 : best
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
 * Rough entropy estimate used only for the strength meter: length × log2(size of the character
 * pools actually present). It measures the *shape* of the string, not how unpredictable a human
 * made it, which is why `evaluateRecoveryPassword` also rejects the dictionary/pattern cases.
 */
export function estimateBits(value) {
    if (typeof value !== 'string' || value.length === 0) return 0
    let pool = 0
    if (CLASS_LOWER.test(value)) pool += 26
    if (CLASS_UPPER.test(value)) pool += 26
    if (CLASS_DIGIT.test(value)) pool += 10
    if (CLASS_SYMBOL.test(value)) pool += 32
    return Math.round(value.length * Math.log2(pool))
}

/** 0–4 for the meter (4 ≈ what we generate). */
export function strengthScore(bits) {
    let score = 0
    for (const threshold of SCORE_THRESHOLDS) {
        if (bits >= threshold) score += 1
    }
    return score
}

/**
 * The floor a hand-written recovery password must clear. Advisory copy lives in
 * {@link RECOVERY_REASON_COPY}; `reasons` carries stable codes so tests and the UI agree.
 *
 * Deliberately a wall for the *custom* path only: the UI can always fall back to a generated
 * password, so refusing a weak one never blocks an export.
 *
 * @param {unknown} value
 * @returns {{ ok: boolean, length: number, classes: number, bits: number, score: number, reasons: string[] }}
 */
export function evaluateRecoveryPassword(value) {
    const reasons = []
    const raw = typeof value === 'string' ? value : ''

    if (raw.length === 0) {
        return { ok: false, length: 0, classes: 0, bits: 0, score: 0, reasons: ['empty'] }
    }

    // Invisible characters are the classic "I copied it but it won't import" failure, and this
    // password can never be reset — reject rather than silently trim.
    if (/^\s/.test(raw)) reasons.push('leading-space')
    if (/\s$/.test(raw)) reasons.push('trailing-space')

    // Anything outside printable ASCII (U+0020–U+007E): a non-breaking space, an accented/decomposed
    // letter, or a Unicode look-alike (Cyrillic "а" for Latin "a"). The envelope key is derived from
    // the EXACT string, so these must be refused, not NFC-normalized — normalizing would key the
    // backup under a string the user can never reproduce. (This also subsumes a non-NFC value: every
    // decomposed form needs a non-ASCII combining mark.)
    if (/[^\x20-\x7e]/.test(raw)) reasons.push('not-plain-ascii')

    if (raw.length < MIN_RECOVERY_LENGTH) reasons.push('too-short')

    const classes = classCount(raw)
    if (classes < 3) reasons.push('not-mixed')
    if (longestRepeat(raw) >= 4) reasons.push('repeated')
    if (longestRun(raw) >= 4) reasons.push('sequence')
    if (hasKeyboardRow(raw)) reasons.push('keyboard-row')

    const folded = raw.toLowerCase()
    if (COMMON_PASSWORDS.has(folded)) reasons.push('common')
    if (FORBIDDEN_SUBSTRINGS.some((word) => folded.includes(word))) reasons.push('predictable')

    const bits = estimateBits(raw)
    return {
        ok: reasons.length === 0,
        length: raw.length,
        classes,
        bits,
        score: strengthScore(bits),
        reasons,
    }
}

/** Sentence for a reason code (falls back to the code so nothing renders blank). */
export function recoveryPasswordCopy(code) {
    return RECOVERY_REASON_COPY[code] || 'This password is not strong enough to protect a backup.'
}

/**
 * Uniformly picks `length` characters from {@link GENERATED_CHARSET} using the platform CSPRNG.
 *
 * Rejection sampling, not a raw `byte % charset.length`: 256 is not a multiple of the alphabet size,
 * so a naive modulo makes some characters more likely than others. There is NO fallback to a
 * non-cryptographic generator — if no CSPRNG is reachable this throws, because a predictable
 * "random" backup password is worse than a visible failure at export time.
 *
 * @param {{ length?: number, random?: (buffer: Uint8Array) => Uint8Array }} [options]
 * @returns {string}
 */
export function generateRecoveryPassword(options = {}) {
    const length = options.length === undefined ? GENERATED_LENGTH : options.length
    if (!Number.isInteger(length) || length < MIN_RECOVERY_LENGTH) {
        throw new Error(`Recovery password length must be an integer >= ${MIN_RECOVERY_LENGTH}`)
    }

    const fill = options.random || csprngFill()
    const charset = GENERATED_CHARSET
    // Largest multiple of the alphabet size that fits in a byte: anything above is rejected.
    const acceptUpTo = 256 - (256 % charset.length)
    let out = ''
    // Bounded so a hostile/broken random source cannot hang the export screen.
    for (let batch = 0; out.length < length && batch < 64; batch += 1) {
        const bytes = fill(new Uint8Array(64))
        for (let i = 0; i < bytes.length && out.length < length; i += 1) {
            if (bytes[i] < acceptUpTo) out += charset[bytes[i] % charset.length]
        }
    }
    if (out.length !== length) throw new Error('Random source did not yield enough bytes')
    return out
}

/** @returns {(buffer: Uint8Array) => Uint8Array} */
function csprngFill() {
    const webcrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
    if (!webcrypto || typeof webcrypto.getRandomValues !== 'function') {
        throw new Error('No cryptographically secure random source is available')
    }
    return (buffer) => webcrypto.getRandomValues(buffer)
}
