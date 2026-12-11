import { sameStoredValue } from "./rotationBatch.js";
import { assertEncryptionKey, importEncryptionKey } from "./encryptionEnvelope.js";
import { assertPersistedEncryptionPolicy, verifyEncryptionPolicy, encryptionMetadataKey, encryptionMetadataStore } from "./encryptionPolicy.js";
import { openRecord, sealRecord, encryptedRecordMember } from "./encryptionRecord.js";
import { EncryptionSession } from "./encryptionSession.js";
import { createProtectionPolicy } from "./protectionPolicy.js";
import { canonicalJson, metadataStore as migrationMetadataStore, MigrationError } from "../migrations/protocol.js";
import { equalEnvelope, protectedStateKey } from "../migrations/protectedMigrationAdapter.js";
import { numericMetadataStore } from "./numericStorage.js";
import { magicQueryYield } from "../magicLinqToIndexedDb.js";
import { openRotatingRecord } from "./rotationRecord.js";
import { verifyRotationJournal } from "./rotationJournal.js";
import { verifyRotationFence } from "./rotationFence.js";

export const protectedDatabasePrefix = "__magic_protected__:";
const locked = "MAGIC_ENCRYPTION_LOCKED";
const encryptionBatchSize = 32;

function validateMember(name) {
    if (typeof name !== "string" || !name || name.includes(".") ||
        [encryptedRecordMember, "__proto__", "constructor", "prototype"].includes(name)) {
        throw new Error("Invalid or reserved Magic encryption member.");
    }
}

// Native open runs schema creation only for a genuinely new database. Opening
// existing databases with Dexie declarations can repair/add indexes before a
// caller has authenticated the persisted policy.
export function ensureProtectedSchema(name, schemas) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onupgradeneeded = event => {
            if (event.oldVersion !== 0) {
                request.transaction.abort();
                return;
            }
            try {
                const db = request.result;
                db.createObjectStore(encryptionMetadataStore);
                for (const schema of schemas) {
                    const keys = schema.columnNamesInCompoundKey;
                    const keyPath = keys.length === 1 ? keys[0] : keys;
                    const store = db.createObjectStore(schema.tableName, {
                        keyPath, autoIncrement: Boolean(schema.primaryKeyAuto)
                    });
                    for (const member of new Set(schema.indexes)) {
                        if (!schema.uniqueIndexes.includes(member)) store.createIndex(member, member);
                    }
                    for (const member of new Set(schema.uniqueIndexes)) {
                        store.createIndex(member, member, { unique: true });
                    }
                    for (const parts of schema.columnNamesInCompoundIndex) {
                        const index = `[${parts.join("+")}]`;
                        if (parts.length && !store.indexNames.contains(index)) store.createIndex(index, parts);
                    }
                }
            } catch (error) {
                request.transaction.abort();
                reject(error);
            }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            request.result.close();
            resolve();
        };
    });
}

