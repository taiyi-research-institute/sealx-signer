// Record identity for stored private keys.
//
// A record's primary key is SHA256(pinMaterial), where pinMaterial is what the panel sends:
// `hashPin(userPin) = SHA256(userPin + SEALX_KEY)`. The pepper is therefore baked into the id —
// which is why rotating it requires the version-gated legacy lookup in state/index.ts, and why
// the legacy id CANNOT be recomputed from the current material (one-way hash).
import CryptoJS from 'crypto-js';

/**
 * @param {string} material already-derived pin material (never the raw user PIN)
 * @returns {string} hex record id, or '' for unusable input (callers must treat '' as "not found")
 */
export const recordIdFromMaterial = (material) => {
    if (typeof material !== 'string' || material === '') return '';
    return CryptoJS.SHA256(material).toString(CryptoJS.enc.Hex);
};
