export declare const MAX_PROMPTS: number;
export declare const TOMBSTONE_TTL_MS: number;
export declare const UPGRADE_STATUS_PENDING: 'pending';
export declare const UPGRADE_STATUS_DONE: 'done';

export interface UpgradeInput {
    walletExists: boolean;
    onLegacyPepper: boolean;
    prompts?: number;
}
export interface ReexportInput {
    upgradedSinceLastBackup: boolean;
    prompts?: number;
}
export interface PinAdviceInput {
    level?: 'weak' | 'fair' | 'strong';
    reportedAt?: number;
    prompts?: number;
    now?: number;
    freshnessMs?: number;
}
export interface SecurityState {
    walletExists: boolean;
    onLegacyPepper: boolean;
    upgradePrompts?: number;
    reexportPrompts?: number;
    upgradedSinceLastBackup: boolean;
    level?: 'weak' | 'fair' | 'strong';
    reportedAt?: number;
    pinPrompts?: number;
    now?: number;
    freshnessMs?: number;
}
export interface SeedInput {
    reason?: string;
    hasPriorInfo: boolean;
    priorVersion?: string;
    currentVersion?: string;
    existingStatus?: string;
    walletExists: boolean;
    onLegacyPepper: boolean;
}

export declare function decideUpgrade(s: UpgradeInput): { action: 'none' | 'prompt' | 'badge' };
export declare function decideReexport(s: ReexportInput): { action: 'none' | 'prompt' | 'badge' };
export declare function decidePinAdvisory(s: PinAdviceInput): { action: 'none' | 'prompt' | 'badge' };
export declare function securityStatus(state: SecurityState): {
    needsUpgrade: boolean;
    upgradeBadge: boolean;
    needsReexport: boolean;
    reexportBadge: boolean;
    needsPinChange: boolean;
    pinBadge: boolean;
};
export declare function decideUpgradeSeed(s: SeedInput): { seed: boolean; status?: string };
