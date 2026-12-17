import { MessageChannel, SealxTopic } from "sealx-message"
import messager from "../messager"
import CryptoJS from "crypto-js"
import type { Eip712Struct, SealxSession } from "sealx-core"
import { clearAuthSecret, getAuthSecret, setAuthSecret } from '@src/entries/popup/state/auth-secret'
import { buildAuthedRequest } from '@src/providers/request-auth'
import { stripAuthSecret } from '../state/auth-secret-util.js'
import {
    ensureInstallPepper,
    LEGACY_PEPPER,
    PEPPER_KIND_CURRENT,
    PEPPER_KIND_LEGACY,
} from '@src/entries/background/utils/install-pepper'

// The historical public pepper lives in utils/install-pepper.js (shared with background-side
// modules). Re-exported here for callers of the panel client.
export { LEGACY_PEPPER, PEPPER_KIND_CURRENT, PEPPER_KIND_LEGACY }
export type PepperKind = 'public-legacy' | 'install'

declare global {
    interface Window {
        checkSessionExpire: (userId: string, host: string) => Promise<boolean>
        checkInitialed: () => Promise<boolean>
        initialize: () => Promise<string>
        checkPin: (pin: string) => Promise<boolean>
    }
}

/**
 * Hashes a pin with the CURRENT (per-install random) pepper using SHA256.
 * Async because the pepper must be read from (or lazily generated into) chrome.storage.local.
 * Use `hashPinLegacyPublic` to derive material for the historical public pepper.
 * @param pin The pin to hash
 * @returns Hex string of the hashed pin
 */
export const hashPin = async (pin: string): Promise<string> => {
    const pepper = await ensureInstallPepper()
    return CryptoJS.SHA256(pin + pepper).toString(CryptoJS.enc.Hex)
}

/**
 * Hashes a pin with the LEGACY (public) pepper. Used ONLY to locate/dedup records written before
 * the per-install pepper existed. Stays synchronous (no storage read) and fails loudly if the
 * constant is ever lost, rather than deriving against an empty pepper and stranding records.
 */
export const hashPinLegacy = (pin: string): string => {
    if (!LEGACY_PEPPER) {
        throw new Error('LEGACY_PEPPER unavailable; cannot locate records from the old pepper.')
    }
    return CryptoJS.SHA256(pin + LEGACY_PEPPER).toString(CryptoJS.enc.Hex)
}

/**
 * Gets the Chrome extension background page
 * @returns Promise resolving to the background page or null if not available
 */
export const getBackground = async (): Promise<Window | null> => {
    return await chrome.extension.getBackgroundPage()
}

/**
 * Helper function to send messages with error handling
 * @param payload The message payload
 * @param topic The message topic
 * @returns Promise resolving to the response payload
 */
const SENSITIVE_TOPICS = new Set<SealxTopic>([SealxTopic.SIGN, SealxTopic.BIND_PK])

const sendMessage = async <T>(payload: unknown, topic: SealxTopic): Promise<T> => {
    try {
        if (SENSITIVE_TOPICS.has(topic)) {
            const held = getAuthSecret()
            if (held) {
                const requestId = crypto.randomUUID()
                const authed = await buildAuthedRequest(
                    { topic, payload, header: { requestId } },
                    { secret: held.secret, sessionId: held.sessionId, now: Date.now() },
                )
                const authHeader = authed.header?._auth
                if (authHeader) {
                    const res = await messager.send(payload, topic, MessageChannel.BACKGROUND, requestId, { _auth: authHeader })
                    return res.payload
                }
                console.warn('[TRACE-AUTH:PANEL] could not sign sensitive request (no _auth); sending unauthenticated', { topic })
            } else {
                console.warn('[TRACE-AUTH:PANEL] no auth secret held; sending sensitive request unauthenticated', { topic })
            }
        }
        const res = await messager.send(payload, topic, MessageChannel.BACKGROUND)
        return res.payload
    } catch (error) {
        console.error(`Error in ${topic}:`, error)
        throw error
    }
}

/**
 * Initializes SealX with the given pin
 * @param pin The pin to initialize with
 * @returns Promise resolving when initialization is complete
 */
export const initializeSealx = async (pin: string): Promise<string> => {
    return await sendMessage<string>(await hashPin(pin), SealxTopic.INITIALIZE)
}

/**
 * Resets the SealX pin
 * @param address The user address
 * @param old The old pin
 * @param pin The new pin
 * @returns Promise resolving when pin reset is complete
 */
export const resetSealxPin = async (address: string, old: string, pin: string): Promise<string> => {
    const [oldMaterial, newMaterial] = await Promise.all([hashPin(old), hashPin(pin)])
    return await sendMessage<string>({
        address,
        old: oldMaterial,
        // Legacy public-pepper material for `old`: lets the SW find a pre-install-pepper record
        // so a PIN reset works before the (prompted) protection upgrade has run.
        oldLegacy: hashPinLegacy(old),
        pin: newMaterial
    }, SealxTopic.RESET_PIN)
}

/**
 * Checks if the given pin is valid
 * @param pin The pin to check
 * @returns Promise resolving to boolean indicating if pin is valid
 */
