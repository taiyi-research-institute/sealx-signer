import { dbStorageWrapper, type Eip712Struct, type SealxAccount, type SealxSession, PinError, DataCorruptedError } from "sealx-core";
import type { PrivateKeyStoreRecord, SealxBaseInfo } from "../models";
import { createWallet } from "../utils/wallet";
import {
    EMPTY_THROTTLE,
    normalizeThrottle,
    applyLockCheck,
    onPinSuccess,
    onPinFailure,
} from "../utils/pin-throttle";
import {
    EMPTY_BUNDLE_THROTTLE,
    normalizeBundleThrottle,
    applyBundleLockCheck,
    onBundleSuccess,
    onBundleFailure,
    type BundleThrottleState,
} from "../utils/bundle-throttle";
import { mergeUserRecord, shouldPersistUser } from "../utils/user-record";
import { createAuthStore } from "../utils/auth-store";

// Mirrors the JSDoc typedef in utils/pin-throttle.js (which is plain JS for testability).
interface PinThrottleState {
    failures: number[]
    lockExpire: number
    lockCount: number
}
import { decodeEncryptedPrivateKey, encodePrivateKey, strToHex, KDF_VERSION_CURRENT } from "../utils/crypto";
import { PEPPER_KIND_CURRENT } from "../utils/install-pepper";
import { resolvePkRecord, liveRowsOnLegacyPepper } from "../utils/record-candidates";
import type { PepperKind } from "../models";
import {
    securityStatus,
    decideUpgradeSeed,
    UPGRADE_STATUS_PENDING,
    UPGRADE_STATUS_DONE,
    MAX_PROMPTS,
} from "../utils/upgrade-policy";
import { recordIdFromMaterial } from "../utils/record-identity";
import { clampSessionTimeout } from "../utils/request-policy";
import CryptoJS from "crypto-js";
import { sessionKey } from "@src/core/utils/helper";
import { sessionStore } from "@src/core/state/session";
import { syncStores } from "@src/core/state/internal/syncStores";
import { extractPolicyAction, type PolicyAsset } from "../policy-adapters";
import type { AuthMethod } from "../signing-providers";
import { SigningError } from "../signing-errors";
syncStores()

// --- IndexedDB write mutex ---
// Serializes write operations on shared tables to prevent race conditions
// (e.g. clear() + setItem() gaps) in the single-threaded SW event loop.
let _dbLock: Promise<void> = Promise.resolve()

function withDbLock<T>(fn: () => Promise<T>): Promise<T> {
    let release: () => void
    const chain = _dbLock.then(fn)
    _dbLock = new Promise<void>(r => { release = r })
    return chain.finally(() => release!())
}
// --- End DB mutex ---

const privateKeyTable = () => dbStorageWrapper('sealx', 'sealx-pk');

/**
 * Replace the live private-key record, keeping the target row and any tombstones, deleting every
 * OTHER live row. This is the safe stand-in for the old `db.clear()` (which wiped the whole store
 * and, with the pepper upgrade, would have destroyed the retired row that makes rollback possible).
 * Must be called inside withDbLock with an open wrapper.
 * @param db open wrapper for the sealx-pk store
 * @param keepId id of the row to preserve (the new/current record)
 */
const clearRetainingRetired = async (db: ReturnType<typeof privateKeyTable>, keepId: string) => {
    const rows = await db.getAll<PrivateKeyStoreRecord>()
    for (const row of rows) {
        if (!row || row.id === keepId) continue
        if (row.retired) continue        // preserve tombstones for rollback/audit
        await db.removeItem(row.id)
    }
}
const memoryKeyrings = new Map<string, string>()
const DEFAULT_MAX_SIGN_COUNT = 10

export interface SigningCapability {
    id: string
    address: string
    host: string
    userId: string
    expiresAt: number
    maxSignCount: number
    usedSignCount: number
    maxSingleAmount?: string
    maxTotalAmount?: string
    usedTotalAmount: string
    asset?: PolicyAsset
    createdAt: number
    authMethod: AuthMethod
}

const signingCapabilities = new Map<string, SigningCapability>()
const capabilityLocks = new Set<string>()

const memoryKeyringKey = (host: string = '', userId: string = '') => sessionKey(host, userId)

export const setSessionPrivateKey = (host: string = '', userId: string = '', privateKey: string) => {
    memoryKeyrings.set(memoryKeyringKey(host, userId), privateKey)
}

export const getSessionPrivateKey = (host: string = '', userId: string = '') => {
    return memoryKeyrings.get(memoryKeyringKey(host, userId)) ?? null
}

export const clearSessionPrivateKey = (host: string = '', userId: string = '') => {
    memoryKeyrings.delete(memoryKeyringKey(host, userId))
}

export const clearAllSessionPrivateKeys = () => {
    memoryKeyrings.clear()
}

const createSigningCapability = ({
    id,
    address,
    host = '',
    userId = '',
    expiresAt,
}: {
    id: string
    address: string
    host?: string
    userId?: string
    expiresAt: number
}) => {
    const capability: SigningCapability = {
        id,
        address,
        host,
        userId,
        expiresAt,
        maxSignCount: DEFAULT_MAX_SIGN_COUNT,
        usedSignCount: 0,
        usedTotalAmount: '0',
        createdAt: Date.now(),
        authMethod: 'pin'
    }
    signingCapabilities.set(id, capability)
    return capability
}

export const getSigningCapability = (id?: string | null) => {
    return id ? signingCapabilities.get(id) ?? null : null
}

export const clearSigningCapability = (id?: string | null) => {
    if (!id) return
    signingCapabilities.delete(id)
    capabilityLocks.delete(id)
}

export const clearAllSigningCapabilities = () => {
    signingCapabilities.clear()
    capabilityLocks.clear()
}

export const clearSessionRuntimeState = (host: string = '', userId: string = '', capabilityId?: string | null) => {
    clearSessionPrivateKey(host, userId)
    clearSigningCapability(capabilityId)
}

export const clearAllSessionRuntimeState = () => {
    clearAllSessionPrivateKeys()
    clearAllSigningCapabilities()
}