export function createProtectedStorage(db, account, schemas, numericStorage = null, options = {}) {
    const { policies, policyFingerprint } = createProtectionPolicy(schemas, numericStorage, options);
    const session = new EncryptionSession();
    let verified;
    let readiness;
    let rotation;
    let mismatch = false;
    let disposed = false;
    const assertLive = () => {
        if (disposed) throw new Error("MAGIC_ENCRYPTION_POLICY_REQUIRED: This protected connection was released.");
    };
    const assertPolicy = async (write = false, enforceAvailability = true) => {
        assertLive();
        const access = rotation;
        if (enforceAvailability && access && (access.state.mode === "exclusive" ||
            write && (access.state.mode !== "online" || access.state.phase === "verifying"))) {
            throw new Error("MAGIC_ROTATION_ACCESS_FENCED: This operation is unavailable during key rotation.");
        }
        access?.assertCurrent();
        const snapshot = access?.fence ?? verified;
        if (!snapshot) {
            throw new Error("MAGIC_ENCRYPTION_POLICY_REQUIRED: Unlock this connection to authenticate its storage policy.");
        }
        if (options.managedSchema) {
            const numeric = db.tables.find(table => table.name === numericMetadataStore);
            const journal = await db.table(migrationMetadataStore).get("state");
            const seal = await db.table(encryptionMetadataStore).get(protectedStateKey);
            if (!readiness || !access && !equalEnvelope(snapshot, readiness.policySeal) ||
                canonicalJson(journal ?? null) !== readiness.journal || !equalEnvelope(seal, readiness.seal))
                throw new MigrationError("MAGDB_PROTECTION_STATE_INVALID", "The authenticated ready state changed. Reinitialize before accessing records.");
            const numericPolicy = await numeric?.get("policy");
            if (canonicalJson(numericPolicy ?? null) !== readiness.numericPolicy)
                throw new MigrationError("MAGDB_CODEC_POLICY_MISMATCH", "The authenticated connection's numeric policy changed.");
        }
        // Admission can change only the policy. Read it after the other
        // metadata, immediately before authorizing delivery or mutation.
        await assertPersistedEncryptionPolicy(db.table(encryptionMetadataStore), snapshot);
        if (rotation !== access) throw new Error("MAGIC_ROTATION_CONCURRENT_CHANGE: Rotation access changed during the operation.");
        access?.assertCurrent();
        assertLive();
    };

    return {
        async setRotationAccess(document, fence, keys, assertCurrent, signal) {
            if (!options.managedSchema || !readiness) {
                throw new Error("MAGIC_ROTATION_AUTHORIZATION_REQUIRED: An authorized managed connection is required.");
            }
            const vault = { database: db.name, account };
            const state = await verifyRotationJournal(document, keys, vault, assertCurrent);
            if (state.policyFingerprint !== policyFingerprint || state.modelHash !== JSON.parse(readiness.journal).schemaHash) {
                throw new Error("MAGIC_ROTATION_STATE_INVALID: Rotation belongs to a different managed model.");
            }
            await verifyRotationFence(fence, state, keys.get(state.targetKeyId), vault, assertCurrent);
            await assertPersistedEncryptionPolicy(db.table(encryptionMetadataStore), fence);
            assertCurrent();
            assertLive();
            await session.ensureUnlocked(signal => {
                signal.throwIfAborted();
                assertCurrent();
                return { key: keys.get(state.sourceKeyId), keyId: state.sourceKeyId };
            });
            assertCurrent();
            rotation = { state, fence: structuredClone(fence), keys: new Map(keys), assertCurrent, signal };
        },
        assertRotationReadiness: () => assertPolicy(false, false),
        setManagedReadiness: result => {
            if (!options.managedSchema || result?.journal?.protocolVersion !== 3 || result.journal.status !== "ready" ||
                !equalEnvelope(result.journalSeal, result.journalSeal) || !equalEnvelope(result.policySeal, result.policySeal))
                throw new MigrationError("MAGDB_PROTECTION_STATE_INVALID", "An authenticated ready journal is required.");
            if (verified && !equalEnvelope(verified, result.policySeal)) {
                // A separately authenticated managed transition has replaced
                // the policy. Never reuse the previous key or snapshot.
                verified = undefined;
                session.lock();
            }
            readiness = { journal: canonicalJson(result.journal), seal: structuredClone(result.journalSeal),
                policySeal: structuredClone(result.policySeal), numericPolicy: canonicalJson(result.numericPolicy) };
        },
        forTable: name => {
            const policy = policies.get(name);
            if (!policy) throw new Error("MAGIC_ENCRYPTION_POLICY_REQUIRED: The store is outside the configured storage policy.");
            return new ProtectedTable(db, account, name, policy, session, assertPolicy, assertLive, Boolean(options.managedSchema), () => rotation);
        },
        unlock: (keyId, input, initialize) => session.ensureUnlocked(async signal => {
            await db.open();
            signal.throwIfAborted();
            let key;
            try {
                key = input instanceof Uint8Array ? await importEncryptionKey(input) : input;
                assertEncryptionKey(key);
            } catch (cause) {
                throw new Error("MAGIC_ENCRYPTION_INVALID_KEY: The provider did not supply a supported data-encryption key.", { cause });
            }
            try {
                if (verified) await assertPolicy();
                const snapshot = await verifyEncryptionPolicy(db, { account, policyFingerprint, keyId, key, initialize, allowRotated: Boolean(options.managedSchema), signal });
                signal.throwIfAborted();
                verified = snapshot;
                if (options.managedSchema) await assertPolicy();
                mismatch = false;
                return { key, keyId };
            } catch (error) {
                mismatch ||= error.message.startsWith("MAGIC_ENCRYPTION_POLICY_MISMATCH:");
                throw error;
            }
        }),
        isUnlocked: async () => {
            if (!session.isUnlocked) return false;
            await assertPolicy(false, false);
            return session.isUnlocked;
        },
        state: async () => {
            await db.open();
            if (!verified && !rotation) {
                if (mismatch || !db.tables.some(table => table.name === encryptionMetadataStore)) return "PolicyMismatch";
                return await db.table(encryptionMetadataStore).get(encryptionMetadataKey) === undefined
                    ? "Uninitialized" : "Locked";
            }
            try {
                await assertPolicy(false, false);
                return session.isUnlocked ? "Unlocked" : "Locked";
            } catch (error) {
                if (!error.message.startsWith("MAGIC_ENCRYPTION_POLICY_MISMATCH:") &&
                    !["MAGDB_PROTECTION_STATE_INVALID", "MAGDB_CODEC_POLICY_MISMATCH"].includes(error.code)) throw error;
                session.lock();
                return "PolicyMismatch";
            }
        },
        lock: () => {
            rotation = undefined;
            session.lock();
        },
        dispose: () => {
            disposed = true;
            verified = undefined;
            readiness = undefined;
            rotation = undefined;
            session.dispose();
        }
    };
}

