// Self-describing backup envelope (v2) — the format half of P2.
//
// WHY A NEW FORMAT AT ALL
// The v1 file was `hex(JSON({salt, iv, encrypted}))` with no magic and no version, and its two key
// layers were both welded to things that must not be in a long-lived backup:
//   * the outer layer's password was fine, but its KDF was whatever sealx-core happened to compile in
//     (100k), and nothing in the file declared it — so its strength could never be raised without
//     making every existing backup unreadable;
//   * the inner layer's key was SHA256('sealx-export-v1:' + sessionId + host + userId + expire), i.e.
//     one-time session metadata (including a precise expiry timestamp) baked into a file the user is
//     told to keep for years.
// Nothing could verify the file either: a bundle whose ciphertext was swapped for another wallet's
// decrypted perfectly happily and imported the wrong key.
//
// v2 states what it is, so it can be read by code that was never written against it:
//   { "magic": "SEALX-EXP", "formatVersion": 2, "createdAt": <ms|null>,
//     "wallet": { "address": "0x…" },
//     "kdf":  { "mode": "pbkdf2-sha256", "iterations": 600000, "salt": "<32 hex>" },
//     "cipher": { "alg": "AES-GCM", "iv": "<12 bytes b64>", "ct": "<b64>" } }
//
// Design rules, each answering one of the failures above:
//   1. Plain JSON text, NOT hex-wrapped. "Self-describing" has to be checkable by a human: `head -c 80`
//      on the file must show the magic. (v1 files stay readable; see classifyBackup.)
//   2. The KDF mode and iteration count are in the file, so raising them later is a *file-level*
//      decision — the reader uses what the file says, not what the current build happens to prefer.
//   3. The inner payload is the wallet itself ({ privateKey, address }), keyed directly by the
//      recovery password — no session ids, no expiry, nothing that expires. A backup made today and a
//      backup made in two years are read by the same code.
//   4. The header is authenticated (AES-GCM additional data), and the decrypted address must equal the
//      header's. A swapped ciphertext, an edited address, or a truncated file is rejected instead of
//      imported.
//   5. Unknown magic / version / kdf mode is a HARD error with its own code. The old reader's MD5
//      fallback "helpfully" tried a second cipher on any failure; that cost ~3× PBKDF2 per wrong
//      guess and made a corrupt file look like a wrong password. No silent fallbacks here.
//
// What v2 deliberately does NOT change: the recovery password is still the only secret, and it is
// still *derived* in the panel (`hashPinLegacy(tpPin)`, install-independent so the file survives a
// reinstall). The envelope key is PBKDF2(that material, salt, iterations) — the per-install pepper
// never enters it (see docs/wallet-kdf-migration.md).

/** First bytes of every v2 file. Readable in any text editor. */
export const BACKUP_MAGIC = 'SEALX-EXP'

/** Bump this when the STRUCTURE changes; unknown versions are rejected, never guessed at. */
export const BACKUP_FORMAT_VERSION = 2

/** Only KDF this format defines. A file claiming anything else is refused, not speculated about. */
export const BACKUP_KDF_MODE = 'pbkdf2-sha256'

/** 6× the v1 work factor. Safe to raise BECAUSE the file carries the number it was written with. */
export const BACKUP_ITERATIONS = 600_000

/** What the ciphertext contains. Stated so a future reader can refuse what it does not understand. */
export const BACKUP_PLAINTEXT = 'wallet-json'

/**
 * The v1 inner-layer key prefix. v1 welded session metadata into the key an export's record was
 * encrypted under, so READERS of v1 must reproduce it exactly — including v2 EXPORTERS, who have to
 * open a v1-shaped record before they can re-wrap its key into a session-free envelope.
 *
 * It lives here, with the format, rather than in the code that happens to call it: that is what makes
 * "v1 can still be opened" a format property instead of two implementations that must agree by luck.
 */
export const BACKUP_INNER_V1_PREFIX = 'sealx-export-v1'

