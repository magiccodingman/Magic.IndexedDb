import { canonicalJson } from "../migrations/protocol.js";
import { encryptValue, decryptValue, encryptionSuiteOf, aes256GcmSuite } from "./encryptionEnvelope.js";
import { encryptionMetadataStore } from "./encryptionPolicy.js";

import { validSuiteId } from "./encryptionPolicyDocument.js";

export const rotationJournalKey = "key-rotation";
const stateFields = new Set([
    "version", "rotationId", "sourceKeyId", "targetKeyId", "mode", "modelHash", "policyFingerprint",
    "writeKeyId", "priorKeyIds", "sequence", "phase", "storeIndex", "afterKey", "converted", "verified", "paused"
]);
const suiteStateFields = new Set([...stateFields, "sourceSuite", "targetSuite", "priorSuites"]);
const modes = new Set(["exclusive", "read-only", "online"]);
const phases = new Set(["converting", "verifying"]);
const nonempty = value => typeof value === "string" && value.length > 0;
const natural = value => Number.isSafeInteger(value) && value >= 0;
const keyPart = value => typeof value === "string" || Number.isFinite(value);
const checkpoint = value => value === null || keyPart(value) ||
    Array.isArray(value) && value.length > 0 && value.every(keyPart);

function invalidJournal() {
    return new Error("MAGIC_ROTATION_STATE_INVALID: The rotation journal could not be authenticated.");
}

function validateState(state) {
    const fields = state?.version === 2 ? suiteStateFields : stateFields;
    if (!state || Object.getPrototypeOf(state) !== Object.prototype ||
        Object.keys(state).length !== fields.size || Object.keys(state).some(name => !fields.has(name)) ||
        ![1, 2].includes(state.version) || !nonempty(state.rotationId) || !nonempty(state.sourceKeyId) ||
        !nonempty(state.targetKeyId) || state.sourceKeyId === state.targetKeyId ||
        !modes.has(state.mode) || !phases.has(state.phase) || state.writeKeyId !== state.targetKeyId ||
        !Array.isArray(state.priorKeyIds) || !state.priorKeyIds.every(nonempty) ||
        new Set(state.priorKeyIds).size !== state.priorKeyIds.length ||
        state.priorKeyIds.at(-1) !== state.sourceKeyId || state.priorKeyIds.includes(state.targetKeyId) ||
        !nonempty(state.modelHash) || !nonempty(state.policyFingerprint) ||
        ![state.sequence, state.storeIndex, state.converted, state.verified].every(natural) ||
        !checkpoint(state.afterKey) || typeof state.paused !== "boolean" ||
        state.phase === "converting" && state.verified !== 0) throw invalidJournal();
    if (state.version === 2 && (!validSuiteId(state.sourceSuite) || !validSuiteId(state.targetSuite) ||
        state.sourceSuite !== state.targetSuite && state.mode !== "exclusive" ||
        !Array.isArray(state.priorSuites) || state.priorSuites.length !== state.priorKeyIds.length ||
        state.priorSuites[0] !== aes256GcmSuite || !state.priorSuites.every(validSuiteId) || state.priorSuites.at(-1) !== state.sourceSuite)) throw invalidJournal();
}

function context(vault, member) {
    return { ...vault, store: encryptionMetadataStore, primaryKey: rotationJournalKey, member };
}

function canonicalState(state) {
    validateState(state);
    return canonicalJson(["Magic.IndexedDb/key-rotation", state]);
}

function requiredKeys(state, keys) {
    const source = keys.get(state.sourceKeyId);
    const target = keys.get(state.targetKeyId);
    if (!source || !target) throw new Error("MAGIC_ROTATION_KEY_UNAVAILABLE: Both authorized keys are required.");
    if (encryptionSuiteOf(source) !== (state.sourceSuite ?? aes256GcmSuite) ||
        encryptionSuiteOf(target) !== (state.targetSuite ?? aes256GcmSuite)) throw invalidJournal();
    return { source, target };
}

export async function sealRotationJournal(state, keys, vault, assertCurrent) {
    const value = canonicalState(state);
    const { source, target } = requiredKeys(state, keys);
    assertCurrent();
    const [sourceSeal, targetSeal] = await Promise.all([
        encryptValue(value, source, state.sourceKeyId, context(vault, "source")),
        encryptValue(value, target, state.targetKeyId, context(vault, "target"))
    ]);
    assertCurrent();
    return { state: structuredClone(state), sourceSeal, targetSeal };
}

export async function verifyRotationJournal(document, keys, vault, assertCurrent) {
    if (!document || Object.getPrototypeOf(document) !== Object.prototype || Object.keys(document).length !== 3 ||
        !["state", "sourceSeal", "targetSeal"].every(name => Object.hasOwn(document, name))) throw invalidJournal();
    const state = structuredClone(document.state);
    const value = canonicalState(state);
    const { source, target } = requiredKeys(state, keys);
    assertCurrent();
    let authenticated;
    try {
        authenticated = await Promise.all([
            decryptValue(document.sourceSeal, source, state.sourceKeyId, context(vault, "source")),
            decryptValue(document.targetSeal, target, state.targetKeyId, context(vault, "target"))
        ]);
    } catch {
        assertCurrent();
        throw invalidJournal();
    }
    assertCurrent();
    if (authenticated.some(item => item !== value)) throw invalidJournal();
    return state;
}
