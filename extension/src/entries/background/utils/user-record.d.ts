import type { SealxAccount } from 'sealx-core';

/**
 * The fields `mergeUserRecord` reads from an incoming update. Deliberately NOT `SealxAccount`:
 * the persisted record carries `host` (this helper's own index field), which is not part of the
 * published account shape the SDK exposes.
 */
export interface UserRecordInput {
    userId?: string | number;
    host?: string;
    pk?: string;
    email?: string;
    userName?: string;
}

export declare const mergeUserRecord: (existing: SealxAccount | null | undefined, input?: UserRecordInput) => SealxAccount;
/** Whether addUser should persist: create always persists; update only on a real field change. */
export declare const shouldPersistUser: (existing: SealxAccount | null | undefined, user?: UserRecordInput) => boolean;
