import {
    decodeEncryptedPrivateKey,
    hexToStr,
    strToHex,
} from '@src/entries/background/utils/crypto';
import {
    decryptPrivateKey,
    encryptPrivateKey,
    slatGenerator,
    DataCorruptedError,
    type SealxSession,
} from 'sealx-core';
import {
    BACKUP_INNER_V1_PREFIX,
    v1InnerKeyMaterial,
} from '@src/entries/background/utils/backup-v2';
import type { PrivateKeyStoreRecord } from '@src/entries/background/models';
import CryptoJS from 'crypto-js';

/**
 * Generates a unique session key string from host and user ID
 * @param host - The host domain (defaults to 'default' if empty)
 * @param userId - The user identifier (defaults to 'default' if empty)
 * @returns string - Formatted session key string "host:userId"
 */
export const sessionKey = (host: string = '', userId: string = '') => {
    return `${host ? host : 'default'}:${userId ? userId : 'default'}`;
};

/** The pre-`pkKdf` variant of the v1 inner key, MD5 of the same session fields concatenated.
 *  The SHA256 template itself lives in backup-v2.js, with the format. */
const md5InnerKey = (session: Partial<SealxSession> = {}) =>
    CryptoJS.MD5(
        `${session.sessionId ?? ''}${session.host ?? ''}${session.userId ?? ''}${session.expire ?? ''}`
    ).toString();

const sha256InnerKey = (session: Partial<SealxSession> = {}) =>
    CryptoJS.SHA256(v1InnerKeyMaterial(session)).toString(CryptoJS.enc.Hex);

/**
 * Parse the exported `pk` blob (hex of a private-key store record) and decrypt its inner layer.
 *
 * This is the ONE place that knows the v1 inner-layer rules, so a reader and a re-exporter cannot
 * drift apart: a v2 export has to open a v1-shaped record before it can re-wrap it.
 *
 * A structural failure (not hex, not JSON, missing fields) is reported as {@link DataCorruptedError}
 * so callers can tell "damaged file" from "wrong key" — the distinction the old catch-all hid.
 *
 * @param pk - the record, hex-encoded (as `SealxSession.pk` carries it)
 * @param session - the session the record belongs to: for a v1 FILE this must be the session carried
 *   inside the file, never the ambient one, or the inner key is derived from the wrong metadata.
 * @returns the decrypted private key (hex)
 */
export const decodeBundlePrivateKey = async (
    pk: string,
    session: Partial<SealxSession> = {},
): Promise<string> => {
    if (typeof pk !== 'string' || pk === '') {
        throw new DataCorruptedError('Backup payload is empty');
    }
    let pkStr: string;
    try {
        pkStr = hexToStr(pk);
    } catch {
        throw new DataCorruptedError('Backup payload is not valid hex');
    }
    let record: PrivateKeyStoreRecord;
    try {
        record = JSON.parse(pkStr) as PrivateKeyStoreRecord;
    } catch {
        throw new DataCorruptedError('Backup payload is not valid JSON');
    }
    if (!record || typeof record !== 'object' || !record.encrypted || !record.iv || !record.slat) {
        throw new DataCorruptedError('Backup payload is missing required fields');
    }

    const address = typeof session.address === 'string' ? session.address : '';
    try {
        return await decodeEncryptedPrivateKey(record, sha256InnerKey(session), address);
    } catch (error) {
        // `pkKdf` is the marker that says "this record uses the sha256 inner key". Without it the
        // record may predate that marker AND the key, in which case the MD5 variant is correct. The
        // retry is bounded and explicit; it is never an unbounded "try another cipher" fallback.
        if (record.pkKdf === 'sha256-v1') throw error;
        return await decodeEncryptedPrivateKey(record, md5InnerKey(session), address);
    }
};

/**
 * Convenience wrapper for callers holding a full session object.
 * @param session - the session whose `pk` should be opened
 * @returns Promise<any> - the decoded private key, or null if the session carries none
 */
export const decodeSessionPrivateKey = async (session: SealxSession) => {
    if (!session?.pk) return null;
    return await decodeBundlePrivateKey(session.pk, session);
};

/**
 * Encrypts and encodes a SealxSession using the user's PIN
 * @param pin - The user's PIN material used for encryption
 * @param session - The session object to encode
 * @returns Promise<string> - Hex encoded string containing encrypted session data
 */
export const encodeSession = async (pin: string, session: SealxSession) => {
    const jsonStr = JSON.stringify(session);
    const salt = slatGenerator();
    const res = await encryptPrivateKey(jsonStr, pin, salt);
    const encodeObj = {
        salt,
        ...res,
    };
    return strToHex(JSON.stringify(encodeObj));
};

/**
 * Decodes and decrypts an encoded SealxSession using the user's PIN
 *
 * Accepts both wrappings that have shipped: hex (current) and a bare base64 object (older). A file
 * that is neither is reported as corruption rather than left to fail as a wrong password.
 *
 * @param pin - The user's PIN material used for decryption
 * @param encoded - encoded contents of the backup file
 * @returns Promise<SealxSession> - The decrypted session object
 */
export const decodeSession = async (pin: string, encoded: string) => {
    let encodedStr: string;
    try {
        encodedStr = hexToStr(encoded);
    } catch {
        throw new DataCorruptedError('Backup is not valid hex');
    }
    let parsed: { salt?: string; iv?: string; encrypted?: string };
    try {
        parsed = JSON.parse(encodedStr);
    } catch {
        try {
            parsed = JSON.parse(encoded); // older files were a bare base64 JSON object
        } catch {
            throw new DataCorruptedError('Backup is not a SealX bundle');
        }
    }
    const { salt, iv, encrypted } = parsed;
    if (!salt || !iv || !encrypted) {
        throw new DataCorruptedError('Backup is missing its envelope fields');
    }
    const decrypted = await decryptPrivateKey(pin, encrypted, iv, salt);
    return JSON.parse(decrypted) as SealxSession;
};

// Re-exported so a caller reading a v1 bundle and a caller writing its replacement agree on the
// prefix without importing the format module directly.
export { BACKUP_INNER_V1_PREFIX };
