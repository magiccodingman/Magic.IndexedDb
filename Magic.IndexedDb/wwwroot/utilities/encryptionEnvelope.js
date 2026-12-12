import { encryptionSuites } from "./encryptionSuiteCatalog.js";

export const aes256GcmSuite = "A256GCM";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export async function importEncryptionKey(bytes) {
    // Released raw providers always supply AES-256-GCM material. Never infer a
    // different algorithm from byte length or untrusted envelope metadata.
    const suite = encryptionSuites.find(candidate => candidate.id === aes256GcmSuite);
    if (!suite) throw new Error("MAGIC_ENCRYPTION_SUITE_UNAVAILABLE: The AES-GCM provider is unavailable.");
    return suite.importRaw(bytes);
}

function suiteForKey(key) {
    for (const suite of encryptionSuites) {
        if (suite.matches(key)) return suite;
    }
    throw new TypeError("Magic encryption requires a supported encryption key usable for encryption and decryption.");
}

export function assertEncryptionKey(key) {
    suiteForKey(key);
}

export function encryptionSuiteOf(key) {
    return suiteForKey(key).id;
}

export function envelopeSuiteOf(envelope) {
    if (envelope?.version === 1 && !Object.hasOwn(envelope, "suite")) return aes256GcmSuite;
    if (envelope?.version === 2 && typeof envelope.suite === "string" &&
        Object.keys(envelope).length === 5 &&
        ["version", "suite", "keyId", "nonce", "ciphertext"].every(field => Object.hasOwn(envelope, field))) {
        return envelope.suite;
    }
    throw new TypeError("Invalid or unsupported Magic encryption envelope.");
}

function isKeyPart(value) {
    return typeof value === "string" || Number.isFinite(value);
}

function associatedData(context, keyId, suite) {
    const { database, account, store, primaryKey, member } = context;
    if (![database, account, store, keyId].every(value => typeof value === "string" && value.length > 0) ||
        (member !== null && (typeof member !== "string" || !member)) ||
        !(Array.isArray(primaryKey) ? primaryKey.length > 0 && [...primaryKey].every(isKeyPart) : isKeyPart(primaryKey))) {
        throw new TypeError("Magic encryption requires a complete storage context and a supported primary key.");
    }

    const fields = ["Magic.IndexedDb/envelope", suite.version];
    if (suite.version === 2) fields.push(suite.id);
    fields.push(globalThis.location.origin, database, account, store, primaryKey, member, keyId);
    return encoder.encode(JSON.stringify(fields));
}

export async function encryptValue(value, key, keyId, context) {
    const suite = suiteForKey(key);
    const additionalData = associatedData(context, keyId, suite);
    const json = JSON.stringify(value);
    if (json === undefined) {
        throw new TypeError("Magic encryption requires a JSON value.");
    }

    const nonce = crypto.getRandomValues(new Uint8Array(suite.nonceBytes));
    const plaintext = encoder.encode(json);
    try {
        const ciphertext = await suite.encrypt(key, nonce, additionalData, plaintext);
        if (suite.version === 1) return { version: 1, keyId, nonce, ciphertext };
        return { version: 2, suite: suite.id, keyId, nonce, ciphertext };
    } finally {
        plaintext.fill(0);
    }
}

export async function decryptValue(envelope, key, expectedKeyId, context) {
    const suite = suiteForKey(key);
    if (envelope?.version !== suite.version || envelopeSuiteOf(envelope) !== suite.id ||
        envelope.keyId !== expectedKeyId || !(envelope.nonce instanceof Uint8Array) ||
        envelope.nonce.byteLength !== suite.nonceBytes || !(envelope.ciphertext instanceof ArrayBuffer) ||
        envelope.ciphertext.byteLength < suite.tagBytes) {
        throw new TypeError("Invalid or unsupported Magic encryption envelope.");
    }

    const additionalData = associatedData(context, expectedKeyId, suite);
    let plaintext;
    try {
        plaintext = new Uint8Array(await suite.decrypt(key, envelope.nonce, additionalData, envelope.ciphertext));
    } catch (cause) {
        if (cause.name !== "OperationError") {
            throw cause;
        }
        throw new Error("Magic encryption envelope authentication failed.", { cause });
    }

    try {
        return JSON.parse(decoder.decode(plaintext));
    } finally {
        plaintext.fill(0);
    }
}