const parseCapabilityLimit = (value?: string) => {
    if (!value) return null
    if (!/^\d+$/.test(value)) {
        throw new SigningError('POLICY_MISMATCH', 'Invalid signing capability amount limit')
    }
    return BigInt(value)
}

const normalizePolicyValue = (value?: string | number) => `${value ?? ''}`.trim().toLowerCase()

const ensureAssetPolicy = (capability: SigningCapability, actionAsset: PolicyAsset | null) => {
    const expected = capability.asset
    if (!expected) return
    if (!actionAsset) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability cannot parse asset')
    }
    if (
        expected.chainId !== undefined &&
        expected.chainId !== actionAsset.chainId
    ) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability chainId does not match')
    }
    if (
        expected.verifyingContract &&
        normalizePolicyValue(expected.verifyingContract) !== normalizePolicyValue(actionAsset.verifyingContract)
    ) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability verifying contract does not match')
    }
    if (
        expected.token &&
        normalizePolicyValue(expected.token) !== normalizePolicyValue(actionAsset.token)
    ) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability token does not match')
    }
    if (
        expected.symbol &&
        normalizePolicyValue(expected.symbol) !== normalizePolicyValue(actionAsset.symbol)
    ) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability symbol does not match')
    }
}

const getAmountPolicyUpdate = (capability: SigningCapability, signContent?: Eip712Struct) => {
    const maxSingleAmount = parseCapabilityLimit(capability.maxSingleAmount)
    const maxTotalAmount = parseCapabilityLimit(capability.maxTotalAmount)
    if (maxSingleAmount === null && maxTotalAmount === null) {
        return null
    }

    if (!signContent) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability requires sign content for amount policy')
    }
    const action = extractPolicyAction(signContent)
    if (!action) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability cannot apply amount policy to unknown template')
    }
    if (action.amount === null) {
        throw new SigningError('POLICY_MISMATCH', 'Signing capability cannot parse amount')
    }
    ensureAssetPolicy(capability, action.asset)
    if (maxSingleAmount !== null && action.amount > maxSingleAmount) {
        throw new SigningError('AMOUNT_LIMIT_EXCEEDED', 'Signing capability single amount limit exceeded')
    }

    const usedTotalAmount = BigInt(capability.usedTotalAmount)
    if (maxTotalAmount !== null && usedTotalAmount + action.amount > maxTotalAmount) {
        throw new SigningError('AMOUNT_LIMIT_EXCEEDED', 'Signing capability total amount limit exceeded')
    }

    return {
        usedTotalAmount: (usedTotalAmount + action.amount).toString(),
        asset: action.asset ?? capability.asset
    }
}

export const runWithSigningCapability = async <T>(
    id: string,
    session: SealxSession,
    signContent: Eip712Struct,
    action: () => Promise<T | null | undefined>
) => {
    if (capabilityLocks.has(id)) {
        throw new SigningError('CAPABILITY_BUSY', 'Signing capability is busy')
    }
    capabilityLocks.add(id)
    try {
        const capability = getSigningCapability(id)
        if (!capability) {
            throw new SigningError('CAPABILITY_MISSING', 'Signing capability not found')
        }
        if (capability.expiresAt <= Date.now()) {
            clearSigningCapability(id)
            throw new SigningError('CAPABILITY_EXPIRED', 'Signing capability expired')
        }
        if (
            capability.address !== session.address ||
            capability.host !== (session.host ?? '') ||
            capability.userId !== (session.userId ?? '')
        ) {
            throw new SigningError('SESSION_MISMATCH', 'Signing capability does not match session')
        }
        if (capability.usedSignCount >= capability.maxSignCount) {
            throw new SigningError('USAGE_LIMIT_REACHED', 'Signing capability usage limit reached')
        }
        const amountPolicyUpdate = getAmountPolicyUpdate(capability, signContent)
        const result = await action()
        if (result !== null && result !== undefined) {
            if (amountPolicyUpdate) {
                capability.usedTotalAmount = amountPolicyUpdate.usedTotalAmount
                capability.asset = amountPolicyUpdate.asset
            }
            capability.usedSignCount += 1
        }
        return result
    } finally {
        capabilityLocks.delete(id)
    }
}

// --- Global PIN brute-force rate limiting (PERSISTENT) ---
// Applies to ALL PIN verification entry points (checkPin, login, import, export).
// Rolling window: 10 failures in 1 minute triggers lock with exponential backoff;
// a correct PIN resets everything. The policy is pure (utils/pin-throttle.ts).
//
// The state is persisted to chrome.storage.local so it SURVIVES service-worker
// restarts. Previously it lived only in memory, so terminating the SW (idle/LRU)
// reset the limiter — letting an attacker bypass the lock by forcing SW restarts.
// All mutations are serialized through `_throttleChain` to avoid lost updates.
const PIN_THROTTLE_KEY = 'sealx-pin-throttle'
let _throttle: PinThrottleState | null = null
let _throttleChain: Promise<unknown> = Promise.resolve()

async function loadThrottle(): Promise<PinThrottleState> {
    if (_throttle) return _throttle
    try {
        const stored = await chrome.storage.local.get(PIN_THROTTLE_KEY)
        _throttle = normalizeThrottle(stored?.[PIN_THROTTLE_KEY])
    } catch {
        _throttle = { ...EMPTY_THROTTLE }
    }
    return _throttle
}

async function saveThrottle(next: PinThrottleState): Promise<void> {
    _throttle = next
    try {
        await chrome.storage.local.set({ [PIN_THROTTLE_KEY]: next })
    } catch {
        /* persistence is best-effort; in-memory value still guards this SW instance */
    }
}

// Serialize all throttle read-modify-write cycles.
function serializeThrottle<T>(run: () => Promise<T>): Promise<T> {
    const p = _throttleChain.then(run, run)
    _throttleChain = p.then(() => undefined, () => undefined)
    return p
}

