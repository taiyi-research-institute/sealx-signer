// Three-generation backup dispatch — the import half of P2.
//
// Three shapes exist in the wild, and all three must keep importing forever:
//   * v2  — this build's self-describing JSON (see backup-v2.js)
//   * v1  — hex(JSON({salt,iv,encrypted})), the outer layer keyed by recovery-password material and
//           an inner layer keyed by session metadata. This is what every existing user holds.
//   * md5 — the same v1 file, but its inner layer predates `pkKdf` and was keyed with MD5. The v1
//           decoder still tries that as a fallback (helper.ts), so it stays reachable through here.
//   * anything else — refused, explicitly, with a code the UI can explain.
//
// WHY A DISPATCHER AND NOT A CHAIN OF try/catch
// The v1 reader's fallbacks are expensive (~1.9M PBKDF2 rounds per wrong guess) and, worse, a corrupt
// file and a wrong password both end in "failed" — which is how the UI ended up saying "Temporary
// code error" for every possible cause. Deciding the format STRUCTURALLY first (classifyBackup costs
// nothing) means:
//   * a wrong password is reported as a wrong password,
//   * a damaged file is reported as damaged BEFORE any key derivation,
//   * a file from a newer build is reported as such instead of being guessed at.
// The decoders are injected, so this file stays pure and testable without IndexedDB or the SW.
//
// INTEGRATION CONTRACT for the background adapters (discovered while designing this):
//   * decodeV1 must call the context-free inner-layer decode with the SESSION object it just decrypted
//     (session.pk / session.address) — it must NOT run the panel's decodeSessionPrivateKey, which
//     reads `session.address` from the current context instead of from the file.
//   * the v2 payload's own address is deliberately IGNORED. Import proves the PIN anyway
//     (`checkPin` against IndexedDB), so adopting an address out of file data would let a crafted
//     payload redirect `initializeSealx`'s hasAddress(address, pin) lookup. The address that matters
//     is the one `getAddressByPin(pin)` resolves for the same pin, and the UI shows THAT for
//     confirmation. (v2 still verifies its header-vs-payload address internally; it is simply not
//     what decides where the key lands.)
//   * decodeV2 (backup-v2.js) and the v1 fallback of decodeSessionPrivateKey both treat a wrong
//     password and a damaged file the same way internally — the FORMAT is already known here, so only
//     the rarer structural cases need distinguishing (see classifyError).

/** Stable codes the panel maps to sentences (they cross the message bridge as strings). */
export const IMPORT_ERROR_CODES = Object.freeze([
    /** Not a SealX backup, or one written by a newer format than this build understands. */
    'unsupported-format',
    /** The file is structurally broken — never counted as a password guess. */
    'corrupted',
    /** Format was recognized and intact, but the recovery password did not open it. */
    'wrong-password',
])

/**
 * Import any supported backup generation.
 *
 * `materials` is the recovery-password material list to try, in order — install-independent first.
 * Each entry is an already-derived hash (never a raw password), so nothing here touches the secret.
 *
 * @param {unknown} text the file's contents
 * @param {Array<string|undefined>} materials
 * @param {{
 *   decodeV2: (text: string, material: string) => Promise<{ privateKey: string, address?: string }>,
 *   decodeV1: (text: string, material: string) => Promise<{ privateKey: string, address?: string }>,
 *   classify: (text: unknown) => 'v2'|'v1'|'unsupported'|'unknown',
 *   classifyError: (err: unknown) => 'unsupported-format'|'corrupted'|null,
 * }} deps
 * @returns {Promise<{ ok: true, privateKey: string, address?: string, format: 'v2'|'v1' }
 *                   | { ok: false, code: 'unsupported-format'|'corrupted'|'wrong-password' }>}
 */
export async function decodeAnyBackup(text, materials, deps) {
    const { decodeV2, decodeV1, classify, classifyError } = deps

    if (typeof text !== 'string' || text.trim() === '') {
        return { ok: false, code: 'corrupted' }
    }

    const format = classify(text)
    // 'unsupported' = our magic at another version (a newer build's file); 'unknown' = not a backup.
    // Both are a refusal, and neither may spend a PBKDF2 round.
    if (format !== 'v2' && format !== 'v1') {
        return { ok: false, code: 'unsupported-format' }
    }

    const usable = (materials || []).filter((m) => typeof m === 'string' && m !== '')
    if (usable.length === 0) return { ok: false, code: 'wrong-password' }

    const decode = format === 'v2' ? decodeV2 : decodeV1
    let sawCorruption = false

    for (const material of usable) {
        try {
            const wallet = await decode(text, material)
            if (wallet?.privateKey) {
                return {
                    ok: true,
                    privateKey: wallet.privateKey,
                    address: typeof wallet.address === 'string' ? wallet.address : undefined,
                    format,
                }
            }
        } catch (error) {
            const verdict = typeof classifyError === 'function' ? classifyError(error) : null
            if (verdict === 'unsupported-format') {
                // The FILE is from another format generation — no password will change that, and the
                // panel must not be told "wrong password" for a file it simply cannot read.
                return { ok: false, code: 'unsupported-format' }
            }
            if (verdict === 'corrupted') {
                // Structural, so it does not depend on the password — but the remaining materials are
                // still tried, in case only one code path tripped over it.
                sawCorruption = true
            }
        }
    }

    // Corruption wins the report: telling someone "wrong password" about a truncated file sends them
    // hunting for a password that was never the problem.
    return { ok: false, code: sawCorruption ? 'corrupted' : 'wrong-password' }
}
