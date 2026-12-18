// Per-install random pepper (replaces the public build-time pepper).
//
// WHY: the old pepper was a committed, publicly-known literal, so an attacker could precompute
// `SHA256(pin + pepper)` once and match every user at scale. A pepper generated once per install
// makes the password input unique per installation: any brute force is per-victim and
// post-compromise. This kills the cross-user precomputation attack; it does NOT (and cannot)
// protect against a full copy of the extension profile, where the pepper and the ciphertext sit
// in the same place — that threat is handled by PIN entropy + the 600k KDF + the PIN throttle.
//
// Storage: chrome.storage.local (durable across extension updates/restarts), plaintext, 64 hex.
// A wrapped/non-extractable key was considered and rejected: hashPin runs in the panel context
// (core/background) with CryptoJS over the pepper string, so a non-extractable CryptoKey cannot
// be fed to it — and wrapping with a key that lives in the same store buys nothing against
// profile-copy. See docs/wallet-kdf-migration.md and SECURITY.md.
//
// Pure-ish module (injectable storage + random) so it is unit-testable without chrome.

export const PEPPER_STORAGE_KEY = 'sealx:install-pepper'
export const PEPPER_BYTES = 32
export const PEPPER_HEX_LENGTH = PEPPER_BYTES * 2

/**
 * The HISTORICAL public pepper. Kept here (not only in core/background) so background-side
 * modules (crypto.ts, state/index.ts) can reference it without importing the panel client.
 * PUBLIC by design: it is the only way to locate pre-install-pepper records (the id hash is
 * one-way). Never delete, never wire to an env var.
 */
export const LEGACY_PEPPER = '7f35d4e45d3724baa39beb35202c6955a55e24fff815335c4c72b86d3b8ffa7c'

/** Record stamper: which pepper produced this record's id/material. */
export const PEPPER_KIND_CURRENT = 'install'
export const PEPPER_KIND_LEGACY = 'public-legacy'

const HEX64 = /^[0-9a-f]{64}$/

/** @param {unknown} v @returns {string} the pepper if valid 64-hex, else '' */
export function normalizePepper(v) {
    return typeof v === 'string' && HEX64.test(v) ? v : ''
}

/** @param {Uint8Array} bytes @returns {string} lowercase hex */
export function bytesToHex(bytes) {
    let out = ''
    for (const b of bytes) out += b.toString(16).padStart(2, '0')
    return out
}

/** Create a fresh 64-hex pepper from a CSPRNG. Injectable `randomBytes` for tests. */
export function createPepper(randomBytes = defaultRandomBytes) {
    const bytes = randomBytes(PEPPER_BYTES)
    if (!(bytes instanceof Uint8Array) || bytes.length !== PEPPER_BYTES) {
        throw new Error('createPepper: random source must return a Uint8Array of PEPPER_BYTES')
    }
    return bytesToHex(bytes)
}

function defaultRandomBytes(n) {
    const out = new Uint8Array(n)
    globalThis.crypto.getRandomValues(out)
    return out
}

const defaultStorage = () => globalThis.chrome?.storage?.local

/**
 * Read the install pepper, or '' if it is absent or invalid (i.e. the key was read successfully but
 * holds nothing usable).
 *
 * A storage FAILURE must NOT be reported as '' — pretending "no pepper" here is how a transient
 * `chrome.storage.local.get` error turned into an overwrite: `ensureInstallPepper` treats '' as
 * "absent" and mints a fresh pepper over the still-present old one, re-keying every record
 * (id = SHA256(SHA256(pin + pepper))) and stranding the wallet with no recovery. So a thrown read
 * PROPAGATES; only a successful read that lacks a valid pepper yields ''.
 * @param {{ get(key: string): Promise<Record<string, unknown>> }} [storage]
 */
export async function readInstallPepper(storage = defaultStorage()) {
    const res = await storage.get(PEPPER_STORAGE_KEY)
    return normalizePepper(res?.[PEPPER_STORAGE_KEY])
}

// Single-flight memo so concurrent callers (e.g. several hashPin calls on first use) generate
// and write the pepper exactly once.
let _inflight = null

/**
 * Ensure a valid install pepper exists and return it: read → validate → generate+persist (once).
 * The generated pepper is written before it is returned, so a crash cannot leave a material
 * derived from an unpersisted pepper (which would strand records under an id nobody can re-derive).
 * @param {{ storage?: any, randomBytes?: (n:number)=>Uint8Array }} [opts]
 * @returns {Promise<string>} 64-hex pepper
 */
export function ensureInstallPepper(opts = {}) {
    if (_inflight) return _inflight
    _inflight = (async () => {
        const storage = opts.storage ?? defaultStorage()
        if (!storage) throw new Error('ensureInstallPepper: chrome.storage.local unavailable')
        // A read error throws out of here (readInstallPepper no longer masks it): we generate a new
        // pepper ONLY when the key is provably absent, never when the read merely failed.
        const existing = await readInstallPepper(storage)
        if (existing) return existing
        const pepper = createPepper(opts.randomBytes)
        await storage.set({ [PEPPER_STORAGE_KEY]: pepper })
        const verify = await readInstallPepper(storage)
        if (verify !== pepper) {
            throw new Error('ensureInstallPepper: failed to persist the install pepper')
        }
        return pepper
    })().catch((err) => {
        // Do not memoize a failure: a transient storage error must be retryable.
        _inflight = null
        throw err
    })
    return _inflight
}

/** Test seam: clear the memoized pepper (never called at runtime). */
export function __resetForTests() {
    _inflight = null
}
