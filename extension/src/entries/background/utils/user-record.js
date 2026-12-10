// Pure merge for the user table record. Extracted from addUser so the upsert
// semantics (a bind must UPDATE pk on an existing record, not silently no-op)
// are unit-testable without the sealx-core DB wrapper.
import CryptoJS from 'crypto-js';

/**
 * @param {any} existing existing SealxAccount record or null
 * @param {{userId?: string, host?: string, pk?: string, email?: string, userName?: string}} input
 * @returns {any} the merged record (mutates `existing` when provided, matching DB upsert semantics)
 */
export const mergeUserRecord = (existing, input = {}) => {
    // nosemgrep: sealx.crypto.weak-hash-md5-sha1 -- MD5 here is a deterministic DB index key (host:userId), not a security primitive
    const userId = input.userId ?? existing?.userId ?? '';
    const host = input.host ?? existing?.host ?? '';
    const id = existing?.id ?? CryptoJS.MD5(`${host}:${userId}`).toString();
    const record = existing ?? { id, host, userId, email: '', userName: '', pk: '' };
    if (input.pk) record.pk = input.pk;
    if (input.email !== undefined) record.email = input.email;
    if (input.userName !== undefined) record.userName = input.userName;
    return record;
};