/**
 * The exact string v1 hashed for its inner-layer key (SHA256 of this, hex).
 * @param {{sessionId?: string, host?: string, userId?: string, expire?: number}} session
 * @returns {string}
 */
export const v1InnerKeyMaterial = (session) =>
    `${BACKUP_INNER_V1_PREFIX}:${session?.sessionId}:${session?.host ?? ''}:${session?.userId ?? ''}:${session?.expire}`

// The floor is 100k — v1's own work factor. v2 files always WRITE 600k (BACKUP_ITERATIONS), and the
// header is authenticated as AES-GCM additionalData (so a file's count cannot be downgraded without
// breaking decryption anyway); this floor only refuses a file that was born weaker than any SealX
// reader ever produced. A low value here would let another tool mint a v2-shaped file the reader
// happily accepts and brute-forces offline.
export const MIN_BACKUP_ITERATIONS = 100_000
export const MAX_BACKUP_ITERATIONS = 10_000_000

/**
 * Stable error codes. They cross the message bridge (where classes do not survive), so the panel can
 * say WHY a file was refused instead of the old catch-all "Temporary code error".
 */
export const BACKUP_ERROR_CODES = Object.freeze([
    /** Not a SealX backup at all, or one from a newer format than this build understands. */
    'unsupported-format',
    /** Structurally broken: bad base64, wrong IV length, missing fields, edited header. */
    'corrupted',
    /** Authenticates but does not decrypt: wrong recovery password. */
    'wrong-password',
    /** Decrypted, but the payload's address is not the one the header declared. */
    'address-mismatch',
])

const HEX_RE = /^[0-9a-fA-F]+$/

const toB64 = (bytes) => btoa(String.fromCharCode(...bytes))
const fromB64 = (s) => {
    const bin = atob(s)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    return bytes
}

const bytesToHex = (bytes) =>
    Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')

/** Platform CSPRNG. Injectable so the format can be unit-tested deterministically; never Math.random. */
const defaultRandom = (length) => {
    const webcrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
    if (!webcrypto || typeof webcrypto.getRandomValues !== 'function') {
        throw new Error('No cryptographically secure random source is available')
    }
    const out = new Uint8Array(length)
    webcrypto.getRandomValues(out)
    return out
}

/** An unconditional self-test: if AES-GCM additionalData is not honoured, every byte of tamper
 *  evidence in this file is fiction. Every v2 operation awaits {@link ensureAeadWorks} before it
 *  touches AES-GCM, so a runtime that fails the probe still fails closed. */
const REQUIRED_ROUND_TRIP = 'sealx-backup-v2-selftest-payload'
const REQUIRED_SALT = '0123456789abcdef0123456789abcdef'
async function assertAeadWorks() {
    try {
        const key = await crypto.subtle.importKey(
            'raw', new TextEncoder().encode(REQUIRED_ROUND_TRIP), { name: 'PBKDF2' }, false, ['deriveKey'],
        )
        const aes = await crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: new TextEncoder().encode(REQUIRED_SALT), iterations: MIN_BACKUP_ITERATIONS, hash: 'SHA-256' },
            key,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt'],
        )
        const iv = new Uint8Array(12)
        const ct = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('aad-a') },
            aes,
            new TextEncoder().encode(REQUIRED_ROUND_TRIP),
        )
        let opened = null
        try {
            opened = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('aad-b') }, aes, ct,
            )
        } catch {
            opened = null
        }
        if (opened) throw new Error('AES-GCM additionalData is not enforced in this runtime')
    } catch (error) {
        if (error && error.message === 'AES-GCM additionalData is not enforced in this runtime') throw error
        throw new Error(`backup-v2 requires WebCrypto AES-GCM: ${error?.message ?? error}`)
    }
}
// The probe CANNOT run as a top-level `await`: this module is reachable from the background service
// worker, and Chrome forbids top-level await in SW scripts outright — the registration fails with
// "Service worker registration failed. Status code: 3" and the WHOLE background (bind, sign, login)
// never starts. So the probe is lazy: started on first v2 use, and its promise (including a
// rejection — a runtime that fails this test fails every operation, not just the first) is shared.
let aeadProbe = null
const ensureAeadWorks = () => {
    if (aeadProbe === null) aeadProbe = assertAeadWorks()
    return aeadProbe
}

