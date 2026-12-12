// This adapter and its pinned dependency exist only in the qualification
// deployment. Opaque handles stay within their originating JS realm.
import { xchacha20poly1305 } from "./node_modules/@noble/ciphers/chacha.js";

const material = new WeakMap();

export function importQualificationKey(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
        throw new TypeError("The qualification suite requires exactly 32 key bytes.");
    }
    const handle = Object.freeze(Object.create(null));
    material.set(handle, new Uint8Array(bytes));
    return handle;
}

export const qualificationSuite = Object.freeze({
    id: "XChaCha20-Poly1305",
    version: 2,
    nonceBytes: 24,
    tagBytes: 16,

    matches(key) {
        return material.has(key);
    },

    encrypt(key, nonce, additionalData, plaintext) {
        return xchacha20poly1305(material.get(key), nonce, additionalData).encrypt(plaintext).buffer;
    },

    decrypt(key, nonce, additionalData, ciphertext) {
        try {
            return xchacha20poly1305(material.get(key), nonce, additionalData).decrypt(new Uint8Array(ciphertext)).buffer;
        } catch {
            // Uphold the same authentication-failure contract as Web Crypto.
            throw new DOMException("Ciphertext authentication failed.", "OperationError");
        }
    }
});
