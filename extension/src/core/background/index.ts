import { MessageChannel, SealxTopic } from "sealx-message"
import messager from "../messager"
import CryptoJS from "crypto-js"
import type { Eip712Struct, SealxSession } from "sealx-core"
import { clearAuthSecret, getAuthSecret, setAuthSecret } from '@src/entries/popup/state/auth-secret'
import { buildAuthedRequest } from '@src/providers/request-auth'
import { stripAuthSecret } from '../state/auth-secret-util.js'

// Historical (pre-rotation) pepper. This value is PUBLIC: it was committed to git
// history and MUST be shipped inside the extension so records written under it can
// be located and migrated on unlock — so it cannot be hidden from the bundle.
// It is env-overridable (VITE_LEGACY_SEALX_KEY) so production can inject it from a
// secret and eventually stop shipping the literal; the hardcoded value below is a
// last-resort fallback ONLY, to avoid locking users out if the env var is missing.
const LEGACY_SEALX_KEY =
    import.meta.env.VITE_LEGACY_SEALX_KEY ||
    '7f35d4e45d3724baa39beb35202c6955a55e24fff815335c4c72b86d3b8ffa7c'
const SEALX_KEY = import.meta.env.VITE_SEALX_KEY || LEGACY_SEALX_KEY

/**
 * Pepper generation currently in use. Bump to 2 (and set VITE_SEALX_KEY to the
 * NEW, rotated pepper) when performing the Step B rotation. While version === 1 the
 * old pepper is also the current one, so legacy key migration is a no-op.
 */
export const SEALX_KEY_VERSION = Number(import.meta.env.VITE_SEALX_KEY_VERSION ?? 1)

declare global {
    interface Window {
        checkSessionExpire: (userId: string, host: string) => Promise<boolean>
        checkInitialed: () => Promise<boolean>
        initialize: () => Promise<string>
        checkPin: (pin: string) => Promise<boolean>
    }
}

/**
 * Hashes a pin with the SEALX_KEY using SHA256
 * @param pin The pin to hash
 * @returns Hex string of the hashed pin
 */
export const hashPin = (pin: string): string => {
    return CryptoJS.SHA256(pin + SEALX_KEY).toString(CryptoJS.enc.Hex)
}

/**
 * Hashes a pin with the LEGACY pepper — only meaningful once the pepper has been
 * rotated (SEALX_KEY_VERSION >= 2). Used to locate and migrate records written
 * under the old pepper. At version 1 it equals hashPin().
 */
export const hashPinLegacy = (pin: string): string => {
    // Fail loudly rather than derive against an empty/undefined pepper — the latter
    // would silently produce a wrong id and strand records from migration.
    if (!LEGACY_SEALX_KEY) {
        throw new Error('LEGACY_SEALX_KEY unavailable; cannot migrate records from the old pepper.')
    }
    return CryptoJS.SHA256(pin + LEGACY_SEALX_KEY).toString(CryptoJS.enc.Hex)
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
    return await sendMessage<string>(hashPin(pin), SealxTopic.INITIALIZE)
}

/**
 * Resets the SealX pin
 * @param address The user address
 * @param old The old pin
 * @param pin The new pin
 * @returns Promise resolving when pin reset is complete
 */
export const resetSealxPin = async (address: string, old: string, pin: string): Promise<string> => {
    return await sendMessage<string>({
        address,
        old: hashPin(old),
        pin: hashPin(pin)
    }, SealxTopic.RESET_PIN)
}

/**
 * Checks if the given pin is valid
 * @param pin The pin to check
 * @returns Promise resolving to boolean indicating if pin is valid
 */
export const checkPin = async (pin: string): Promise<boolean> => {
    return await sendMessage<boolean>(hashPin(pin), SealxTopic.CHECK_PIN)
}

/**
 * Migrates a PIN-keyed private-key record from the legacy pepper to the current
 * one, in place. The background server already only holds the *hashed* material,
 * so we send both the new (current-pepper) and legacy material and let it locate
 * the record by either id and rewrite it atomically. Idempotent and a no-op unless
 * the pepper was rotated (SEALX_KEY_VERSION >= 2) and a legacy record still exists.
 * Safe to call before every PIN-bearing operation.
 */
export const migrateSessionKey = async (pin: string): Promise<void> => {
    try {
        await sendMessage<void>(
            { pin: hashPin(pin), oldPin: hashPinLegacy(pin) },
            SealxTopic.KEY_MIGRATE,
        )
    } catch (error) {
        // Migration is best-effort and must never block the primary operation.
        console.warn('[migrateSessionKey] skipped:', error)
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
        pin: hashPin(pin),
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
export const verifyTempCode = async (tpPin: string, ecSession: string): Promise<boolean> => {
    return await sendMessage<boolean>({ tpPin: hashPin(tpPin), ecSession }, SealxTopic.VERIFY_TEMP_CODE)
}

export const importKey = async (pin: string, ecSession: string, tpPin: string): Promise<string> => {
    return await sendMessage<string>({ pin: hashPin(pin), ecSession, tpPin: hashPin(tpPin) }, SealxTopic.IMPORT_KEY)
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
    return await sendMessage<string>({ pin: hashPin(pin), host, userId, expire, sessionId }, SealxTopic.PK_HEX)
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
