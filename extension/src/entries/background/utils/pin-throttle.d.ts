export declare const MAX_PIN_ATTEMPTS: number;
export declare const PIN_WINDOW_MS: number;
export declare const PIN_BASE_LOCK_MINUTES: number;

export interface PinThrottleState {
    /** timestamps of failures in the current window */
    failures: number[];
    /** epoch ms until which PINs are locked (0 = not locked) */
    lockExpire: number;
    /** number of times locked, for exponential backoff */
    lockCount: number;
}

export declare const EMPTY_THROTTLE: PinThrottleState;
/** Reads raw storage, so the input is untyped on purpose. */
export declare function normalizeThrottle(v: unknown): PinThrottleState;
export declare function remainingLockMinutes(s: PinThrottleState, now: number): number;
export declare function applyLockCheck(
    s: PinThrottleState,
    now: number,
): { state: PinThrottleState; locked: boolean; remaining: number };
export declare function onPinSuccess(): PinThrottleState;
export declare function onPinFailure(s: PinThrottleState, now: number): PinThrottleState;