/** Error carrying a stable `code` from {@link BACKUP_ERROR_CODES}. */
export class BackupError extends Error {
    constructor(code, message) {
        super(message)
        this.name = 'BackupError'
        this.code = code
    }
}

const fail = (code, message) => {
    throw new BackupError(code, message)
}

async function deriveKey(secret, saltHex, iterations) {
    const enc = new TextEncoder()
    const material = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'PBKDF2' }, false, ['deriveKey'])
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode(saltHex), iterations, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    )
}

/**
 * The bytes the header is authenticated with. Built ONLY from fields that must not be tampered with,
 * in a fixed order — the decoder recomputes it from what it just read, so any edit to magic, version,
 * KDF settings, declared plaintext or wallet address breaks decryption instead of going unnoticed.
 * (Values the attacker is free to change without harm — createdAt — are deliberately excluded.)
 */
export const buildHeaderAad = (env) =>
    [
        env.magic,
        env.formatVersion,
        env.kdf?.mode,
        env.kdf?.iterations,
        env.kdf?.salt,
        env.plaintext,
        env.wallet?.address,
    ].join('|')

// --- file integrity (a plain checksum, NOT authenticity) ---
//
// The canonical bytes over the WHOLE file: every field that must not change, including the ciphertext
// (which the GCM additionalData above cannot cover — the ciphertext is computed FROM that AAD, so
// binding the ciphertext into it would be circular). This is a SHA-256 CHECKSUM, not a MAC and not a
// key: an attacker who edits the file can recompute it freely, so it decides NOTHING about security
// (GCM still gates decryption, unchanged). Its only job is to let a DAMAGED file be told apart from a
// wrong password: a byte-flipped or truncated ciphertext fails here as 'corrupted' BEFORE any PBKDF2
// is spent, instead of surfacing as an indistinguishable "wrong password" after ~1.9M rounds.
const buildIntegrityInput = (env) =>
    [
        env.magic,
        env.formatVersion,
        env.createdAt,
        env.wallet?.address,
        env.kdf?.mode,
        env.kdf?.iterations,
        env.kdf?.salt,
        env.cipher?.alg,
        env.cipher?.iv,
        env.cipher?.ct,
        env.plaintext,
    ].join('|')

const sha256Hex = async (str) =>
    bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))))

const computeBackupIntegrity = (env) => sha256Hex(buildIntegrityInput(env))

const verifyIntegrity = async (env) => {
    if (typeof env.integrity !== 'string' || !HEX_RE.test(env.integrity)) {
        fail('corrupted', 'Backup has no integrity checksum.')
    }
    if ((await computeBackupIntegrity(env)) !== env.integrity.toLowerCase()) {
        fail('corrupted', 'Backup integrity check failed — the file looks damaged.')
    }
}

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Which generation is this file? Non-destructive: it never decrypts and never throws.
 *
 * 'unsupported' is its own answer on purpose: a file carrying OUR magic at a DIFFERENT version comes
 * from a build newer than this one, and the caller must be able to say "this backup needs a newer
 * SealX", not "wrong password". Everything else that merely looks like JSON is 'unknown'.
 *
 * @param {unknown} serialized the raw file contents
 * @returns {'v2'|'v1'|'unsupported'|'unknown'}
 */
export function classifyBackup(serialized) {
    if (typeof serialized !== 'string') return 'unknown'
    const text = serialized.trim()
    if (text.startsWith('{')) {
        let parsed
        try {
            parsed = JSON.parse(text)
        } catch {
            return 'unknown'
        }
        if (isPlainObject(parsed) && parsed.magic === BACKUP_MAGIC) {
            return parsed.formatVersion === BACKUP_FORMAT_VERSION ? 'v2' : 'unsupported'
        }
        return 'unknown'
    }
    // v1: hex(JSON({salt, iv, encrypted})) — the only other shape that ever shipped.
    if (text.length >= 2 && text.length % 2 === 0 && HEX_RE.test(text)) return 'v1'
    return 'unknown'
}