export const checkPin = async (pin: string): Promise<boolean> => {
    return await sendMessage<boolean>(
        { pin: await hashPin(pin), legacyPin: hashPinLegacy(pin) },
        SealxTopic.CHECK_PIN,
    )
}

/**
 * Migrates a PIN-keyed private-key record from the legacy (public) pepper to the current
 * per-install pepper, in place. The background server already only holds the *hashed* material,
 * so we send both the current (install-pepper) and legacy material and let it locate the record
 * by either id and rewrite it atomically. Idempotent and a no-op when the record is already on
 * the install pepper or does not exist yet.
 *
 * CALL THIS ONLY FROM THE UPGRADE SCREEN. It is a PIN-verifying operation: the SW applies the
 * persistent PIN throttle and charges a failure on a miss. Chaining it before another PIN-bearing
 * call (login/export/import/reset) bills one typo TWICE, halving the user's real attempt budget, and
 * it would also rotate the pepper without the confirmation the flow is built around. Unlock does not
 * need it — dual-material resolution opens a legacy record directly.
 */
export type MigrateOutcome = 'current' | 'migrated' | 'none' | 'failed'

/**
 * Run the pepper protection migration for a raw PIN. Returns an outcome so callers (the security
 * upgrade screen) can react; login/export/import/reset treat it as best-effort and ignore the
 * value. 'failed' is deliberately not thrown: migration must never block the primary operation.
 */
export const migrateSessionKey = async (pin: string): Promise<MigrateOutcome> => {
    try {
        const status = await sendMessage<MigrateOutcome>(
            { pin: await hashPin(pin), oldPin: hashPinLegacy(pin) },
            SealxTopic.KEY_MIGRATE,
        )
        // SW returns the opaque status enum; normalize anything unexpected to 'failed'.
        return status === 'migrated' || status === 'current' || status === 'none' ? status : 'failed'
    } catch (error) {
        // Migration is best-effort and must never block the primary operation.
        console.warn('[migrateSessionKey] skipped:', error)
        return 'failed'
    }
}

/**
 * Logs in with the given pin
 * @param pin The pin to login with
 * @param userId Optional user ID
 * @param host Optional host
 * @returns Promise resolving when login is complete
 */
export const login = async (pin: string, userId: string = '', host: string = ''): Promise<SealxSession> => {
    const res = await sendMessage<SealxSession & { authSecret?: string }>({
        pin: await hashPin(pin),
        // Legacy public-pepper material so a pre-install-pepper record can still be unlocked
        // (and transparently migrated by KEY_MIGRATE) before the user runs the protection upgrade.
        legacyPin: hashPinLegacy(pin),
        userId,
        host
    }, SealxTopic.LOGIN)
    // Split at the source: every caller gets a secret-free session, and the secret
    // goes to the in-memory holder only (never persisted, never returned to callers).
    const { session: sessionOnly, authSecret } = stripAuthSecret(res)
    if (authSecret) {
        setAuthSecret(authSecret, sessionOnly.sessionId)
    } else {
        // Secretless login (e.g. account switch): drop any stale secret so it is
        // never paired with this session's requests.
        clearAuthSecret()
    }
    return sessionOnly as SealxSession
}

/**
 * Checks if SealX is initialized
 * @returns Promise resolving to boolean indicating initialization status
 */
export const checkInitialed = async (): Promise<string> => {
    return await sendMessage<string>(true, SealxTopic.CHECK_INITIALIZED)
}

/**
 * Gets the current session timeout
 * @returns Promise resolving to the timeout in milliseconds
 */
export const getSealxSessionTimeout = async (): Promise<number> => {
    return await sendMessage<number>('', SealxTopic.GET_SCREEN_OFF_TIMER)
}

/**
 * Sets the session timeout
 * @param time Timeout in milliseconds
 * @returns Promise resolving to the new timeout value
 */
export const setSessionTimeout = async (time: number): Promise<number> => {
    return await sendMessage<number>(time, SealxTopic.SET_SCREEN_OFF_TIMER)
}


/**
 * Verifies the temporary code for import
 * @param tpPin The temporary pin to verify
 * @param ecSession The ecSession content from file
 * @returns Promise resolving to boolean indicating if verification succeeded
 */
/**
 * Verify the recovery password against a backup file.
 * Resolves to `{ ok: true, format }` — `'v2'` is a self-describing bundle (carries its own wallet
 * address, fully identified); `'v1'` is a legacy bundle that holds a wallet but NOT its address, so
 * the caller must warn before the login step overwrites the current wallet. On failure it resolves
 * to `{ ok: false, code }` where code distinguishes `wrong-password` (the file is intact, the
 * password did not open it) from `corrupted` / `unsupported-format` (the FILE is the problem), so
 * the panel can stop telling people to retype a good password for a damaged file.
 */
export const verifyTempCode = async (
    tpPin: string,
    ecSession: string,
): Promise<
    | { ok: true, format: 'v2' | 'v1' }
    | { ok: false, code: 'wrong-password' | 'corrupted' | 'unsupported-format' }
