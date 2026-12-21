import { decryptPrivateKey, encryptPrivateKey, slatGenerator, PinError, DataCorruptedError, type Eip712Struct } from "sealx-core";
import type { PrivateKey, PrivateKeyStoreRecord, PepperKind } from "../models";
import CryptoJS from "crypto-js";
import { createWallet } from "./wallet";
import { PEPPER_KIND_CURRENT } from "./install-pepper";
import { recordIdFromMaterial } from "./record-identity";

// ---------------------------------------------------------------------------
// KDF versioning / hardening (see decode/encode below).
//
// The password fed to PBKDF2 is the *pin material* passed in (popup sends
// `hashPin(pin) = SHA256(pin + pepper)`, where pepper is the PER-INSTALL random
// pepper from install-pepper.js — the old build-time `SEALX_KEY` no longer exists).
// Changing KDF strength does NOT change that material, so the storage key
// `id = SHA256(material)` and every decryption input stay identical across versions
// — only the PBKDF2 work factor changes.
//
//   v1: PBKDF2-SHA256 @ 100k  (sealx-core deriveKeyFromPin) — legacy, always decodable
//   v2: PBKDF2-SHA256 @ 600k  (this file) — current default; 6x harder to brute-force
//
// Records without `kdfVersion` are v1. On successful unlock they are transparently
// re-encrypted to the current version (migration lives in state/index.ts).
// ---------------------------------------------------------------------------
export const KDF_VERSION_LEGACY = 1;
export const KDF_VERSION_CURRENT = 2;
export const KDF_V2_ITERATIONS = 600_000;

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => new Uint8Array(atob(s).split("").map((c) => c.charCodeAt(0)));

async function deriveAesKey(secret: string, salt: string, iterations: number): Promise<CryptoKey> {
    const enc = new TextEncoder();
    const material = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "PBKDF2" }, false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        { name: "PBKDF2", salt: enc.encode(salt), iterations, hash: "SHA-256" },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

// Same wire format as sealx-core's encryptPrivateKey ({ iv, encrypted } base64),
// but with a configurable PBKDF2 iteration count.
async function encryptAtKdf(plaintext: string, secret: string, salt: string, iterations: number) {
    const key = await deriveAesKey(secret, salt, iterations);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext));
    return { iv: toB64(iv), encrypted: toB64(new Uint8Array(ct)) };
}

async function decryptAtKdf(secret: string, ciphertext: string, iv: string, salt: string, iterations: number) {
    let ct: Uint8Array;
    let ivBytes: Uint8Array;
    try { ct = fromB64(ciphertext); } catch { throw new DataCorruptedError("Invalid base64 encoding in encrypted data"); }
    try { ivBytes = fromB64(iv); } catch { throw new DataCorruptedError("Invalid base64 encoding in IV"); }
    if (ivBytes.length !== 12) throw new DataCorruptedError(`Invalid IV length: expected 12 bytes, got ${ivBytes.length}`);
    try {
        const key = await deriveAesKey(secret, salt, iterations);
        const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: ivBytes as BufferSource }, key, ct as BufferSource);
        return new TextDecoder().decode(pt);
    } catch (e) {
        throw new PinError(e as string);
    }
}

// `null` => legacy sealx-core cipher (v1, 100k). A number => local cipher at that
// iteration count (v2). Selecting per-record keeps v1 readable forever.
const iterationsFor = (kdfVersion?: number): number | null =>
    ((kdfVersion ?? KDF_VERSION_LEGACY) >= KDF_VERSION_CURRENT ? KDF_V2_ITERATIONS : null);

const encryptWith = (iterations: number | null) => (plaintext: string, secret: string, salt: string) =>
    iterations === null
        ? encryptPrivateKey(plaintext, secret, salt)
        : encryptAtKdf(plaintext, secret, salt, iterations);

const decryptWith = (iterations: number | null) => (secret: string, ciphertext: string, iv: string, salt: string) =>
    iterations === null
        ? decryptPrivateKey(secret, ciphertext, iv, salt)
        : decryptAtKdf(secret, ciphertext, iv, salt, iterations);


