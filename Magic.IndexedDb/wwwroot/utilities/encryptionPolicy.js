import { decryptValue, encryptValue, encryptionSuiteOf } from "./encryptionEnvelope.js";
import { activePolicySuite, parsePolicyDocument, serializePolicyDocument } from "./encryptionPolicyDocument.js";

export const encryptionMetadataStore = "__magic_encryption";
export const encryptionMetadataKey = "policy";

function checkContext(db, account) {
    return {
        database: db.name,
        account,
        store: encryptionMetadataStore,
        primaryKey: encryptionMetadataKey,
        member: null
    };
}

// Creating the sentinel is an explicit operation for empty databases. Ordinary
// unlock never reinitializes missing metadata, even when all stores are empty.
export async function verifyEncryptionPolicy(db, {
    account, policyFingerprint, keyId, key, initialize = false, allowRotated = false, signal
}) {
    if (typeof policyFingerprint !== "string" || !policyFingerprint) {
        throw new TypeError("Magic encryption requires a storage policy fingerprint.");
    }

    if (!db.tables.some(table => table.name === encryptionMetadataStore)) {
        throw new Error("MAGIC_ENCRYPTION_POLICY_MISMATCH: The protected metadata store is missing.");
    }
    const metadata = db.table(encryptionMetadataStore);
    const context = checkContext(db, account);
    const expected = serializePolicyDocument(policyFingerprint);
    signal?.throwIfAborted();
    let saved = await metadata.get(encryptionMetadataKey);

    if (saved === undefined && initialize) {
        if (encryptionSuiteOf(key) !== activePolicySuite(null)) {
            throw new Error("MAGIC_ENCRYPTION_SUITE_UNSUPPORTED: Initial protection requires the released AES-256-GCM suite.");
        }
        const proposed = await encryptValue(expected, key, keyId, context);
        const stores = db.tables.filter(table => table.name !== encryptionMetadataStore);

        saved = await db.transaction("rw", [metadata, ...stores], async () => {
            signal?.throwIfAborted();
            // Read again inside the transaction. Another tab may have won.
            const current = await metadata.get(encryptionMetadataKey);
            if (current !== undefined) {
                return current;
            }

            for (const table of stores) {
                if (await table.count() !== 0) {
                    throw new Error("Magic encryption initialization requires an empty database.");
                }
            }

            signal?.throwIfAborted();
            await metadata.add(proposed, encryptionMetadataKey);
            return proposed;
        });
    }

    if (saved === undefined) {
        throw new Error("MAGIC_ENCRYPTION_UNINITIALIZED: Magic encryption policy metadata is missing.");
    }

    let actual;
    try {
        actual = await decryptValue(saved, key, keyId, context);
    } catch (cause) {
        throw new Error("MAGIC_ENCRYPTION_INVALID_KEY: The key or stored policy envelope could not be authenticated.", { cause });
    }
    signal?.throwIfAborted();
    const policy = parsePolicyDocument(actual, keyId);
    if (!policy || policy.fingerprint !== policyFingerprint || policy.lineage !== null && !allowRotated ||
        activePolicySuite(policy.lineage) !== encryptionSuiteOf(key)) {
        throw new Error("MAGIC_ENCRYPTION_POLICY_MISMATCH: Magic encryption storage policy does not match the persisted policy.");
    }
    return saved;
}

function equalBytes(left, right) {
    return left.byteLength === right.byteLength && left.every((value, index) => value === right[index]);
}

// A native state comparison runs inside the transaction after authentication.
export function equalEnvelope(left, right) {
    if (!left || !right || left.version !== right.version || left.keyId !== right.keyId ||
        !(left.nonce instanceof Uint8Array) || !(right.nonce instanceof Uint8Array) ||
        !(left.ciphertext instanceof ArrayBuffer) || !(right.ciphertext instanceof ArrayBuffer)) return false;
    const fields = left.version === 1 ? ["version", "keyId", "nonce", "ciphertext"] :
        left.version === 2 && typeof left.suite === "string" && left.suite === right.suite
            ? ["version", "suite", "keyId", "nonce", "ciphertext"] : [];
    if (!fields.length || Object.keys(left).length !== fields.length || Object.keys(right).length !== fields.length ||
        !fields.every(field => Object.hasOwn(left, field) && Object.hasOwn(right, field))) return false;
    return equalBytes(left.nonce, right.nonce) &&
        equalBytes(new Uint8Array(left.ciphertext), new Uint8Array(right.ciphertext));
}

export async function assertPersistedEncryptionPolicy(table, verified) {
    if (!equalEnvelope(await table.get(encryptionMetadataKey), verified)) {
        throw new Error("MAGIC_ENCRYPTION_POLICY_MISMATCH: The authenticated storage policy changed or is missing.");
    }
}
