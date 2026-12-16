/** Stable reason codes emitted by `evaluateRecoveryPassword` (copy lives in RECOVERY_REASON_COPY). */
export type RecoveryReason =
    | 'empty'
    | 'too-short'
    | 'not-mixed'
    | 'common'
    | 'repeated'
    | 'sequence'
    | 'keyboard-row'
    | 'predictable'
    | 'leading-space'
    | 'trailing-space';

export interface RecoveryPasswordEvaluation {
    /** True when the value may be used as a hand-written recovery password. */
    ok: boolean;
    length: number;
    /** How many of lower / UPPER / digit / symbol are present (floor is 3). */
    classes: number;
    /** Shape-only entropy estimate for the strength meter. */
    bits: number;
    /** 0–4 meter value; 4 ≈ a generated password. */
    score: number;
    reasons: RecoveryReason[];
}

/** Default length of a generated password (20 chars ≈ 116 bits over the unambiguous alphabet). */
export declare const GENERATED_LENGTH: number;

/** Minimum accepted length for a hand-written recovery password. */
export declare const MIN_RECOVERY_LENGTH: number;

/** Unambiguous alphabet used for generated passwords: no I/O/l/0/1. */
export declare const GENERATED_CHARSET: string;

/** Code → human sentence. Frozen; every code `evaluateRecoveryPassword` can emit has an entry. */
export declare const RECOVERY_REASON_COPY: Readonly<Record<string, string>>;

/** length × log2(pools actually used) — meter only, not a security guarantee. */
export declare function estimateBits(value: unknown): number;

/** 0–4 from an entropy estimate. */
export declare function strengthScore(bits: number): number;

/** The floor a hand-written recovery password must clear. Never used on the generated path. */
export declare function evaluateRecoveryPassword(value: unknown): RecoveryPasswordEvaluation;

/** Sentence for a reason code; falls back to generic copy for unknown codes. */
export declare function recoveryPasswordCopy(code: string): string;

/**
 * CSPRNG password over `GENERATED_CHARSET` with rejection sampling (no modulo bias).
 * Throws when no CSPRNG is available — it never falls back to `Math.random`.
 * `random` is injectable so the policy can be unit-tested without a browser.
 */
export declare function generateRecoveryPassword(options?: {
    length?: number;
    random?: (buffer: Uint8Array) => Uint8Array;
}): string;