/**
 * Encodes and encrypts a private key using a two-layer encryption scheme for secure storage.
 *
 * Layer 1: Encrypts the private key with keys derived from PIN + salt + nonce
 * Layer 2: Encrypts the entire record with PIN + address-specific salt
 *
 * @param address - The wallet address associated with this private key
 * @param privateKey - The raw private key to encrypt
 * @param pin - PIN *material* used for encryption (hashPin / hashPinLegacy output, never a raw PIN).
 *   It also determines the storage id, because `id = SHA256(pin)`.
 * @param pepperKind - Which pepper derived `pin`. MUST be the pepper that actually produced it:
 *   this stamp is the only thing that tells an upgrade-detector whether the row still sits under the
 *   historical public pepper. A KDF-only re-encryption of a legacy row keeps the legacy material, so
 *   stamping the default 'install' there would hide the wallet from the protection-upgrade prompt
 *   forever (and imply an id that the current pepper cannot reproduce).
 * @returns Encrypted storage record containing:
 *   - Double-encrypted private key
 *   - Initialization vectors
 *   - Salts for key derivation
 */
export const encodePrivateKey = async (
    address: string,
    privateKey: string,
    pin: string,
    pepperKind: PepperKind = PEPPER_KIND_CURRENT,
) => {
    // First layer encryption - uses time-based nonce and random salt
    const nonce = Date.now().toString(); // Time-based nonce for uniqueness
    const salt = slatGenerator(); // Random salt for key derivation
    // Derive two encryption keys from PIN+salt+nonce combinations
    const s1 = CryptoJS.SHA256(`${pin},${salt},${nonce}`).toString(CryptoJS.enc.Hex);
    const s2 = CryptoJS.SHA256(`${pin},${nonce},${salt}`).toString(CryptoJS.enc.Hex);

    // Encrypt private key with derived keys (current KDF version)
    const encrypted = await encryptWith(KDF_V2_ITERATIONS)(privateKey, s1, s2);

    // Create intermediate record containing first layer encrypted data
    const record: PrivateKey = {
        privateKey: encrypted.encrypted, // First layer encrypted private key
        iv: encrypted.iv,               // Initialization vector for first layer
        nonce,                          // Time-based nonce
        salt                          // Random salt used in key derivation
    };

    // Second layer encryption - encrypts the entire record (current KDF version)
    const salt1 = slatGenerator(); // New salt for second layer
    // Encrypt record with PIN and address-specific derived key
    const encryptedRecord = await encryptWith(KDF_V2_ITERATIONS)(
        JSON.stringify(record),
        pin, // Main encryption key
        CryptoJS.SHA256(pin + salt1 + address).toString(CryptoJS.enc.Hex) // Additional key
    );

    // Create final storage record with double-encrypted data
    const storeRecord: PrivateKeyStoreRecord = {
        id: recordIdFromMaterial(pin),  // SHA256(pin material) — see utils/record-identity.js
        address: address,                    // Wallet address as record ID
        encrypted: encryptedRecord.encrypted, // Double-encrypted private key
        iv: encryptedRecord.iv,         // IV for second layer encryption
        slat: salt1,                    // Salt for second layer key derivation
        kdfVersion: KDF_VERSION_CURRENT, // Decryption reads this to pick the right KDF
        // Marks the inner key as the sha256 variant so readers skip the legacy MD5 attempt entirely
        // (that retry costs a full extra inner-layer PBKDF2 per wrong key otherwise).
        pkKdf: 'sha256-v1',
        pepperKind, // caller-declared: which pepper derived `pin`, and therefore this record's id
    };
    return storeRecord
}

/**
 * Decrypts a double-encrypted private key from storage.
 * 
 * Performs two decryption steps:
 * 1. Decrypts the outer layer using PIN + address-specific salt
 * 2. Decrypts the inner private key using PIN + original salts/nonce
 * 
 * @param record - The encrypted storage record
 * @param pin - User's PIN used for decryption
 * @param address - Wallet address for key derivation
 * @returns Decrypted private key
 * @throws Error if decryption or validation fails at any step
 */
