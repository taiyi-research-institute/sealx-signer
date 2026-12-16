/**
 * Represents an encrypted private key with its encryption parameters.
 * Used as an intermediate structure in the two-layer encryption process.
 * 
 * @property privateKey - The encrypted private key (hex string)
 * @property iv - Initialization vector used for AES encryption (hex string)
 * @property salt - Random salt used in key derivation (hex string)
 * @property nonce - Time-based unique value used in key derivation
 */
export interface PrivateKey {
    privateKey: string;
    iv: string;
    salt: string;
    nonce: string;
}

/**
 * Represents the final stored record of an encrypted private key.
 * Contains the double-encrypted data and all required decryption parameters.
 * 
 * @property id - Record key: SHA256(pin material), where material = hashPin(userPin). It is NOT
 *   the wallet address (see `address`), and it changes when the pepper rotates — which is why
 *   migration addresses records by material-derived id, not by address.
 * @property encrypted - Double-encrypted private key data (hex string)
 * @property iv - Initialization vector for outer encryption layer (hex string)
 * @property slat - Salt used in address-specific key derivation (hex string)
 * @property address - The wallet address (plaintext; used as an input to the outer key derivation)
 * 
 * @note The 'slat' property name is intentionally spelled this way for backward compatibility
 */
export interface PrivateKeyStoreRecord {
    id: string;
    encrypted: string;
    iv: string;
    slat: string
    address: string
    /**
     * Key-derivation version for `encrypted`.
     *  - 1 (or undefined): legacy PBKDF2-SHA256 @ 100k (sealx-core).
     *  - 2: PBKDF2-SHA256 @ {@link KDF_V2_ITERATIONS}, same wire format.
     * Missing on records created before the versioning upgrade (= v1). Records are
     * transparently re-encrypted to the current version on the next successful
     * unlock (see `getPrivateKey`/`migratePrivateKeyRecord`).
     */
    kdfVersion?: number
    /**
     * Pepper generation used when this record was written.
     *  - undefined or 1: legacy pepper (`LEGACY_SEALX_KEY`).
     *  - 2+: the rotated pepper (`VITE_SEALX_KEY`, SEALX_KEY_VERSION).
     * Drives migration of the storage id (which depends on the hashed pin material).
     */
    pepperVersion?: number
}


/**
 * Basic information about the SealX extension installation.
 * Used for tracking and version management.
 * 
 * @property version - Current extension version (semver string)
 * @property address - Default wallet address associated with this installation
 * @property installedTime - Unix timestamp of when extension was first installed
 */
export type SealxBaseInfo = {
    version: string;
    address: string;
    pks?: Record<string, string>
    updateTime: number
    installedTime: number;
    sessionTimeout?: number
    /** Pepper generation under which the stored private-key record(s) were written. */
    pepperVersion?: number
};
