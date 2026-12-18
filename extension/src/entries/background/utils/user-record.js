// Pure merge for the user table record. Extracted from addUser so the upsert
// semantics (a bind must UPDATE pk on an existing record, not silently no-op)
// are unit-testable without the sealx-core DB wrapper.
import CryptoJS from 'crypto-js';

/**
 * @param {any} existing existing SealxAccount record or null
 * @param {{userId?: string, host?: string, pk?: string, email?: string, userName?: string}} input
 * @returns {any} the merged record (a shallow copy; `existing` is never mutated)
 */
export const mergeUserRecord = (existing, input = {}) => {
    const userId = input.userId ?? existing?.userId ?? '';
    const host = input.host ?? existing?.host ?? '';
    // nosemgrep: sealx.crypto.weak-hash-md5-sha1 -- MD5 here is a deterministic DB index key (host:userId), not a security primitive
    const id = existing?.id ?? CryptoJS.MD5(`${host}:${userId}`).toString();
    const record = existing ? { ...existing } : { id, host, userId, email: '', userName: '', pk: '' };
    if (record.id == null) record.id = id; // backfill legacy/partial records that lack an id
    // pk is truthy-guarded on purpose: a no-pk update must never clear an existing
    // pk (the bind bug). email/userName use `!== undefined` so an explicit '' clears,
    // while absence preserves the stored value.
    if (input.pk) record.pk = input.pk;
    if (input.email !== undefined) record.email = input.email;
    if (input.userName !== undefined) record.userName = input.userName;
    return record;
};

/**
 * Should addUser persist the merged record? Create always persists; an existing record
 * persists only when a real field update is supplied (mirrors mergeUserRecord's mutations).
 * @param {any} existing existing record or null/undefined
 * @param {{pk?: string, email?: string, userName?: string}} [user]
 * @returns {boolean}
 */
export const shouldPersistUser = (existing, user) => {
    if (!existing) return true;
    if (!user) return false;
    return !!user.pk || user.email !== undefined || user.userName !== undefined;
};