export const assertPinNotLocked = () => serializeThrottle(async () => {
    const s = await loadThrottle()
    const { state, locked, remaining } = applyLockCheck(s, Date.now())
    if (state !== s) await saveThrottle(state)
    if (locked) throw new Error(`PIN locked. Remaining: ${remaining} minutes`)
})

export const recordPinSuccess = () => serializeThrottle(async () => {
    await saveThrottle(onPinSuccess())
})

export const recordPinFailure = () => serializeThrottle(async () => {
    const s = await loadThrottle()
    await saveThrottle(onPinFailure(s, Date.now()))
})
// --- End rate limiting ---

// --- Recovery-password (tpPin) brute-force limiting (PERSISTENT, separate bucket) ---
// VERIFY_TEMP_CODE authenticates an export bundle with the recovery password; unlike the login
// PIN it had NO attempt limit while every miss costs ~1.9M PBKDF2 rounds. This is a single global
// bucket (the wallet is single-key, so there is one live bundle to protect) persisted to
// chrome.storage.local so it survives SW restarts, mirroring the PIN throttle above.
const BUNDLE_THROTTLE_KEY = 'sealx-bundle-throttle'
let _bundleThrottle: BundleThrottleState | null = null

async function loadBundleThrottle(): Promise<BundleThrottleState> {
    if (_bundleThrottle) return _bundleThrottle
    try {
        const stored = await chrome.storage.local.get(BUNDLE_THROTTLE_KEY)
        _bundleThrottle = normalizeBundleThrottle(stored?.[BUNDLE_THROTTLE_KEY])
    } catch {
        _bundleThrottle = { ...EMPTY_BUNDLE_THROTTLE }
    }
    return _bundleThrottle
}

async function saveBundleThrottle(next: BundleThrottleState): Promise<void> {
    _bundleThrottle = next
    try {
        await chrome.storage.local.set({ [BUNDLE_THROTTLE_KEY]: next })
    } catch {
        /* persistence is best-effort; in-memory value still guards this SW instance */
    }
}

export const assertBundleNotLocked = () => serializeThrottle(async () => {
    const s = await loadBundleThrottle()
    const { state, locked, remaining } = applyBundleLockCheck(s, Date.now())
    if (state !== s) await saveBundleThrottle(state)
    if (locked) throw new Error(`Recovery password locked. Remaining: ${remaining} minutes`)
})

export const recordBundleSuccess = () => serializeThrottle(async () => {
    await saveBundleThrottle(onBundleSuccess())
})

export const recordBundleFailure = () => serializeThrottle(async () => {
    const s = await loadBundleThrottle()
    await saveBundleThrottle(onBundleFailure(s, Date.now()))
})
// --- End recovery-password rate limiting ---

/**
 * Initializes SealX by creating a new wallet and encrypting its private key
 * @param pin - User's PIN for encryption
 * @returns Promise resolving to the stored record
 */
export const initializeSealx = async (pin: string, privateKey: string = ''): Promise<PrivateKeyStoreRecord> => {
    const db = privateKeyTable()
    // const pin1 = CryptoJS.SHA256(pin).toString(CryptoJS.enc.Hex)
    try {
        const wallet = createWallet(privateKey)
        if(!privateKey)privateKey = wallet.privateKey
        const address = wallet.address.toLowerCase()
        const storeRecord = await encodePrivateKey(address, privateKey, pin)
        const baseInfo = await getSealxInfo()
        if (baseInfo) {
            baseInfo.address = address
            baseInfo.updateTime = Date.now()
            await sealxTable().setItem(baseInfoKey, baseInfo)
        }
        await withDbLock(async () => {
            await db.clear()
            await db.setItem(storeRecord.id, storeRecord);
        })
        clearAllSessionRuntimeState()
        return storeRecord;
    } catch (error) {
        console.error('Failed to initialize SealX:', error);
        throw new Error('Initialization failed', { cause: error });
    } finally {
        db.close()
    }
}

/**
 * Resets the encryption PIN for a wallet by re-encrypting the private key with a new PIN
 * 
 * @param address - Wallet address to update
 * @param oldPin - Current PIN for decryption
 * @param pin - New PIN for encryption
 * @returns Promise resolving to the updated PrivateKeyStoreRecord
 * @throws Error if:
 * - The old PIN is incorrect
 * - Private key cannot be retrieved
 * - Re-encryption fails
 */
export const resetSealxPin = async (address: string, oldPin: string, pin: string, legacyOldMaterial?: string) => {
    const db = privateKeyTable()
    try {
        // The old record may live under either pepper id; resolve with both materials, then delete
        // BOTH candidate ids (targeted, not db.clear(), which would destroy unrelated rows).
        const privateKey = await getPrivateKey(oldPin, legacyOldMaterial)
        if (privateKey) {
            const storeRecord = await encodePrivateKey(address, privateKey, pin)
            const oldId = recordIdFromMaterial(oldPin)
            const legacyOldId = legacyOldMaterial ? recordIdFromMaterial(legacyOldMaterial) : ''
            await withDbLock(async () => {
                if (oldId && oldId !== storeRecord.id) await db.removeItem(oldId)
                if (legacyOldId && legacyOldId !== storeRecord.id && legacyOldId !== oldId) {
                    await db.removeItem(legacyOldId)
                }
                await db.setItem(storeRecord.id, storeRecord);
            })
            clearAllSessionRuntimeState()
            return storeRecord
        }
    } finally {
        db.close()
    }
}

/**
 * Retrieves and decrypts a private key with additional validation
 * @param id - Wallet address/ID
 * @param pin - User's PIN for decryption
 * @returns Promise resolving to decrypted private key or null if not found
 * @throws Error if decryption fails or data is invalid
 */
