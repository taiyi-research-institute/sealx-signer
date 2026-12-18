// Which stored record a PIN addresses, across the pepper rotation.
//
// A record's storage id is SHA256(pinMaterial) where the material is SHA256(userPin + pepper), so
// the pepper is baked into the id itself: the same PIN addresses a DIFFERENT row under the current
// (per-install) pepper than under the historical public one. Every unlock therefore has to probe
// both, in a defined order, and — crucially — report back WHICH material matched, because that
// material (not the install one) is what actually decrypts the row, and it determines the honest
// `pepperKind` stamp for any rewrite. Getting that backwards is how a legacy wallet ends up
// mislabelled as already-protected, which would silently cancel its upgrade prompt forever.
//
// Pure: no chrome, no IO, no IndexedDB. `getRow` is injected, so ordering, dedup and the
// retired/tombstone rule are all unit-testable.

import { recordIdFromMaterial } from './record-identity.js'
import { PEPPER_KIND_CURRENT, PEPPER_KIND_LEGACY } from './install-pepper.js'

const isMaterial = (v) => typeof v === 'string' && v.length > 0

/**
 * Ordered candidate list for a dual-material unlock.
 * Current (install-pepper) material first — post-rotation rows are the normal case — then the
 * legacy public-pepper material. Blank material and duplicate ids collapse to a single lookup.
 * @param {string} [currentMaterial] hashPin(userPin) under the per-install pepper
 * @param {string} [legacyMaterial] hashPinLegacy(userPin) under the historical public pepper
 * @returns {Array<{id: string, material: string, kind: 'install'|'public-legacy'}>}
 */
export function buildPkCandidates(currentMaterial, legacyMaterial) {
    const out = []
    const push = (material, kind) => {
        if (!isMaterial(material)) return
        const id = recordIdFromMaterial(material)
        if (!id) return
        if (out.some((c) => c.id === id)) return
        out.push({ id, material, kind })
    }
    push(currentMaterial, PEPPER_KIND_CURRENT)
    push(legacyMaterial, PEPPER_KIND_LEGACY)
    return out
}

/**
 * First candidate that resolves to a LIVE row. A retired row is skipped: a once-correct PIN must not
 * be able to unlock a wallet the user deliberately superseded during the pepper upgrade.
 * @param {Array<{id: string, material: string, kind: string}>} candidates
 * @param {(id: string) => Promise<any>|any} getRow
 * @returns {Promise<{record: any, material: string, kind: string}|null>} `material` is the one that
 *   matched — decrypt with it, and stamp rewrites with `kind`.
 */
export async function pickLivePkRecord(candidates, getRow) {
    for (const c of candidates) {
        const record = await getRow(c.id)
        if (!record || record.retired) continue
        return { record, material: c.material, kind: c.kind }
    }
    return null
}

/**
 * Build + resolve in one step.
 * @param {string} currentMaterial hashPin(userPin) — required, same contract as the callers
 * @param {string} [legacyMaterial] hashPinLegacy(userPin) — optional pre-rotation fallback
 * @param {(id: string) => Promise<any>|any} getRow
 * @throws {Error} 'Invalid parameters' when the current material is missing
 */
export async function resolvePkRecord(currentMaterial, legacyMaterial, getRow) {
    if (!isMaterial(currentMaterial)) {
        throw new Error('Invalid parameters')
    }
    return pickLivePkRecord(buildPkCandidates(currentMaterial, legacyMaterial), getRow)
}

/**
 * Is this row still protected by the historical public pepper? An unstamped row counts as legacy —
 * that is precisely what records written before stamping existed look like.
 * @param {any} record
 * @returns {boolean}
 */
export function rowIsLegacy(record) {
    if (!record || typeof record !== 'object') return false
    return record.pepperKind !== PEPPER_KIND_CURRENT
}

/**
 * Does the wallet still need the protection upgrade? True when ANY live (non-retired) row is legacy.
 * Tombstones are ignored: they exist only so an older build can roll back.
 * @param {any[]} rows
 * @returns {boolean}
 */
export function liveRowsOnLegacyPepper(rows) {
    if (!Array.isArray(rows)) return false
    return rows.some((r) => r && !r.retired && rowIsLegacy(r))
}
