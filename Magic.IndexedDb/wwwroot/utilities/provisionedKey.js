// An application adapter authenticates the delivery (or its protected offline
// receipt) before returning these fields. A self-declared profile in a message
// or an HTTP header is never evidence of the negotiated protocol.
const bindingFields = ['origin', 'databaseName', 'accountScope', 'keyId', 'recipientId', 'issuerId', 'profile'];

function fail(code) {
    throw Object.assign(new Error(code), { code });
}

/** Resolve one non-extractable AES data key through one explicitly selected
 * authenticated adapter. This helper does no network I/O or protocol discovery. */
export async function acquireProvisionedKey(request, policy, acquireVerified) {
    const expected = Object.freeze({
        origin: globalThis.location?.origin,
        databaseName: request?.databaseName,
        accountScope: request?.accountScope,
        keyId: request?.keyId,
        recipientId: policy?.recipientId,
        issuerId: policy?.issuerId,
        profile: policy?.profile
    });
    if (globalThis.isSecureContext !== true || !globalThis.crypto?.subtle ||
        !globalThis.CryptoKey || typeof acquireVerified !== 'function') {
        fail('MAGDB_PROVISIONING_UNAVAILABLE');
    }
    if (expected.origin === 'null' ||
        bindingFields.some(field => typeof expected[field] !== 'string' || !expected[field].trim())) {
        fail('MAGDB_PROVISIONING_INVALID_CONTEXT');
    }

    let result;
    try {
        result = await acquireVerified(expected);
    } catch {
        fail('MAGDB_PROVISIONING_FAILED');
    }
    if (!result) fail('MAGDB_PROVISIONING_UNAVAILABLE');
    if (bindingFields.some(field => result.binding?.[field] !== expected[field])) {
        fail('MAGDB_PROVISIONING_BINDING_MISMATCH');
    }
    const key = result.key;
    if (!(key instanceof CryptoKey) || key.type !== 'secret' || key.extractable ||
        key.algorithm.name !== 'AES-GCM' || key.algorithm.length !== 256 ||
        !key.usages.includes('encrypt') || !key.usages.includes('decrypt')) {
        fail('MAGDB_PROVISIONING_INVALID_KEY');
    }
    return key;
}