export const getPrivateKey = async (pin: string, legacyMaterial?: string): Promise<string | null> => {
    await assertPinNotLocked()

    // Validate inputs
    if (!pin) {
        throw new Error('Invalid parameters');
    }

    // Dual-material lookup: `pin` is the install-pepper material; if the record predates the
    // per-install pepper it lives under the legacy public-pepper id, so `legacyMaterial` lets us
    // find it. A miss counts ONE PIN failure regardless of how many candidate ids were tried.
    const resolved = await resolvePrivateKeyRecord(pin, legacyMaterial);
    if (!resolved) {
        await recordPinFailure()
        return null;
    }
    const { record: result, material: matchedMaterial, kind: matchedKind } = resolved;

    // Verify required fields exist
    if (!result.encrypted || !result.iv || !result.slat) {
        throw new Error('Invalid stored key data');
    }

    // Additional validation - check if private key is valid. Decrypt with the material that
    // actually matched (a legacy record was written under the legacy pepper).
    try {
        const pk = await decodeEncryptedPrivateKey(result, matchedMaterial, result.address)
        await recordPinSuccess()
        // Transparent security upgrade: re-encrypt legacy records to the current
        // KDF on successful unlock, using the SAME matched material so the record id is unchanged,
        // and the SAME pepper kind so the row keeps honestly reporting which pepper protects it
        // (a legacy row that only got a KDF bump is still a legacy-pepper row).
        // Best-effort — never let migration break unlock.
        void migratePrivateKeyRecord(result, matchedMaterial, pk, matchedKind)
        return pk
    } catch (walletError) {
        // Data corruption is NOT a PIN failure — don't count against rate limiting
        if (walletError instanceof DataCorruptedError) {
            throw new Error(`Data corrupted: ${walletError.message}`, { cause: walletError });
        }
        await recordPinFailure()
        console.log('------- wallet error ------', walletError)
        throw new Error(`Invalid private key: ${walletError instanceof Error ? walletError.message : 'Unknown error'}`, { cause: walletError });
    }

}

/**
 * Re-encrypts a legacy (pre-versioning) private-key record to the current KDF
 * version, preserving its storage id and address.
 *
 * Safety properties this relies on:
 *  - `id = SHA256(pinMaterial)` and the pin material are unchanged across KDF
 *    versions, so the record keeps its key and stays discoverable by the same PIN.
 *  - Replacement is delete-then-put under the DB write mutex, so a concurrent
 *    reader never sees a half-written value.
 *  - The new record is verified to decrypt BEFORE it is persisted, so a failed
 *    re-encryption can never overwrite a working record.
 *  - `pepperKind` is carried over from the material that matched, so a legacy-pepper record that
 *    only gets a KDF bump still reports itself as legacy and keeps its upgrade prompt. Hardcoding
 *    'install' here would silently cancel the protection upgrade for every legacy user.
 *  - Any error is swallowed: migration is best-effort and must not break unlock.
 */
const migratePrivateKeyRecord = async (
    record: PrivateKeyStoreRecord,
    pin: string,
    decryptedPk: string,
    pepperKind: PepperKind,
) => {
    try {
        if ((record.kdfVersion ?? 1) >= KDF_VERSION_CURRENT) return
        const upgraded = await encodePrivateKey(record.address, decryptedPk, pin, pepperKind)
        // This path only changes the KDF work factor, never the pepper, so the id MUST be identical.
        // If it is not, the caller handed us the wrong material and writing `upgraded` would move the
        // wallet under an id the user's PIN can no longer address — an unrecoverable lockout.
        if (upgraded.id !== record.id) {
            console.warn('[kdf-migration] id changed; refusing to replace the record', record.address)
            return
        }
        // Non-negotiable: the replacement must round-trip before we store it.
        const verify = await decodeEncryptedPrivateKey(upgraded, pin, upgraded.address)
        if (verify !== decryptedPk) {
            console.warn('[kdf-migration] verification mismatch; keeping legacy record', record.address)
            return
        }
        await withDbLock(async () => {
            const db = privateKeyTable()
            try {
                // Re-read under the lock: a concurrent pepper upgrade may have already tombstoned
                // this row (risk the fire-and-forget `void migratePrivateKeyRecord` can otherwise
                // resurrect by writing back a live copy under the retired id). Abort if so.
                const current = await db.getItem<PrivateKeyStoreRecord>(record.id)
                if (!current || current.retired) {
                    return
                }
                // Replace the live row; keep the target and any other tombstones, drop other live rows.
                await clearRetainingRetired(db, record.id)
                await db.setItem(record.id, upgraded)
            } finally {
                db.close()
            }
        })
        console.log('[kdf-migration] upgraded private-key record', record.address, 'to v' + KDF_VERSION_CURRENT)
    } catch (err) {
        console.warn('[kdf-migration] failed; keeping legacy record', record.address, err)
    }
}

/**
 * Gets the wallet address associated with a given PIN
 * @param pin - User's PIN for decryption
 * @returns Promise resolving to the wallet address or empty string if not found
 */
export const getAddressByPin = async (pin: string, legacyMaterial?: string) => {
    await assertPinNotLocked()

    const resolved = await resolvePrivateKeyRecord(pin, legacyMaterial)
    if (!resolved) {
        await recordPinFailure()
    }
    return resolved?.record.address ?? ''
}

/**
 * Storage adapter for the dual-material unlock. The policy itself (ordering, id dedup, retired-row
 * skip) lives in the pure module utils/record-candidates.js so it can be unit-tested without a DB.
 * Returns the record AND the material/kind that matched — the caller MUST decrypt with that material
 * (the record was written under it) and stamp rewrites with that kind, not blindly use `pin`.
 * @param {string} pin - install-pepper material (hashPin)
 * @param {string} [legacyMaterial] - legacy public-pepper material (hashPinLegacy)
 * @returns {Promise<{ record: PrivateKeyStoreRecord, material: string, kind: PepperKind } | null>}
 */
const resolvePrivateKeyRecord = async (
    pin: string,
    legacyMaterial?: string,
): Promise<{ record: PrivateKeyStoreRecord; material: string; kind: PepperKind } | null> => {
    const db = privateKeyTable()
    try {
        return await resolvePkRecord<PrivateKeyStoreRecord>(
            pin,
            legacyMaterial,
            (id) => db.getItem<PrivateKeyStoreRecord>(id),
        )
    } finally {
        db.close()
    }
}