class ProtectedTable {
    constructor(db, account, name, policy, session, assertPolicy, assertLive, managed, getRotation) {
        this.db = db;
        this.table = db.table(name);
        this.account = account;
        this.policy = policy;
        this.session = session;
        this.assertPolicy = assertPolicy;
        this.assertLive = assertLive;
        this.managed = managed;
        this.getRotation = getRotation;
    }

    context(primaryKey) {
        return { database: this.db.name, account: this.account, store: this.table.name, primaryKey };
    }

    key(record) {
        const parts = this.policy.keyPaths.map(name => record[name]);
        return parts.length === 1 ? parts[0] : parts;
    }

    isPublic(name) {
        if (typeof name !== "string" || name === encryptedRecordMember) return false;
        const root = name.split(".")[0];
        return this.policy.exposed !== null ? this.policy.exposed.has(root) : !this.policy.fields.has(root);
    }

    requirePublic(names) {
        if (names.some(name => !this.isPublic(name))) {
            throw new Error("MAGIC_ENCRYPTION_QUERY_UNSUPPORTED: The operation references a protected member.");
        }
    }

    validateQuery(node, additions) {
        if (node?.condition?.property && node.condition.property !== "__constant") {
            this.requirePublic([node.condition.property]);
        }
        for (const child of node?.children ?? []) this.validateQuery(child, []);
        this.requirePublic((additions ?? []).filter(addition => addition.property).map(addition => addition.property));
    }

    assertLease(lease) {
        try {
            lease();
        } catch {
            throw new Error(`${locked}: The protected query was locked during execution.`);
        }
    }

    async access(operation) {
        try {
            const rotation = this.getRotation();
            return await this.session.useKey((ordinary, assertSession) => {
                const assertCurrent = () => {
                    assertSession();
                    if (this.getRotation() !== rotation)
                        throw new Error("MAGIC_ROTATION_CONCURRENT_CHANGE: Rotation access changed during the operation.");
                    rotation?.assertCurrent();
                };
                const keyId = rotation?.state.writeKeyId ?? ordinary.keyId;
                return operation(rotation ? { key: rotation.keys.get(keyId), keyId, rotation } : ordinary, assertCurrent);
            });
        } catch (error) {
            if (error.message.startsWith("Magic encryption session is locked") ||
                error.message.startsWith("Magic encryption session was locked")) {
                throw new Error(`${locked}: Unlock the database before accessing a protected record.`);
            }
            throw error;
        }
    }

    async fencedWrite(operation, assertCurrent = () => {}, additionalTables = []) {
        await this.db.open();
        const stores = [this.table, this.db.table(encryptionMetadataStore), ...additionalTables];
        if (this.managed) {
            stores.push(this.db.table(migrationMetadataStore));
            const numeric = this.db.tables.find(table => table.name === numericMetadataStore);
            if (numeric) stores.push(numeric);
        }
        const rotation = this.getRotation();
        let abort;
        try {
            return await this.db.transaction("rw", stores, async () => {
                if (rotation?.signal) {
                    const transaction = this.db.constructor.currentTransaction;
                    abort = () => transaction.abort();
                    rotation.signal.addEventListener("abort", abort, { once: true });
                    rotation.signal.throwIfAborted();
                }
                await this.assertPolicy(true);
                this.assertLive();
                assertCurrent();
                const result = await operation(this.table);
                assertCurrent();
                return result;
            });
        } finally {
            if (abort) rotation.signal.removeEventListener("abort", abort);
        }
    }

