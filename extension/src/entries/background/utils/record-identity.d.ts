/**
 * Record id for a stored private key: SHA256(pinMaterial).
 * Returns '' for unusable input — callers must treat '' as "not found", never as a key.
 * @param material already-derived pin material (hashPin / hashPinLegacy output), not a raw PIN
 */
export declare const recordIdFromMaterial: (material: unknown) => string;