/**
 * Retrieves the encrypted private key record for a given PIN
 * @param pin - User's PIN used as the record key
 * @returns Promise resolving to PrivateKeyStoreRecord or undefined if not found
 * @throws Error if PIN is invalid
 */
export const getSealxPkRecord = async (pin: string, legacyMaterial?: string) => {
    const resolved = await resolvePrivateKeyRecord(pin, legacyMaterial)
    return resolved?.record ?? undefined
}

/**
 * Migrates a private-key record that was written under the OLD pepper to the
 * current pepper (Step B rotation). The storage id is `SHA256(pinMaterial)`, and
 * the pin material depends on the pepper, so rotation changes the id.
 *
 * Inputs are *hashed* materials (the background never sees the raw PIN):
 *  - `pin`    = SHA256(rawPin + currentPepper)  → derives the target id
 *  - `oldPin` = SHA256(rawPin + legacyPepper)   → locates the legacy record
 *
 * Safety: we locate by the NEW id first (already migrated / new install) and skip;
 * otherwise load the legacy record by the OLD id, verify it decrypts with the
 * legacy material, re-encrypt under the current pepper/KDF, **write the new record
 * and verify it round-trips BEFORE deleting the legacy record**. The old record is
 * only removed after the new one is proven good, so a failure can never strand the
 * user without an unlockable copy.
 *
 * @returns the migrated (or existing) record, or null if there's nothing to migrate
 */
/**
 * Outcome of a pepper migration, as an OPAQUE status string. Callers must not branch on it in a
 * way that reveals whether the supplied old PIN material was correct: a wrong PIN and an internal
 * failure both collapse to 'failed'. The real protection against probing is that the decrypt is
 * now covered by the same persisted PIN throttle as every other PIN-verifying entry point.
 */
export type MigrateStatus = 'current' | 'migrated' | 'none' | 'failed'

export const migratePrivateKey = async (pin: string, oldPin: string): Promise<MigrateStatus> => {
    // This path performs a full decryption with `oldPin`, so it must share the PIN throttle:
    // before this, KEY_MIGRATE was the only PIN-verifying entry point with no assertPinNotLocked /
    // recordPinFailure / recordPinSuccess accounting.
    await assertPinNotLocked()
    // Both arguments are pin MATERIALS supplied by the panel (hashPin / hashPinLegacy of the same
    // user PIN) — the only way to address both the pre- and post-rotation record ids.
    const newId = recordIdFromMaterial(pin)
    const legacyId = recordIdFromMaterial(oldPin)

    const db = privateKeyTable()
    try {
        // Already on the current pepper (or a brand-new install): nothing to do. A RETIRED row under
        // the target id is not "current" — fall through so the legacy row can still be migrated and
        // the target row rewritten live.
        const current = await db.getItem<PrivateKeyStoreRecord>(newId)
        if (current && !current.retired) {
            // Already protected by the install pepper — reconcile the bookkeeping rather than leaving
            // a stale 'pending' flag (reachable when the record moved to the install pepper through
            // a PIN reset or an import instead of this screen) and owe a portable backup.
            await markPepperVersion()
            await markProtectionUpgraded()
            return 'current'
        }
        // Every branch below that finds NO live record under the supplied materials is a PIN MISS
        // and MUST be charged. Otherwise KEY_MIGRATE is an unthrottled oracle: a wrong guess simply
        // addresses no row and returned 'none' without ever incrementing the throttle. Since the
        // LEGACY_PEPPER is a public constant, an attacker can compute legacyId for any guess and
        // distinguish 'none' (miss) from 'failed'/'migrated' (hit) for free. Charging here means
        // each guess costs one attempt, exactly like getPrivateKey/getAddressByPin.
        if (newId === legacyId) {
            // The two materials address one id — nothing distinct to migrate; also a miss.
            await recordPinFailure()
            return 'none'
        }

        const legacy = await db.getItem<PrivateKeyStoreRecord>(legacyId)
        if (!legacy || legacy.retired) {
            await recordPinFailure() // no live record under the supplied materials
            return 'none'
        }

        // Decrypt with the LEGACY material (the record was written under it). A failure here is a
        // wrong PIN, so it is counted — exactly once per call, never per candidate.
        let pk: string
        try {
            pk = await decodeEncryptedPrivateKey(legacy, oldPin, legacy.address)
        } catch {
            await recordPinFailure()
            return 'failed'
        }
        await recordPinSuccess()

        // Re-encrypt under the CURRENT pepper/KDF → new id derived from the current material. The
        // kind is stated explicitly (not left to the default) because this is the one call site that
        // changes which pepper protects the record.
        const upgraded = await encodePrivateKey(legacy.address, pk, pin, PEPPER_KIND_CURRENT)
        if (upgraded.id !== newId) {
            console.warn('[pepper-migration] unexpected new id; aborting', legacy.address)
            return 'failed'
        }
        // Prove the replacement decrypts BEFORE touching the old record.
        const verify = await decodeEncryptedPrivateKey(upgraded, pin, upgraded.address)
        if (verify !== pk) {
            console.warn('[pepper-migration] verification mismatch; keeping legacy record', legacy.address)
            return 'failed'
        }

        await withDbLock(async () => {
            const wdb = privateKeyTable()
            try {
                // Write the current-pepper record first, then TOMBSTONE (do not delete) the legacy
                // row so an older build can still roll back to it, and so the migration is reversible.
                await wdb.setItem(upgraded.id, upgraded)
                const tombstone: PrivateKeyStoreRecord = { ...legacy, retired: true, retiredAt: Date.now() }
                await wdb.setItem(legacyId, tombstone)
                // Retire/clear any OTHER live rows (single-wallet invariant) but keep tombstones.
                const rows = await wdb.getAll<PrivateKeyStoreRecord>()
                for (const row of rows) {
                    if (!row || row.id === upgraded.id || row.id === legacyId) continue
                    if (row.retired) continue
                    await wdb.removeItem(row.id)
                }
            } finally {
                wdb.close()
            }
        })
        await markPepperVersion()
        await markProtectionUpgraded()
        console.log('[pepper-migration] migrated private-key record', legacy.address, 'to current pepper')
        return 'migrated'
    } catch (err) {
        console.warn('[pepper-migration] failed; keeping legacy record', err)
        return 'failed'
    } finally {
        db.close()
    }
}