    mutate(operation) {
        return this.access((_, assertCurrent) => this.fencedWrite(operation, assertCurrent));
    }

    write(records, operation) {
        return this.access(async ({ key, keyId }, assertCurrent) => {
            const sealed = [];
            for (let offset = 0; offset < records.length; offset += encryptionBatchSize) {
                assertCurrent();
                const batch = records.slice(offset, offset + encryptionBatchSize);
                sealed.push(...await Promise.all(batch.map(record =>
                    sealRecord(record, this.policy, key, keyId, this.context(this.key(record))))));
            }
            return this.fencedWrite(table => operation(table, sealed), assertCurrent);
        });
    }

    conditionalMutation(record, revision, workspace, generation, replacement) {
        if (!this.managed || !workspace.managed || workspace.db !== this.db)
            throw new Error("MAGIC_CONDITIONAL_WRITE_UNSUPPORTED: Conditions require one protected managed database.");
        const check = condition => {
            validateMember(condition.member);
            if (typeof condition.expected !== "string" && !Number.isSafeInteger(condition.expected))
                throw new Error("MAGIC_CONDITIONAL_WRITE_UNSUPPORTED: Expected tokens must be strings or safe integers.");
        };
        if (revision !== null) check(revision);
        check(generation);
        if (revision === null && replacement === null)
            throw new Error("MAGIC_CONDITIONAL_WRITE_UNSUPPORTED: Insert requires a record.");

        return this.access(async (keys, assertCurrent) => {
            await this.assertPolicy(true);
            const primaryKey = this.key(record);
            const generationKey = workspace.key(generation.record);
            if (replacement !== null && indexedDB.cmp(primaryKey, this.key(replacement)) !== 0)
                throw new Error("MAGIC_CONDITIONAL_WRITE_UNSUPPORTED: A replacement must retain the primary key.");

            const sameRow = workspace.table.name === this.table.name && indexedDB.cmp(primaryKey, generationKey) === 0;
            const current = await this.table.get(primaryKey);
            const workspaceRecord = sameRow ? current : await workspace.table.get(generationKey);
            const matches = (row, condition) => row && Object.hasOwn(row, condition.member) &&
                row[condition.member] === condition.expected;
            if (!workspaceRecord || (revision === null ? current !== undefined : current === undefined)) return false;
            const opened = current === undefined ? undefined : await this.openStoredRecord(current, primaryKey, keys);
            const fence = sameRow ? opened : await workspace.openStoredRecord(workspaceRecord, generationKey, keys);
            if (!matches(fence, generation) || (revision !== null && !matches(opened, revision))) return false;
            assertCurrent();
            const sealed = replacement === null ? null : await sealRecord(replacement, this.policy, keys.key, keys.keyId,
                this.context(primaryKey));

            return this.fencedWrite(async table => {
                if (!sameStoredValue(current, await table.get(primaryKey)) ||
                    (!sameRow && !sameStoredValue(workspaceRecord, await workspace.table.get(generationKey)))) return false;
                if (sealed === null) await table.delete(primaryKey);
                else if (revision === null) await table.add(sealed);
                else await table.put(sealed);
                return true;
            }, assertCurrent, workspace.table.name === this.table.name ? [] : [workspace.table]);
        });
    }

