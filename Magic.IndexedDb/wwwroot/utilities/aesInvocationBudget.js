// An application may split its global per-key GCM allowance between devices.
// This ledger spends ONE such grant across all cooperating writers on this
// origin. It never stores a data key. A missing allocation fails closed.
const ledgerName = "__magic_gcm_invocations_v1__";
const storeName = "grants";
const maximum = 2 ** 32;
const reservations = new WeakMap();

function checkId(id) {
    if (typeof id !== "string" || !id.length || id.length > 256)
        throw new TypeError("An opaque key allocation identifier is required.");
}

function checkCount(count) {
    if (!Number.isSafeInteger(count) || count < 1 || count > maximum)
        throw new RangeError("Invalid AES-GCM invocation allowance.");
}

async function transact(id, action) {
    const database = await new Promise((resolve, reject) => {
        const open = indexedDB.open(ledgerName, 1);
        open.onupgradeneeded = () => open.result.createObjectStore(storeName);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    try {
        return await new Promise((resolve, reject) => {
            const tx = database.transaction(storeName, "readwrite", { durability: "strict" });
            const store = tx.objectStore(storeName);
            let result;
            let failure;
            const read = store.get(id);
            read.onsuccess = () => {
                try { result = action(store, read.result); }
                catch (error) { failure = error; tx.abort(); }
            };
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(failure ?? tx.error ?? new Error("AES-GCM allowance transaction aborted."));
        });
    } finally { database.close(); }
}

// The unreserved amount is a conservative planning figure. Live handles can
// have already paid for additional invocations; these are never credited back.
export async function getUnreservedAesInvocations(id) {
    checkId(id);
    return transact(id, (_, available) => {
        if (!Number.isSafeInteger(available) || available < 0 || available > maximum)
            throw new Error("MAGIC_GCM_GRANT_UNAVAILABLE: The AES-GCM allocation is missing or invalid.");
        return available;
    });
}

/// Call exactly once for a newly allocated generation on this device.
export async function initializeAesInvocationGrant(id, allowance) {
    checkId(id);
    checkCount(allowance);
    await transact(id, (store, current) => {
        if (current !== undefined) throw new Error("MAGIC_GCM_GRANT_EXISTS: The allocation already exists.");
        store.add(allowance, id);
    });
}

/// Returns a browser-local opaque provider handle. Every encryption spends an
/// invocation, including unsuccessful writes. Losing a handle burns unused
/// reservations. Decryption needs no allocation and works after exhaustion.
export function bindAesInvocationGrant(key, id, reservationSize = 256) {
    checkId(id);
    checkCount(reservationSize);
    if (!(key instanceof CryptoKey) || key.extractable || key.type !== "secret" ||
        key.algorithm.name !== "AES-GCM" || key.algorithm.length !== 256 ||
        !key.usages.includes("encrypt") || !key.usages.includes("decrypt"))
        throw new TypeError("An opaque, non-exportable AES-256-GCM key is required.");
    const handle = Object.freeze({});
    reservations.set(handle, { key, id, reservationSize, remaining: 0, pending: null });
    return handle;
}

export function isBudgetedAesKey(handle) {
    return reservations.has(handle);
}

export async function encryptWithGrant(handle, algorithm, plaintext) {
    const grant = reservations.get(handle);
    while (!grant.remaining) {
        grant.pending ??= transact(grant.id, (store, available) => {
            if (!Number.isSafeInteger(available) || available < 1 || available > maximum)
                throw new Error("MAGIC_GCM_GRANT_UNAVAILABLE: The AES-GCM allocation is missing, invalid or exhausted.");
            const allocated = Math.min(available, grant.reservationSize);
            store.put(available - allocated, grant.id);
            return allocated;
        }).then(count => { grant.remaining = count; }).finally(() => { grant.pending = null; });
        await grant.pending;
    }
    grant.remaining--;
    return crypto.subtle.encrypt(algorithm, grant.key, plaintext);
}

export function decryptWithGrant(handle, algorithm, ciphertext) {
    return crypto.subtle.decrypt(algorithm, reservations.get(handle).key, ciphertext);
}
