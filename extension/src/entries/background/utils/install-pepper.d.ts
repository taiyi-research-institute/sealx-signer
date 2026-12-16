export declare const PEPPER_STORAGE_KEY: string;
export declare const PEPPER_BYTES: number;
export declare const PEPPER_HEX_LENGTH: number;
export declare const LEGACY_PEPPER: string;
export declare const PEPPER_KIND_CURRENT: 'install';
export declare const PEPPER_KIND_LEGACY: 'public-legacy';

export interface PepperStorage {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
}

export declare function normalizePepper(v: unknown): string;
export declare function bytesToHex(bytes: Uint8Array): string;
export declare function createPepper(randomBytes?: (n: number) => Uint8Array): string;
export declare function readInstallPepper(storage?: PepperStorage): Promise<string>;
export declare function ensureInstallPepper(opts?: {
    storage?: PepperStorage;
    randomBytes?: (n: number) => Uint8Array;
}): Promise<string>;
export declare function __resetForTests(): void;
