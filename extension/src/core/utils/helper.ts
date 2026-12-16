import {
    decodeEncryptedPrivateKey,
    hexToStr,
    strToHex,
} from '@src/entries/background/utils/crypto';
import {
    decryptPrivateKey,
    encryptPrivateKey,
    slatGenerator,
    type SealxSession,
} from 'sealx-core';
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

/**
 * Decodes the encrypted private key from a SealxSession
 * @param session - The session containing the encrypted private key
 * @returns Promise<any> - The decoded private key object or null if no key exists
 */
export const decodeSessionPrivateKey = async (session: SealxSession) => {
    if (!session.pk) return null;
    const pkStr = hexToStr(session.pk);
    const pkRecord = JSON.parse(pkStr);
    const sha256Key = CryptoJS.SHA256(
        `sealx-export-v1:${session.sessionId}:${session.host ?? ''}:${session.userId ?? ''}:${session.expire}`
    ).toString(CryptoJS.enc.Hex);
    try {
        return await decodeEncryptedPrivateKey(pkRecord, sha256Key, session.address);
    } catch (error) {
        if (session.pkKdf === 'sha256-v1') throw error;
        const legacyKey = CryptoJS.MD5(
            session.sessionId + session.host + session.userId + session.expire
        ).toString();
        return await decodeEncryptedPrivateKey(pkRecord, legacyKey, session.address);
    }
};

/**
 * Encrypts and encodes a SealxSession using the user's PIN
 * @param pin - The user's PIN used for encryption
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
 * @param pin - The user's PIN used for decryption
 * @param encoded - Hex encoded string containing encrypted session data
 * @returns Promise<SealxSession> - The decrypted session object
 */
export const decodeSession = async (pin: string, encoded: string) => {
    const encodedStr = hexToStr(encoded);
    const { salt, iv, encrypted } = JSON.parse(encodedStr);
    const decrypted = await decryptPrivateKey(pin, encrypted, iv, salt);
    return JSON.parse(decrypted) as SealxSession;
};