export const decodeEncryptedPrivateKey = async (record: PrivateKeyStoreRecord, pin: string, address: string) => {
    // Pick the KDF that matches how this record was written (v1 legacy or v2).
    const iterations = iterationsFor(record.kdfVersion);
    const decrypt = decryptWith(iterations);

    // First decryption layer - decrypt the outer encrypted record
    const decryptionKey = CryptoJS.SHA256(pin + record.slat + address).toString(CryptoJS.enc.Hex);
    const decrypted = await decrypt(
        pin,                    // Primary decryption key
        record.encrypted,       // Double-encrypted data
        record.iv,              // IV for second layer
        decryptionKey           // Address-specific derived key
    );

    // Parse the intermediate record from JSON
    let keyData: PrivateKey;
    try {
        keyData = JSON.parse(decrypted);
    } catch (parseError) {
        throw new Error(`Failed to parse decrypted data: ${parseError instanceof Error ? parseError.message : 'Unknown error'}`, { cause: parseError });
    }

    // Validate the intermediate record structure
    if (!keyData?.privateKey || !keyData.iv || !keyData.salt || !keyData.nonce) {
        throw new Error('Invalid key data structure - missing required fields');
    }

    // Second decryption layer - decrypt the actual private key
    // Recreate the original derived keys using stored salt/nonce
    const s1 = CryptoJS.SHA256(`${pin},${keyData.salt},${keyData.nonce}`).toString(CryptoJS.enc.Hex);
    const s2 = CryptoJS.SHA256(`${pin},${keyData.nonce},${keyData.salt}`).toString(CryptoJS.enc.Hex);

    // Decrypt the private key using original encryption parameters
    const decryptedPrivateKey = await decrypt(
        s1,                 // First derived key
        keyData.privateKey, // First layer encrypted private key
        keyData.iv,          // IV from first layer encryption
        s2                 // Second derived key
    );

    return decryptedPrivateKey;
}

/**
 * Signs EIP-712 typed data using the provided private key.
 * 
 * Processes the domain and message fields, removes EIP712Domain from types,
 * and generates a signature using the wallet's signTypedData method.
 * 
 * @param signContent - The EIP-712 structured data to sign, containing:
 *   - domain: The domain separator fields (name, version, chainId, etc.)
 *   - types: Type definitions for the message
 *   - message: The actual message content to sign
 * @param privateKey - The private key used for signing
 * @returns An object containing:
 *   - signature: The generated ECDSA signature
 *   - address: The address derived from the private key
 * @throws Does not throw but logs errors to console
 */
export const signTypeContent = async (signContent: Eip712Struct, privateKey: string) => {
    const wallet = createWallet(privateKey)

    const address = wallet.address
    const types = signContent.types
    delete types['EIP712Domain']
    try {
        const domain: Record<string, unknown> = {}
        const keys = Object.keys(signContent.domain) as Array<keyof typeof signContent.domain>
        const message: Record<string, unknown> = signContent.message
        keys.forEach((k) => {
            const value = signContent.domain[k]
            if (value !== null && value !== '') {
                domain[k] = value
            }
        })
        const signature = await wallet.signTypedData(domain, types, message)
        return {
            signature,
            address
        }
    } catch (e) {
        console.error(e)
    }
}

export const strToHex = (str: string) => {
    return str ? CryptoJS.enc.Hex.stringify(CryptoJS.enc.Utf8.parse(str)) : ''
}

/**
 * Converts a hex string back to its original UTF-8 string representation
 * @param hex - The hex string to convert
 * @returns The original UTF-8 string or empty string if input is falsy
 */
export const hexToStr = (hex: string) => {
    return hex ? CryptoJS.enc.Utf8.stringify(CryptoJS.enc.Hex.parse(hex)) : ''
}