/** Persists the current pepper kind into base-info for observability/rollback. */
const markPepperVersion = async () => {
    try {
        const db = sealxTable()
        try {
            const info = await db.getItem<SealxBaseInfo>(baseInfoKey)
            if (info && info.pepperKind !== PEPPER_KIND_CURRENT) {
                info.pepperKind = PEPPER_KIND_CURRENT
                await db.setItem(baseInfoKey, info)
            }
        } finally {
            db.close()
        }
    } catch {
        /* observability only — never block migration */
    }
}

const sealxTable = () => dbStorageWrapper('sealx', 'base-info');
const baseInfoKey = 'sealx-info-2025';

/**
 * Gets basic SealX information
 * @returns Promise resolving to SealxBaseInfo or null if not found
 */
export const getSealxInfo = async (): Promise<SealxBaseInfo | null> => {
    const db = sealxTable()
    try {
        return await db.getItem<SealxBaseInfo>(baseInfoKey);
    } catch (error) {
        console.error('Failed to get SealX info:', error);
        return null;
    } finally {
        db.close()
    }
}

export const saveSealxInfo = async (info: SealxBaseInfo): Promise<SealxBaseInfo | null> => {
    const db = sealxTable()
    try {
        return await db.setItem<SealxBaseInfo>(baseInfoKey, info);
    } catch (error) {
        console.error('Failed to save SealX info:', error);
        return null;
    } finally {
        db.close()
    }
}

/**
 * Read-modify-write the pepperUpgrade bookkeeping on base-info (creates it if absent).
 * Serialized through the DB lock so concurrent prompt increments can't lose updates.
 */
const updatePepperUpgrade = async (
    patch: Partial<NonNullable<SealxBaseInfo['pepperUpgrade']>> | ((base: NonNullable<SealxBaseInfo['pepperUpgrade']>) => Partial<NonNullable<SealxBaseInfo['pepperUpgrade']>>),
): Promise<void> => {
    await withDbLock(async () => {
        const db = sealxTable()
        try {
            const info = await db.getItem<SealxBaseInfo>(baseInfoKey)
            if (!info) return
            const base: NonNullable<SealxBaseInfo['pepperUpgrade']> = info.pepperUpgrade ?? {
                status: 'pending', upgradePrompts: 0, reexportPrompts: 0,
            }
            // A function patch computes the new value from the CURRENT (lock-protected) base, so a
            // read-modify-write (increment) cannot lose an update to a concurrent one.
            const resolved = typeof patch === 'function' ? patch(base) : patch
            info.pepperUpgrade = { ...base, ...resolved }
            await db.setItem(baseInfoKey, info)
        } finally {
            db.close()
        }
    })
}

/**
 * Whether the CURRENT wallet still lives under the public-legacy pepper: a live (non-retired)
 * record whose pepperKind is not 'install'. Drives the "needs upgrade" decision. Reads are cheap
 * and never mutate; the record id alone can't tell us, so we look at the stamped pepperKind and
 * fall back to "legacy" for pre-existing rows that predate the stamp.
 */
const walletOnLegacyPepper = async (): Promise<{ exists: boolean; onLegacy: boolean }> => {
    const db = privateKeyTable()
    try {
        const rows = await db.getAll<PrivateKeyStoreRecord>()
        const live = rows.filter(r => r && !r.retired)
        if (live.length === 0) return { exists: false, onLegacy: false }
        // Any live row not stamped 'install' is treated as legacy (undefined = pre-stamp = legacy).
        // The predicate itself is pure + unit-tested (utils/record-candidates.js).
        return { exists: true, onLegacy: liveRowsOnLegacyPepper(live) }
    } catch (error) {
        console.error('Failed to read wallet pepper kind:', error)
        return { exists: false, onLegacy: false }
    } finally {
        db.close()
    }
}

/**
 * Compute the panel-facing security status (upgrade + re-export prompts), folding the pure
 * upgrade-policy decision with persisted counters. Never throws: on read failure it reports a
 * quiet state so the unlock flow is never blocked by status plumbing.
 */
export const getSecurityStatus = async (): Promise<{
    needsUpgrade: boolean; needsReexport: boolean; reexportBadge: boolean;
}> => {
    try {
        const info = await getSealxInfo()
        const { exists, onLegacy } = await walletOnLegacyPepper()
        const pu = info?.pepperUpgrade
        const upgradedSinceLastBackup =
            (pu?.status === UPGRADE_STATUS_DONE) &&
            (pu.lastBackupAt ?? 0) < (pu.at ?? 0)
        return securityStatus({
            walletExists: exists,
            onLegacyPepper: onLegacy,
            upgradePrompts: pu?.upgradePrompts ?? 0,
            reexportPrompts: pu?.reexportPrompts ?? 0,
            upgradedSinceLastBackup,
            ...pinAdvisoryState(info),
        })
    } catch (error) {
        console.error('getSecurityStatus failed; hiding prompts:', error)
        return { needsUpgrade: false, needsReexport: false, reexportBadge: false }
    }
}

/** The freshness window for a weak-PIN verdict: a stale rating must not resurface indefinitely. */
const PIN_ADVISORY_FRESHNESS_MS = 120 * 24 * 60 * 60 * 1000

/**
 * Fold the persisted PIN verdict into the shape the pure policy reads. A verdict simply does not
 * exist until a build that rates PINs has seen a successful unlock, so there is no "too old to
 * trust" case to model here — only a freshness window against a stale 'weak' surviving months
 * after the user changed their PIN (the reset screen reports a fresh verdict).
 */
const pinAdvisoryState = (info: SealxBaseInfo | null) => {
    const pin = info?.pinPolicy
    return {
        level: pin?.level,
        reportedAt: pin?.reportedAt,
        pinPrompts: pin?.pinPrompts ?? 0,
        now: Date.now(),
        freshnessMs: PIN_ADVISORY_FRESHNESS_MS,
    }
}