> => {
    return await sendMessage<
        | { ok: true, format: 'v2' | 'v1' }
        | { ok: false, code: 'wrong-password' | 'corrupted' | 'unsupported-format' }
    >({
        tpPin: await hashPin(tpPin),
        // Old bundles were keyed with the legacy public-pepper material; send it too so both
        // generations keep importing.
        tpPinLegacy: hashPinLegacy(tpPin),
        ecSession,
    }, SealxTopic.VERIFY_TEMP_CODE)
}

/**
 * Complete a backup import. The SW verifies the login PIN (`checkPin`) before decoding, derives the
 * record id from that PIN and resolves the wallet address itself — so the address returned here is
 * the one the pin owns, NOT a value taken from the file.
 * @returns the imported wallet address and which format generation the file was
 */
export const importKey = async (
    pin: string, ecSession: string, tpPin: string,
): Promise<{ address: string, format: 'v2' | 'v1' }> => {
    const [pinMaterial, tpMaterial] = await Promise.all([hashPin(pin), hashPin(tpPin)])
    return await sendMessage<{ address: string, format: 'v2' | 'v1' }>({
        pin: pinMaterial,
        legacyPin: hashPinLegacy(pin),
        ecSession,
        tpPin: tpMaterial,
        tpPinLegacy: hashPinLegacy(tpPin),
    }, SealxTopic.IMPORT_KEY)
}

export const bindKey = async (userId: string, host: string, pk: string): Promise<string> => {
    return await sendMessage<string>({ userId, host, pk }, SealxTopic.BIND_PK)
}

/**
 * Exports private key as hex-encoded encrypted data
 * @param pin - User's PIN for decryption
 * @param host - Optional host domain
 * @param userId - Optional user identifier
 * @param expire - Optional expiration timestamp
 * @param sessionId - Optional session identifier
 * @returns Promise resolving to hex-encoded encrypted private key
 */
export const pkHex = async (
    pin: string,
    host: string = '',
    userId: string = '',
    expire: number = 0,
    sessionId: string = ''
): Promise<string> => {
    return await sendMessage<string>({
        pin: await hashPin(pin),
        legacyPin: hashPinLegacy(pin),
        host, userId, expire, sessionId,
    }, SealxTopic.PK_HEX)
}

/**
 * Reads the panel-facing security status: whether to prompt the protection upgrade, whether a
 * portable re-export is owed, and the badge-only tail of each after the soft prompt cap.
 * Never throws for the caller: on failure the UI just shows no prompt.
 */
export const getSecurityStatus = async (): Promise<{
    needsUpgrade: boolean; upgradeBadge: boolean;
    needsReexport: boolean; reexportBadge: boolean;
    needsPinChange: boolean; pinBadge: boolean;
}> => {
    const quiet = {
        needsUpgrade: false, upgradeBadge: false,
        needsReexport: false, reexportBadge: false,
        needsPinChange: false, pinBadge: false,
    }
    try {
        return await sendMessage<{
            needsUpgrade: boolean; upgradeBadge: boolean;
            needsReexport: boolean; reexportBadge: boolean;
            needsPinChange: boolean; pinBadge: boolean;
        }>(true, SealxTopic.GET_SECURITY_STATUS)
    } catch {
        return quiet
    }
}

/** Tell the SW that a security prompt was shown (or a fresh backup completed), so it can cap the
 * nagging / clear the re-export obligation. Best-effort: never breaks the primary operation. */
export const recordSecurityPrompt = async (kind: 'upgrade' | 'reexport' | 'backup' | 'pin'): Promise<void> => {
    try {
        await sendMessage<boolean>({ kind }, SealxTopic.RECORD_SECURITY_PROMPT)
    } catch (error) {
        console.warn('[recordSecurityPrompt] skipped:', error)
    }
}

/**
 * Report the strength of the PIN that just unlocked the wallet, so the SW can offer a PIN change
 * for one chosen before this build. The raw PIN never leaves the panel — only the verdict and the
 * reason codes do. Best-effort: an advisory must never break a successful login.
 */
export const reportPinPolicy = async (assessment: {
    level: 'weak' | 'fair' | 'strong';
    reasons?: string[];
    acknowledged?: boolean;
}): Promise<void> => {
    try {
        await sendMessage<boolean>(assessment, SealxTopic.RECORD_PIN_POLICY)
    } catch (error) {
        console.warn('[reportPinPolicy] skipped:', error)
    }
}

export const sign = async (userId: string, host: string, signContent: Eip712Struct | Eip712Struct[]): Promise<{ signature: string, address: string } | { signature: string, address: string }[] | null> => {
    return await sendMessage({ userId, host, signContent }, SealxTopic.SIGN)
}

export const clearSessionPrivateKey = async (host: string = '', userId: string = '') => {
    await chrome.runtime.sendMessage({
        type: 'sealx-clear-session-private-key',
        host,
        userId
    })
}

export const closeWindow = async () => {
    try {
        await sendMessage(null, SealxTopic.CLOSE)
    } catch (error) {
        console.error('[closeWindow] sendMessage error:', error)
    }
    // Side Panel 模式下 window.close() 无效，不再调用
}
