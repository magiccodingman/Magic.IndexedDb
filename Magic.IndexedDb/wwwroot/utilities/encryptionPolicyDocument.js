import { aes256GcmSuite } from "./encryptionEnvelope.js";

// The legacy format remains stable. Managed vaults only use version 2 after
// rotation has authenticated the first complete generation history.
const label = "Magic.IndexedDb/policy";

// Retain identifiers without resolving historical suites. Opening a retired
// generation must never require its implementation or provider.
export function validSuiteId(value) {
    return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
}

export function activePolicySuite(lineage) {
    return lineage?.suites?.at(-1) ?? aes256GcmSuite;
}

export function validLineage(value, keyId) {
    return value && Object.getPrototypeOf(value) === Object.prototype &&
        Object.keys(value).length === (Object.hasOwn(value, "suites") ? 3 : 2) &&
        Array.isArray(value.generations) && value.generations.length >= 2 &&
        value.generations.every(id => typeof id === "string" && id.length > 0) &&
        new Set(value.generations).size === value.generations.length &&
        value.generations.at(-1) === keyId &&
        (!Object.hasOwn(value, "suites") || Array.isArray(value.suites) &&
            value.suites.length === value.generations.length && value.suites[0] === aes256GcmSuite && value.suites.every(validSuiteId)) &&
        value.completed && Object.getPrototypeOf(value.completed) === Object.prototype &&
        Object.keys(value.completed).length === 3 &&
        typeof value.completed.rotationId === "string" && value.completed.rotationId.length > 0 &&
        [value.completed.converted, value.completed.verified].every(count => Number.isSafeInteger(count) && count >= 0);
}

export function serializePolicyDocument(fingerprint, lineage = null) {
    return JSON.stringify(lineage === null ? [label, 1, fingerprint] : [label, lineage.suites ? 3 : 2, fingerprint, lineage]);
}

export function parsePolicyDocument(value, keyId) {
    let parsed;
    try { parsed = JSON.parse(value); } catch { return null; }
    if (!Array.isArray(parsed) || parsed[0] !== label || typeof parsed[2] !== "string") return null;
    if (parsed[1] === 1 && parsed.length === 3) return { fingerprint: parsed[2], lineage: null };
    if (parsed.length === 4 && validLineage(parsed[3], keyId) &&
        parsed[1] === (parsed[3].suites ? 3 : 2)) {
        return { fingerprint: parsed[2], lineage: parsed[3] };
    }
    return null;
}
