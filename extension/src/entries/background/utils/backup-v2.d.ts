/** First bytes of every v2 file; see the module header for the full format. */
export declare const BACKUP_MAGIC: 'SEALX-EXP';
export declare const BACKUP_FORMAT_VERSION: 2;
export declare const BACKUP_KDF_MODE: 'pbkdf2-sha256';
export declare const BACKUP_ITERATIONS: number;
export declare const BACKUP_PLAINTEXT: 'wallet-json';
export declare const MIN_BACKUP_ITERATIONS: number;
export declare const MAX_BACKUP_ITERATIONS: number;

/** The v1 inner-layer key prefix; readers AND v2 re-exporters must agree on it. */
export declare const BACKUP_INNER_V1_PREFIX: 'sealx-export-v1';
/** The exact string v1 hashed for its inner-layer key (SHA256 of this, hex). */
export declare function v1InnerKeyMaterial(session: {
    sessionId?: string; host?: string; userId?: string; expire?: number;
}): string;

/** Stable cross-bridge error codes. */
export type BackupErrorCode =
    | 'unsupported-format'
    | 'corrupted'
    | 'wrong-password'
    | 'address-mismatch';

export declare const BACKUP_ERROR_CODES: readonly BackupErrorCode[];

export declare class BackupError extends Error {
    readonly code: BackupErrorCode;
    constructor(code: BackupErrorCode, message: string);
}

/** Which generation a file is. Purely structural: never decrypts, never throws. */
export declare function classifyBackup(serialized: unknown): 'v2' | 'v1' | 'unsupported' | 'unknown';

export interface BackupV2Payload {
    privateKey: string;
    address: string;
}

export interface EncodeBackupV2Options {
    privateKey: string;
    address: string;
    /** Install-independent recovery-password material (never the raw password). */
    passwordMaterial: string;
    /** Epoch ms, informational only — NOT part of the authenticated header. */
    createdAt?: number | null;
    /** Injectable CSPRNG (tests); defaults to `crypto.getRandomValues`. */
    random?: (length: number) => Uint8Array;
    /** Overrides BACKUP_ITERATIONS; must stay within the sanity bounds. */
    iterations?: number;
}

/** Encrypt `{ privateKey, address }` into a v2 file. */
export declare function encodeBackupV2(options: EncodeBackupV2Options): Promise<string>;

/** Decrypt and verify a v2 file; resolves only when the payload address matches the header. */
export declare function decodeBackupV2(serialized: string, passwordMaterial: string): Promise<BackupV2Payload>;

/** True when an error came from this module's decoders (a type predicate, so callers can read `.code`). */
export declare function isBackupError(err: unknown): err is BackupError;

/** Stable code for anything that came out of decoding (defaults to 'corrupted'). */
export declare function backupErrorCode(err: unknown): BackupErrorCode;

/** The exact bytes the header is authenticated with. Exported so a test can prove a swapped
 *  payload is rejected (and so any future reader agrees on the AAD layout). */
export declare function buildHeaderAad(envelope: Record<string, unknown>): string;
