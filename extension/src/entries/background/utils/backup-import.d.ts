export type ImportErrorCode = 'unsupported-format' | 'corrupted' | 'wrong-password';

export declare const IMPORT_ERROR_CODES: readonly ImportErrorCode[];

export interface DecodedBackup {
    privateKey: string;
    address?: string;
    format: 'v2' | 'v1';
}

export type ImportResult =
    | ({ ok: true } & DecodedBackup)
    | { ok: false; code: ImportErrorCode };

export interface BackupImportDeps {
    decodeV2: (text: string, material: string) => Promise<{ privateKey: string; address?: string }>;
    decodeV1: (text: string, material: string) => Promise<{ privateKey: string; address?: string }>;
    classify: (text: unknown) => 'v2' | 'v1' | 'unsupported' | 'unknown';
    /** Classify a decoder error: 'unsupported-format' is final, 'corrupted' is remembered, null is a miss. */
    classifyError?: (err: unknown) => 'unsupported-format' | 'corrupted' | null;
}

/**
 * Import any supported backup generation, trying each recovery-password material in order.
 * Never throws for a bad file: the result carries a code the UI can explain.
 */
export declare function decodeAnyBackup(
    text: unknown,
    materials: ReadonlyArray<string | undefined>,
    deps: BackupImportDeps,
): Promise<ImportResult>;