/**
 * Encrypt `{ privateKey, address }` into a v2 file.
 *
 * @param {{ privateKey: string, address: string, passwordMaterial: string, createdAt?: number|null,
 *           random?: (length: number) => Uint8Array, iterations?: number }} opts
 * @returns {Promise<string>} the file's text (JSON)
 */
export async function encodeBackupV2(opts) {
    await ensureAeadWorks()
    const privateKey = typeof opts?.privateKey === 'string' ? opts.privateKey : ''
    const address = typeof opts?.address === 'string' ? opts.address : ''
    const passwordMaterial = typeof opts?.passwordMaterial === 'string' ? opts.passwordMaterial : ''
    if (!privateKey) throw new Error('encodeBackupV2: privateKey is required')
    if (!address) throw new Error('encodeBackupV2: address is required')
    if (!passwordMaterial) throw new Error('encodeBackupV2: passwordMaterial is required')

    const iterations = opts.iterations ?? BACKUP_ITERATIONS
    if (!Number.isInteger(iterations) || iterations < MIN_BACKUP_ITERATIONS || iterations > MAX_BACKUP_ITERATIONS) {
        throw new Error('encodeBackupV2: implausible iteration count')
    }

    const random = opts.random || defaultRandom
    const salt = bytesToHex(random(16))
    const iv = random(12)
    const header = {
        magic: BACKUP_MAGIC,
        formatVersion: BACKUP_FORMAT_VERSION,
        createdAt: typeof opts.createdAt === 'number' ? opts.createdAt : null,
        wallet: { address },
        kdf: { mode: BACKUP_KDF_MODE, iterations, salt },
        cipher: { alg: 'AES-GCM' },
        plaintext: BACKUP_PLAINTEXT,
    }

    const key = await deriveKey(passwordMaterial, salt, iterations)
    const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(buildHeaderAad(header)) },
        key,
        new TextEncoder().encode(JSON.stringify({ privateKey, address })),
    )

    const encoded = {
        magic: header.magic,
        formatVersion: header.formatVersion,
        createdAt: header.createdAt,
        wallet: header.wallet,
        kdf: header.kdf,
        cipher: { alg: header.cipher.alg, iv: toB64(iv), ct: toB64(new Uint8Array(ct)) },
        plaintext: header.plaintext,
    }
    // A checksum over the whole file (see computeBackupIntegrity) so a later byte-flip or truncation
    // is reported as 'corrupted' rather than as an unresolvable 'wrong-password'. Not security.
    encoded.integrity = await computeBackupIntegrity(encoded)
    return JSON.stringify(encoded)
}

/**
 * Decrypt and verify a v2 file. Returns the wallet only after its address matches the header.
 *
 * @param {string} serialized
 * @param {string} passwordMaterial install-independent recovery-password material
 * @returns {Promise<{ privateKey: string, address: string }>}
 * @throws {BackupError} code ∈ BACKUP_ERROR_CODES
 */
