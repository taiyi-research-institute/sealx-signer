/** Exactly this many characters; the panel auto-submits at this length. */
export declare const PIN_LENGTH: 6;

/** Wordlist values (matched case-insensitively and by their first six characters). */
export declare const COMMON_WORDS: readonly string[];

/** Stable reason codes emitted by `evaluatePin` (copy lives in PIN_REASON_COPY). */
export type PinReason =
    | 'empty'
    | 'short'
    | 'same-char'
    | 'sequence'
    | 'keyboard-row'
    | 'repeated'
    | 'short-run'
    | 'common'
    | 'single-class';

/**
 * `weak`   — require an explicit "use it anyway" confirmation (never blocks)
 * `fair`   — show advice, no confirmation
 * `strong` — say nothing
 */
export type PinLevel = 'weak' | 'fair' | 'strong';

export interface PinEvaluation {
    level: PinLevel;
    reasons: PinReason[];
    /** How many of lower / UPPER / digit are present (3 is the best possible for a 6-char PIN). */
    classes: number;
    /** True when the value is exactly PIN_LENGTH characters long. */
    complete: boolean;
}

/** Code → human sentence. Frozen; every code `evaluatePin` can emit has an entry. */
export declare const PIN_REASON_COPY: Readonly<Record<string, string>>;

/** The single source of the 6-character / alphanumeric-only rule; reports whether anything was dropped. */
export declare function sanitizePin(raw: unknown): { value: string; dropped: boolean };

/** Rate a PIN. Advisory by design: nothing here blocks setting a PIN. */
export declare function evaluatePin(raw: unknown): PinEvaluation;

/** Sentence for one reason code; generic copy for unknown codes. */
export declare function pinReasonCopy(code: string): string;

/** One-line advice for the PIN screens (strongest reason only; '' when nothing to say). */
export declare function pinAdvice(evaluation: PinEvaluation | null | undefined): string;