/** Record that an upgrade prompt was shown (bumps the soft-cap counter). */
export const recordUpgradePrompt = async () => {
    // Increment INSIDE the lock so two concurrent prompt shows cannot both read N and write N+1.
    await updatePepperUpgrade((base) => ({ upgradePrompts: (base.upgradePrompts ?? 0) + 1 }))
}

/** Record that a re-export prompt was shown. */
export const recordReexportPrompt = async () => {
    await updatePepperUpgrade((base) => ({ reexportPrompts: (base.reexportPrompts ?? 0) + 1 }))
}

/** Mark the protection upgrade complete (starts the re-export obligation clock). */
export const markProtectionUpgraded = async () => {
    await updatePepperUpgrade({ status: 'done', at: Date.now() })
}

/** Mark that a fresh backup was taken (clears the re-export obligation). */
export const markBackupTaken = async () => {
    await updatePepperUpgrade({ lastBackupAt: Date.now(), reexportPrompts: 0 })
}

/**
 * Mark an existing installation as pre-rotation, once, at update time.
 *
 * The rotation itself cannot run here: it needs the raw PIN (the pepper lives inside
 * `SHA256(pin + pepper)`), and the SW never sees one. So onInstalled only *detects and flags*, and
 * the panel offers the upgrade on the next unlock (/security-upgrade).
 *
 * `priorInfo` must be the base-info read BEFORE `initializeSealxInfo()` overwrote `version` — that
 * stored version is what proves this build replaced an older one. Existing bookkeeping is never
 * re-seeded, so releasing more often cannot reset a user's prompt counters or undo an upgrade they
 * already completed.
 *
 * @returns true when the marker was written (also true-ish for logging/telemetry in tests)
 */
export const seedProtectionDetection = async (opts: {
    reason?: string
    priorInfo: SealxBaseInfo | null
}): Promise<boolean> => {
    try {
        const { exists, onLegacy } = await walletOnLegacyPepper()
        const decision = decideUpgradeSeed({
            reason: opts.reason,
            hasPriorInfo: !!opts.priorInfo,
            priorVersion: opts.priorInfo?.version,
            currentVersion: chrome.runtime.getManifest().version,
            existingStatus: opts.priorInfo?.pepperUpgrade?.status,
            walletExists: exists,
            onLegacyPepper: onLegacy,
        })
        if (!decision.seed) return false
        await updatePepperUpgrade({
            status: UPGRADE_STATUS_PENDING,
            detectedAt: Date.now(),
            fromVersion: opts.priorInfo?.version ?? '',
        })
        console.log('[pepper-upgrade] marked this installation as pre-rotation; the panel will offer it')
        return true
    } catch (error) {
        // Detection is advisory: if it fails, the per-record pepperKind still drives the prompt.
        console.error('Failed to seed protection detection:', error)
        return false
    }
}

/**
 * Record what the PANEL thought of the PIN it just unlocked with.
 *
 * The SW never receives a raw PIN, so it cannot rate one — the panel rates it during a successful
 * unlock and reports the verdict here. ALL THREE levels are persisted, 'strong' included: a strong
 * verdict OVERWRITES a prior weak/fair one so the advisory clears (a fresh strong login writing a
 * 'strong' row is harmless). `acknowledged` is set when the user has already been shown the reason
 * and chose to keep the PIN (the creation/reset dialog): the counter is parked at the cap so a
 * knowingly-weak PIN gets the quiet badge-only treatment instead of being re-nagged. Otherwise an
 * existing counter is preserved — logging in again must not reset it.
 */
export const recordPinPolicyAssessment = async (opts: {
    level: 'weak' | 'fair' | 'strong'
    reasons?: string[]
    acknowledged?: boolean
}): Promise<void> => {
    // 'strong' is persisted, not skipped: it OVERWRITES a prior weak/fair verdict so the advisory
    // clears. (Previously a strong verdict was a no-op, which left a stored weak naging for up to
    // the freshness window after the user changed their PIN to a strong one.)
    // An UNKNOWN level is ignored, not coerced to 'fair': silently storing 'fair' for a value the
    // caller did not mean would arm a weak-PIN advisory out of garbage.
    const level = opts?.level
    if (level !== 'weak' && level !== 'fair' && level !== 'strong') return
    const reasons = Array.isArray(opts?.reasons)
        ? opts.reasons.filter((r) => typeof r === 'string').slice(0, 8)
        : []
    await withDbLock(async () => {
        const db = sealxTable()
        try {
            const info = await db.getItem<SealxBaseInfo>(baseInfoKey)
            if (!info) return
            info.pinPolicy = {
                level,
                reasons,
                reportedAt: Date.now(),
                pinPrompts: opts?.acknowledged ? MAX_PROMPTS : (info.pinPolicy?.pinPrompts ?? 0),
            }
            await db.setItem(baseInfoKey, info)
        } finally {
            db.close()
        }
    })
}

/** Count a shown weak-PIN advisory against the soft cap. */
export const recordPinPrompt = async (): Promise<void> => {
    await withDbLock(async () => {
        const db = sealxTable()
        try {
            const info = await db.getItem<SealxBaseInfo>(baseInfoKey)
            if (!info?.pinPolicy) return
            info.pinPolicy = { ...info.pinPolicy, pinPrompts: info.pinPolicy.pinPrompts + 1 }
            await db.setItem(baseInfoKey, info)
        } finally {
            db.close()
        }
    })
}

/**
 * Initializes the base information record for SealX extension
 *
 * @returns Promise resolving to the created SealxBaseInfo record
 * @remarks
 * - Sets the current extension version from manifest
 * - Records the installation timestamp
 * - Initializes with empty address (to be updated later)
 */
export const initializeSealxInfo = async (time?: number) => {
    const db = sealxTable()
    try {
        const version = chrome.runtime.getManifest().version
        const existing = await db.getItem<SealxBaseInfo>(baseInfoKey)
        const info = {
            ...existing,
            version,
            installedTime: existing?.installedTime ?? Date.now(),
            address: existing?.address ?? '',
            // clamp, not passthrough: a value poisoned by the old unvalidated set-screen-off-timer
            // path must not be carried forward when the record is rewritten on upgrade.
            sessionTimeout: time ?? clampSessionTimeout(existing?.sessionTimeout, 5)
        } as SealxBaseInfo
        return await db.setItem(baseInfoKey, info)
    } finally {
        db.close()
    }
}