export async function decodeBackupV2(serialized, passwordMaterial) {
    await ensureAeadWorks()
    if (typeof passwordMaterial !== 'string' || !passwordMaterial) {
        fail('corrupted', 'No recovery password material supplied.')
    }

    let env
    try {
        env = JSON.parse(typeof serialized === 'string' ? serialized.trim() : '')
    } catch {
        fail('corrupted', 'Backup is not valid JSON.')
    }
    if (!isPlainObject(env)) fail('corrupted', 'Backup is not a JSON object.')

    // Format first: a file from a future version is not "corrupt", it is unreadable BY US, and saying
    // so is the whole point of a magic + version pair.
    if (env.magic !== BACKUP_MAGIC) fail('unsupported-format', `Unknown backup magic: ${String(env.magic)}`)
    if (env.formatVersion !== BACKUP_FORMAT_VERSION) {
        fail('unsupported-format', `Unsupported backup formatVersion: ${String(env.formatVersion)}`)
    }
    if (!isPlainObject(env.kdf) || env.kdf.mode !== BACKUP_KDF_MODE) {
        fail('unsupported-format', `Unsupported key derivation: ${String(env.kdf?.mode)}`)
    }
    if (!isPlainObject(env.wallet) || typeof env.wallet.address !== 'string' || !env.wallet.address) {
        fail('corrupted', 'Backup header has no wallet address.')
    }
    if (env.plaintext !== BACKUP_PLAINTEXT) {
        fail('unsupported-format', `Unsupported payload kind: ${String(env.plaintext)}`)
    }
    const iterations = env.kdf.iterations
    if (!Number.isInteger(iterations) || iterations < MIN_BACKUP_ITERATIONS || iterations > MAX_BACKUP_ITERATIONS) {
        fail('corrupted', `Implausible iteration count: ${String(iterations)}`)
    }
    if (typeof env.kdf.salt !== 'string' || !HEX_RE.test(env.kdf.salt) || env.kdf.salt.length < 16) {
        fail('corrupted', 'Backup has an unusable salt.')
    }
    if (!isPlainObject(env.cipher) || env.cipher.alg !== 'AES-GCM') {
        fail('unsupported-format', `Unsupported cipher: ${String(env.cipher?.alg)}`)
    }

    let iv
    let ct
    try {
        iv = fromB64(env.cipher.iv)
        ct = fromB64(env.cipher.ct)
    } catch {
        fail('corrupted', 'Backup ciphertext is not valid base64.')
    }
    if (iv.length !== 12) fail('corrupted', `Invalid IV length: expected 12 bytes, got ${iv.length}`)
    // A GCM authentication tag is 128 bits, so a ciphertext shorter than that cannot be one — this
    // is structural, which means a truncated file can be reported as corruption rather than being
    // indistinguishable from a wrong password. (Nothing shorter can ever be written: the payload is
    // the JSON wallet, far longer than the tag.)
    if (ct.length < 16) fail('corrupted', `Ciphertext is too short to be authentic: ${ct.length} bytes`)

    // Integrity (damage detection, NOT authenticity — see computeBackupIntegrity): a byte-flipped or
    // truncated file is reported as 'corrupted' here, BEFORE the expensive key derivation, instead of
    // surfacing as an indistinguishable wrong-password. A forged file that recomputes the checksum
    // still fails GCM decryption below, so this adds no oracle.
    await verifyIntegrity(env)

    const key = await deriveKey(passwordMaterial, env.kdf.salt, iterations)
    let plaintext
    try {
        const bytes = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(buildHeaderAad(env)) },
            key,
            ct,
        )
        plaintext = new TextDecoder().decode(bytes)
    } catch {
        // GCM authenticates: reaching here means either the password is wrong or the header was
        // edited. We cannot tell those apart, and the user's actionable response is the same (check
        // the password / get a fresh file), so it is one code.
        fail('wrong-password', 'Backup did not authenticate with the supplied recovery password.')
    }

    let payload
    try {
        payload = JSON.parse(plaintext)
    } catch {
        fail('corrupted', 'Backup payload is not valid JSON.')
    }
    if (!isPlainObject(payload) || typeof payload.privateKey !== 'string' || !payload.privateKey) {
        fail('corrupted', 'Backup payload has no private key.')
    }
    if (payload.address !== env.wallet.address) {
        // The header is authenticated, so reaching this means the writer disagreed with itself — but
        // it also means the caller must not import a key under the wrong identity.
        fail('address-mismatch', 'Backup wallet address does not match the decrypted key.')
    }

    return { privateKey: payload.privateKey, address: payload.address }
}

/** True when an error came from this module's decoders (used to map codes at the boundary). */
export const isBackupError = (err) => err instanceof BackupError || (!!err && typeof err === 'object' && err.name === 'BackupError')

/** A code for anything that came out of decoding, defaulting to 'corrupted'. */
export const backupErrorCode = (err) =>
    (isBackupError(err) && typeof err.code === 'string') ? err.code : 'corrupted'
