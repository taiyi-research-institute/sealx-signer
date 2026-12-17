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
 * Which pepper derived a record's pin material (and therefore its storage id).
 *  - 'install': per-install random pepper (current).
 *  - 'public-legacy': the historical, publicly-known build constant.
 */
export type PepperKind = 'public-legacy' | 'install'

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
     * Tombstone markers set when a record is superseded by the pepper protection upgrade. A retired
     * row is NEVER used to unlock/sign (the resolver skips it) but is retained so an older build
     * can still roll back to it, and for audit. `retiredAt` enables a future expiry.
     */
    retired?: boolean
    retiredAt?: number
    /**
     * Marks which inner-layer KDF this record's `encrypted` payload uses. Written as 'sha256-v1' on
     * every record we create, so a reader can skip the legacy MD5 attempt instead of paying for it on
     * a wrong key. Absent on rows written before the marker existed (= the legacy variant).
     */
    pkKdf?: 'sha256-v1' | 'md5-legacy'
    /**
     * Which pepper derived this record's id/material:
     *  - 'install': per-install random pepper (current, default for new records).
     *  - 'public-legacy' (or undefined on pre-existing rows): the historical public pepper.
     * The storage id depends on the hashed pin material, so this drives migration/dual lookup.
     */
    pepperKind?: PepperKind
    /** @deprecated numeric generation, superseded by pepperKind. Kept for reading old rows. */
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
    /** Pepper kind under which the stored private-key record(s) were written. */
    pepperKind?: PepperKind
    /**
     * Protection-upgrade / re-export prompt bookkeeping. `status` is 'pending' while the live
     * record is still on the public-legacy pepper; 'done' once the user has run the upgrade.
     * `upgradePrompts`/`reexportPrompts` cap the number of times the panel nags (soft, badge after).
     * `lastBackupAt` lets us know whether a re-export is owed after an upgrade.
     * `detectedAt`/`fromVersion` record WHEN an existing install was first seen to predate the
     * per-install pepper (written once, on `onInstalled{reason:'update'}`, before base-info's
     * `version` is overwritten) — the audit anchor for the rollout and for tombstone expiry.
     */
    pepperUpgrade?: {
        status: 'pending' | 'done'
        upgradePrompts: number
        reexportPrompts: number
        at?: number
        lastBackupAt?: number
        detectedAt?: number
        fromVersion?: string
    }
    /** @deprecated numeric generation, superseded by pepperKind. Kept for reading old rows. */
    pepperVersion?: number
    /**
     * What the PANEL most recently thought of the login PIN, reported during a successful unlock
     * (the SW never sees a raw PIN, so it cannot rate one itself). Drives the post-login advisory
     * for a PIN the user chose BEFORE this build existed; `pinPrompts` is the soft nag cap.
     * A PIN is only rated when the panel HAS it: a successful login (and, incidentally, a PIN reset,
     * which lands on Home right after). Wallet creation is not — the base-info row does not exist
     * yet at that point — so a freshly created weak PIN is first rated at its first unlock, and the
     * dialog's "Use it anyway" parks `pinPrompts` at the cap so it is not re-nagged.
     */
    pinPolicy?: {
        level: 'weak' | 'fair' | 'strong'
        reasons: string[]
        reportedAt: number
        pinPrompts: number
    }
};