export const setSealxSessionTimeout = async (time: number) => {
    const db = sealxTable()
    try {
        const info = await db.getItem<SealxBaseInfo>(baseInfoKey);
        if (info) {
            info.sessionTimeout = time
            return await db.setItem(baseInfoKey, info)
        } else {
            return initializeSealxInfo(time)
        }

    } finally {
        db.close()
    }
}

/**
 * Installs IndexedDB database with specified tables/object stores
 *
 * @param dbName - Name of the database to create/upgrade
 * @param tables - Array of table/object store names to create
 * @returns Promise that resolves when database is ready
 * @remarks
 * - Creates a new database or upgrades existing one to specified version
 * - Creates all specified tables if they don't exist
 * - Resolves immediately if DB already exists at target version (no upgrade needed)
 * - Used during initial extension setup
 */
export const installDB = (dbName: string, tables: string[], version: number = 1) => {
    return new Promise((resolve) => {
        const request = indexedDB.open(dbName, version);
        request.onupgradeneeded = () => {
            const db = request.result;
            for (const table of tables) {
                if (!db.objectStoreNames.contains(table)) {
                    db.createObjectStore(table);
                }
            }
        };
        request.onsuccess = () => {
            request.result.close()
            resolve(true)
        };
        request.onerror = () => {
            resolve(false)
        };
    })
}





/**
 * Generates a new session for a user with expiration
 * @param pin - User's PIN for address verification
 * @param host - Optional host domain for the session
 * @param userId - Optional user identifier
 * @returns Promise resolving to the created SealxSession
 * @throws PinError if address cannot be retrieved
 */
export const generateSession = async (pin: string, host: string = '', userId: string = '', legacyMaterial?: string) => {
    const key = sessionKey(host, userId)
    const sessionId = CryptoJS.SHA256(key + Date.now()).toString()
    const sealxInfo = await getSealxInfo()
    // Read through clampSessionTimeout so a pre-fix poisoned value (e.g. 1e12 written by a page)
    // cannot keep auto-lock disabled after the extension is upgraded. 3 is the historical default.
    const expire = Date.now() + clampSessionTimeout(sealxInfo?.sessionTimeout, 3) * 60 * 1000
    const address = await getAddressByPin(pin, legacyMaterial)
    if (!address) {
        throw new PinError()
    }
    const setSession = sessionStore.getState().setSession
    const pk = await getPrivateKey(pin, legacyMaterial)
    if (!pk) {
        throw new PinError()
    }
    setSessionPrivateKey(host, userId, pk)
    const capability = createSigningCapability({
        id: sessionId,
        address,
        host,
        userId,
        expiresAt: expire
    })

    const session: SealxSession = {
        address,
        expire,
        host,
        userId,
        sessionId,
        capabilityId: capability.id
    }

    setSession(session)
    // Issue the per-session auth secret now so it always exists for the session's
    // lifetime. Handlers attach it to their replies; it is never stored on the session.
    await createAuthStore(chrome.storage.session).issue(sessionId)
    return session
}

export const pkHex = async (pin: string, host: string = '', userId: string = '', expire: number = 0, sessionId: string = '', legacyMaterial?: string) => {
    const address = await getAddressByPin(pin, legacyMaterial)
    if (!address) {
        throw new PinError()
    }
    const pk = await getPrivateKey(pin, legacyMaterial)
    // Previously returned '' here, which the export flow happily wrote into a bundle that could
    // never import ("Import key failed"). Fail loudly instead of producing an empty backup.
    if (!pk) {
        throw new PinError()
    }
    const k = CryptoJS.SHA256(`sealx-export-v1:${sessionId}:${host}:${userId}:${expire}`).toString(CryptoJS.enc.Hex)
    const pkObj = await encodePrivateKey(address, pk, k)
    return strToHex(JSON.stringify(pkObj))
}


/**
 * Creates a database wrapper instance for the user table
 * @returns Database wrapper configured for the 'user' table
 */
export const userTable = () => dbStorageWrapper('sealx', 'user')

/**
 * Adds or updates a user record in the database (upsert).
 * Unlike the previous create-only behavior, this persists pk/email/userName onto
 * an existing record, so a bind's pk is not silently dropped when the record was
 * already created by an earlier LOGIN/CONNECT.
 * @param userId - Unique user identifier
 * @param host - Domain host associated with the user
 * @returns Promise resolving to the created/updated SealxAccount
 */
export const addUser = async (userId: string, host: string, user?: SealxAccount) => {
    // nosemgrep: sealx.crypto.weak-hash-md5-sha1 -- MD5 here is a deterministic DB index key (host:userId), not a security primitive
    const key = CryptoJS.MD5(`${host}:${userId}`).toString()
    const db = userTable()
    try {
        const existing = await db.getItem<SealxAccount>(key)
        // Key-deriving args go last so a caller's user.userId/user.host can't desync from `key`.
        const record = mergeUserRecord(existing, { ...(user ?? {}), userId, host })
        if (shouldPersistUser(existing, user)) {
            await db.setItem(key, record)
        }
        return record as SealxAccount
    } finally {
        db.close()
    }
}

/**
 * Retrieves a user record from the database
 * @param userId - Unique user identifier
 * @param host - Domain host associated with the user
 * @returns Promise resolving to SealxAccount or undefined if not found
 */
export const getUser = async (userId: string, host: string) => {
    // nosemgrep: sealx.crypto.weak-hash-md5-sha1 -- MD5 here is a deterministic DB index key (host:userId), not a security primitive
    const key = CryptoJS.MD5(`${host}:${userId}`).toString()
    const db = userTable()
    try {
        const record = await db.getItem<SealxAccount>(key)
        return record
    } finally {
        db.close()
    }
}
