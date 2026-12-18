export declare const MAX_BUNDLE_ATTEMPTS: number;
export declare const BUNDLE_WINDOW_MS: number;
export declare const BUNDLE_BASE_LOCK_MINUTES: number;
export declare const MAX_TRACKED_BUNDLES: number;

export interface BundleThrottleState {
    failures: number[];
    lockExpire: number;
    lockCount: number;
}

export declare const EMPTY_BUNDLE_THROTTLE: BundleThrottleState;
export declare function normalizeBundleThrottle(v: unknown): BundleThrottleState;
export declare function remainingBundleLockMinutes(s: BundleThrottleState, now: number): number;
export declare function applyBundleLockCheck(
    s: BundleThrottleState,
    now: number,
): { state: BundleThrottleState; locked: boolean; remaining: number };
export declare function onBundleSuccess(): BundleThrottleState;
export declare function onBundleFailure(s: BundleThrottleState, now: number): BundleThrottleState;
export declare function pruneBucketMap(
    map: Record<string, { at?: number }>,
    max?: number,
): Record<string, { at?: number }>;
