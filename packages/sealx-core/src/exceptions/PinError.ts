/**
 * Raised when a PIN does not resolve to a stored key record (wrong PIN), or the
 * matched record fails to decrypt. Always carries a non-empty message: an empty
 * error message is indistinguishable from "no error" on the wire, which let a
 * wrong PIN read as a successful login.
 */
export default class PinError extends Error {
    constructor(message: string = 'Incorrect PIN') {
        // Coerce empty/blank to the default: an empty error message is indistinguishable
        // from "no error" on the wire (see packages/sealx-message replyError).
        super(message || 'Incorrect PIN');
        this.name = 'PinError';
    }
}
