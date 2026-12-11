// Permanent interpretation of released version-1 envelopes.
export const aesGcmSuite = Object.freeze({
    id: "A256GCM",
    version: 1,
    nonceBytes: 12,
    tagBytes: 16,

    matches(key) {
        return key instanceof CryptoKey && key.type === "secret" &&
            key.algorithm.name === "AES-GCM" && key.algorithm.length === 256 &&
            key.usages.includes("encrypt") && key.usages.includes("decrypt");
    },

    importRaw(bytes) {
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
            throw new TypeError("Magic encryption requires exactly 32 key bytes.");
        }
        return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    },

    encrypt(key, nonce, additionalData, plaintext) {
        return crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData, tagLength: 128 }, key, plaintext);
    },

    decrypt(key, nonce, additionalData, ciphertext) {
        return crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData, tagLength: 128 }, key, ciphertext);
    }
});