    conditionalBatch(entries) {
        const unsupported = message => new Error(`MAGIC_CONDITIONAL_WRITE_UNSUPPORTED: ${message}`);
        const rows = [];
        const tables = new Map();
        for (const { table, key, member, expected, operation, replacement } of entries) {
            if (!table.managed || table.db !== this.db ||
                (table.policy.exposed === null && table.policy.fields.size === 0))
                throw unsupported("Conditions require one protected managed database.");
            if (member !== null) {
                validateMember(member);
                if (table.isPublic(member))
                    throw unsupported("Batch tokens must be encrypted persisted members.");
                if (typeof expected !== "string" && !Number.isSafeInteger(expected))
                    throw unsupported("Expected tokens must be strings or safe integers.");
            }
            if (!((operation === "check" && replacement === null) ||
                (operation === "insert" && member === null && replacement !== null) ||
                (operation === "replace" && member !== null && replacement !== null) ||
                (operation === "delete" && member !== null && replacement === null)))
                throw unsupported("The mutation requires a matching target guard.");
            const primaryKey = table.key(key);
            indexedDB.cmp(primaryKey, primaryKey);
            if (rows.some(row => row.table.table.name === table.table.name &&
                indexedDB.cmp(row.primaryKey, primaryKey) === 0))
                throw unsupported("Represent each store and primary key once.");
            if (replacement !== null && indexedDB.cmp(primaryKey, table.key(replacement)) !== 0)
                throw unsupported("A replacement must retain the primary key.");
            rows.push({ table, primaryKey, member, expected, operation, replacement });
            if (table.table.name !== this.table.name) tables.set(table.table.name, table.table);
        }
        if (!rows.some(row => row.operation !== "check"))
            throw unsupported("A batch requires a mutation.");

        return this.access(async (keys, assertCurrent) => {
            await this.assertPolicy(true);
            for (const row of rows) {
                assertCurrent();
                row.snapshot = await row.table.table.get(row.primaryKey);
                if (row.member === null) {
                    if (row.snapshot !== undefined) return false;
                } else {
                    if (row.snapshot === undefined) return false;
                    const opened = await row.table.openStoredRecord(row.snapshot, row.primaryKey, keys);
                    if (!Object.hasOwn(opened, row.member) || opened[row.member] !== row.expected) return false;
                }
                if (row.replacement !== null) {
                    row.sealed = await sealRecord(row.replacement, row.table.policy, keys.key, keys.keyId,
                        row.table.context(row.primaryKey));
                }
            }
            assertCurrent();
            return this.fencedWrite(async () => {
                for (const row of rows) {
                    if (!sameStoredValue(row.snapshot, await row.table.table.get(row.primaryKey))) return false;
                }
                assertCurrent();
                for (const row of rows) {
                    if (row.operation === "insert") await row.table.table.add(row.sealed);
                    else if (row.operation === "replace") await row.table.table.put(row.sealed);
                    else if (row.operation === "delete") await row.table.table.delete(row.primaryKey);
                }
                return true;
            }, assertCurrent, [...tables.values()]);
        });
    }

    async patch(primaryKey, changes) {
        const names = Object.keys(changes);
        for (const name of names) validateMember(name);
        this.requirePublic(names);
        if (names.some(name => this.policy.keyPaths.includes(name))) {
            throw new Error("A Magic public patch cannot change the primary key.");
        }
        const update = table => table.update(primaryKey, changes);
        return this.managed ? this.mutate(update) : this.fencedWrite(update);
    }

    async openStoredRecord(row, primaryKey, { key, keyId, rotation }) {
        const context = this.context(primaryKey);
        return rotation ? (await openRotatingRecord(row, this.policy, rotation.keys, context)).record
            : openRecord(row, this.policy, key, keyId, context);
    }

    async *query(predicate, additions, forceCursor, projection = null) {
        if (projection !== null) this.requirePublic(projection);
        const rotation = this.getRotation();
        // Even an empty full query requires an unlocked session.
        const lease = projection === null ? await this.access((_, assertCurrent) => assertCurrent) : null;
        this.validateQuery(predicate, additions);
        await this.db.open();
        await this.assertPolicy();
        for await (const row of magicQueryYield(this.db, this.table, predicate, additions, forceCursor)) {
            if (projection !== null && this.managed) await this.assertPolicy();
            if (this.getRotation() !== rotation)
                throw new Error("MAGIC_ROTATION_CONCURRENT_CHANGE: Restart the stream after the rotation access change.");
            if (projection !== null) {
                this.assertLive();
                yield Object.fromEntries(projection.filter(name => Object.hasOwn(row, name)).map(name => [name, row[name]]));
                continue;
            }
            this.assertLease(lease);
            const opened = await this.access(keys => this.openStoredRecord(row, this.key(row), keys));
            if (this.managed) await this.assertPolicy();
            this.assertLease(lease);
            yield opened;
        }
        if (lease) this.assertLease(lease);
        else await this.assertPolicy();
    }

    async count() {
        await this.db.open();
        await this.assertPolicy();
        return this.table.count();
    }

    read(primaryKey) {
        return this.access(async (keys, assertCurrent) => {
            await this.assertPolicy();
            const row = await this.table.get(primaryKey);
            const opened = row === undefined ? undefined : await this.openStoredRecord(row, primaryKey, keys);
            if (this.managed) await this.assertPolicy();
            assertCurrent();
            return opened;
        });
    }
}
