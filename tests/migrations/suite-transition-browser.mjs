import assert from 'node:assert/strict';

const aes = 'A256GCM';
const alternate = 'XChaCha20-Poly1305';

// The qualification catalog contains both implementations. After retirement we
// load a separate module graph whose catalog contains *only* the target suite.
async function attach(page, { route, config, id }) {
    await page.evaluate(async ({ route, config, id }) => {
        globalThis.api = await import(route + '/magicDB.js');
        globalThis.keyFor = async id => {
            if (id === 'alternate') {
                const { importQualificationKey } = await import('/qualification/qualification-cipher.mjs');
                return importQualificationKey(new Uint8Array(32).fill(94));
            }
            return new Uint8Array(32).fill(id === 'test-key' ? 73 : 82);
        };
        await api.createDb(config);
        if (id) {
            await api.unlockProtectedDatabase(config.name, id, await keyFor(id));
            await api.ensureProtectedMigration(config.name);
        }
    }, { route, config, id });
}

// The ordinary harness imports the default engine on page load. For the
// retirement proof start with a blank JS realm and make the retired
// implementation physically unavailable to all imports.
async function restrictedPage(context, url, forbiddenModule) {
    const page = await context.newPage();
    const attempted = [];
    await page.route(forbiddenModule, route => {
        attempted.push(route.request().url());
        return route.abort();
    });
    await page.goto(url);
    await page.evaluate(() => {
        window.request = input => new Promise((resolve, reject) => {
            input.onsuccess = () => resolve(input.result);
            input.onerror = () => reject(input.error);
        });
        window.openRaw = name => request(indexedDB.open(name));
        window.readRows = async name => {
            const db = await openRaw(name);
            try { return await request(db.transaction('clients').objectStore('clients').getAll()); }
            finally { db.close(); }
        };
    });
    return { page, attempted };
}

function snapshot(page, evidenceKey) {
    return page.evaluate(async evidenceKey => {
        const db = await openRaw('test');
        try {
            const get = (store, key) => request(db.transaction(store).objectStore(store).get(key));
            const values = await Promise.all([
                get('__magic_encryption', 'policy'), get('__magic_encryption', 'migration-state'),
                get('__magic_migrations__', evidenceKey), get('__magic_encryption', 'key-rotation')
            ]);
            const fields = (await readRows('test')).map(row => row.__magic_record ?? row.name);
            const summary = e => [e.version, e.suite ?? 'A256GCM', e.keyId, Array.from(new Uint8Array(e.ciphertext))];
            return { seals: values.slice(0, 3).map(summary), progress: values[3]?.state,
                records: fields.map(summary) };
        } finally { db.close(); }
    }, evidenceKey);
}

export function registerSuiteTransitionTests({ test, model, seed, rows, planFor, recoveryPackage, run, loadPage, assets, appendRevision, jsonAsset }) {
    test('pre-suite policies require AES for fresh creation, enrollment and authenticated history', async ({ page }) => {
        const schema = model({ encryptedFields: ['name'] });
        const result = await page.evaluate(async schema => {
            const base = '/agility/engine';
            const api = await import(base + '/magicDB.js');
            const engine = await import(base + '/migrations/migrationEngine.js');
            const { createProtectedMigrationAdapter } = await import(base + '/migrations/protectedMigrationAdapter.js');
            const { encryptValue } = await import(base + '/utilities/encryptionEnvelope.js');
            const { serializePolicyDocument } = await import(base + '/utilities/encryptionPolicyDocument.js');
            const { portableProtectionPolicy } = await import(base + '/utilities/protectionPolicy.js');
            const { canonicalJson } = await import(base + '/migrations/protocol.js');
            const { importQualificationKey } = await import('/qualification/qualification-cipher.mjs');
            const alternate = importQualificationKey(new Uint8Array(32).fill(61));
            const account = 'scope', keyId = 'generation';
            const protection = name => createProtectedMigrationAdapter({ name, account, keyId, key: alternate });
            const rejection = async action => {
                try { await action(); } catch (error) { return error.code ?? error.message.split(':')[0]; }
                throw new Error('The operation unexpectedly accepted the alternate key.');
            };

            const fresh = 'fresh-policy';
            const adapter = await protection(fresh);
            const freshCode = await rejection(() => engine.ensureDatabase({ name: fresh, schema, protection: adapter, initialize: true }));
            const freshSnapshot = await engine.inspectDatabase(fresh);

            const enrolled = 'plain-enrollment';
            const plain = structuredClone(schema);
            delete plain.stores[0].encryptedFields;
            plain.requiredCapabilities = [];
            await engine.ensureDatabase({ name: enrolled, schema: plain });
            await writeRows(enrolled, [{ id: 1, name: 'retained' }]);
            const before = await engine.inspectDatabase(enrolled);
            const enrollAdapter = await protection(enrolled);
            const enrollCode = await rejection(() => engine.ensureDatabase({ name: enrolled, schema: plain,
                protection: enrollAdapter, initialize: true }));
            const after = await engine.inspectDatabase(enrolled);
            const retained = await readRows(enrolled);

            const legacy = '__magic_protected__:legacy-suite-policy';
            await api.createDb({ name: legacy, encryption: { account }, storeSchemas: [{ tableName: 'clients',
                columnNamesInCompoundKey: ['id'], primaryKeyAuto: false, indexes: [], uniqueIndexes: [], columnNamesInCompoundIndex: [],
                encryptedFields: ['name'] }] });
            const legacyCode = await rejection(() => api.unlockProtectedDatabase(legacy, keyId, alternate, true));
            const db = await openRaw(legacy);
            const entries = await request(db.transaction('__magic_encryption').objectStore('__magic_encryption').count());
            db.close();
            api.releaseProtectedDatabase(legacy);

            // These syntactically valid policies are genuinely authenticated
            // with the alternate key. Their plaintext versions imply AES.
            const binding = { migrationId: 'next', revision: 1 };
            const history = { generations: ['older', keyId], completed: { rotationId: 'attempt', verified: 0, converted: 0 } };
            const location = { database: fresh, account, store: '__magic_encryption', primaryKey: 'policy', member: null };
            const profile = portableProtectionPolicy(schema).policyFingerprint;
            const policyCodes = [], fenceCodes = [];
            for (const old of [null, history]) {
                const policy = await encryptValue(serializePolicyDocument(profile, old), alternate, keyId, location);
                policyCodes.push(await rejection(() => adapter.verifyPolicy(policy, schema)));
                const value = old ? ['Magic.IndexedDb/migration-fence', 2, binding, old] : ['Magic.IndexedDb/migration-fence', 1, binding];
                const seal = await encryptValue(canonicalJson(value), alternate, keyId, location);
                fenceCodes.push(await rejection(() => adapter.authenticateFence(seal, binding)));
            }
            return { freshCode, freshSnapshot, enrollCode, before, after, retained, legacyCode, entries, policyCodes, fenceCodes };
        }, schema);
        const mismatch = 'MAGDB_PROTECTION_POLICY_MISMATCH';
        assert.equal(result.freshCode, mismatch);
        assert.equal(result.freshSnapshot, null);
        assert.equal(result.enrollCode, mismatch);
        assert.deepEqual(result.after, result.before);
        assert.deepEqual(result.retained, [{ id: 1, name: 'retained' }]);
        assert.equal(result.legacyCode, 'MAGIC_ENCRYPTION_SUITE_UNSUPPORTED');
        assert.equal(result.entries, 0);
        assert.deepEqual(result.policyCodes, [mismatch, mismatch]);
        assert.deepEqual(result.fenceCodes, [mismatch, mismatch]);
    });

    for (const layout of ['fields', 'record']) {
        test(`authenticated ${layout} suite transition resumes, retires and explicitly reverses after recovery`, async ({ page, context }) => {
            const policy = layout === 'fields' ? { encryptedFields: ['name'] } : { exposedFields: ['id'] };
            const schema = model(policy);
            const expected = rows.map(row => ({ ...row, value: 10, repairs: 1 }));
            await seed(page, schema, rows.map(row => ({ ...row, value: 1 })));
            const plan = planFor(schema, schema, [{ op: 'transform', store: 'clients' }], { module: `
                export function transform(row) {
                    if (row.id === 2) throw new Error('Fixture interruption');
                    return { ...row, value: 11 };
                }` });
            const recovery = recoveryPackage(plan);
            assert.equal((await run(page, plan)).error?.code, 'MAGDB_HOOK_FAILED');
            const options = { name: 'test', schema, manifestUrl: plan.url, batchSize: 1, recovery };
            const repaired = await page.evaluate(options => tryEnsure({ ...options, protection: protectionAdapter }, true), options);
            assert.equal(repaired.value?.outcome, 'recovered', JSON.stringify(repaired));
            const evidenceKey = 'recovery:' + recovery.id;
            const config = { name: '__magic_protected__:suite-transition', migrationSchema: schema, migrationManifestUrl: plan.url,
                encryption: { physicalName: 'test', account: 'protected-test', explicitPhysicalBinding: true },
                storeSchemas: [{ tableName: 'clients', columnNamesInCompoundKey: ['id'], primaryKeyAuto: false,
                    indexes: [], uniqueIndexes: [], columnNamesInCompoundIndex: [], ...policy }] };
            await attach(page, { route: '/agility/engine', config, id: 'test-key' });
            const peer = await loadPage(context);
            await attach(peer, { route: '/engine', config, id: 'test-key' });
            const workerPath = '/suite-transition-peer.mjs';
            assets.set(workerPath, { type: 'text/javascript', body: `
                import * as api from '/engine/magicDB.js';
                self.onmessage = async ({data: { config, open }}) => {
                    try {
                        if (open) {
                            await api.createDb(config);
                            await api.unlockProtectedDatabase(config.name, 'test-key', new Uint8Array(32).fill(73));
                            await api.ensureProtectedMigration(config.name);
                        }
                        self.postMessage({ row: await api.findItem(config.name, 'clients', 1) });
                    } catch (error) { self.postMessage({ failure: error.message }); }
                };` });
            const worker = (open) => peer.evaluate(({ config, workerPath, open }) => {
                globalThis.peerWorker ??= new Worker(workerPath, { type: 'module' });
                return new Promise((resolve, reject) => {
                    peerWorker.onmessage = event => resolve(event.data);
                    peerWorker.onerror = event => reject(new Error(event.message));
                    peerWorker.postMessage({ config, open });
                });
            }, { config, workerPath, open });
            assert.deepEqual((await worker(true)).row, expected[0]);

            const forward = { targetKeyId: 'alternate', expectedSourceSuite: aes, expectedTargetSuite: alternate,
                freshTargetKey: true, mode: 'exclusive', batchSize: 1, recoverable: true };
            for (const patch of [{ expectedSourceSuite: undefined }, { expectedTargetSuite: aes }, { freshTargetKey: false }, { mode: 'online' }]) {
                const rejected = await page.evaluate(async ({ config, opts }) => {
                    try { await api.rotateManagedEncryptionKey(config.name, opts, await keyFor('alternate')); }
                    catch (e) { return e.message; }
                }, { config, opts: { ...forward, ...patch } });
                assert.match(rejected, /MAGIC_ROTATION_SUITE_(MISMATCH|UNSUPPORTED)/);
                assert.equal((await snapshot(page, evidenceKey)).progress, undefined);
            }
            const original = await snapshot(page, evidenceKey);
            await page.evaluate(async ({ config, forward }) => {
                const unsubscribe = api.subscribeKeyRotationEvents(event => {
                    if (event.phase === 'converting' && event.converted === 1)
                        api.cancelManagedEncryptionKeyRotation(config.name);
                });
                try { await api.rotateManagedEncryptionKey(config.name, forward, await keyFor('alternate')); }
                catch (e) { if (e.name !== 'AbortError') throw e; }
                finally { unsubscribe(); }
            }, { config, forward });
            const checkpoint = await snapshot(page, evidenceKey);
            assert.equal(checkpoint.progress.version, 2);
            assert.equal(checkpoint.progress.sourceSuite, aes);
            assert.equal(checkpoint.progress.targetSuite, alternate);
            assert.equal(checkpoint.progress.converted, 1);
            assert.equal(checkpoint.records[0][1], alternate);
            assert.deepEqual(checkpoint.records.slice(1), original.records.slice(1));
            const peerFailure = await peer.evaluate(async config => {
                try { await api.addItem({ dbName: config.name, storeName: 'clients', record: { id: 99, name: 'late' } }); }
                catch (error) { return error.message; }
            }, config);
            assert.match(peerFailure, /MAGIC_ENCRYPTION_POLICY_MISMATCH|MAGDB_PROTECTION_STATE_INVALID/);
            assert.match((await worker(false)).failure, /MAGIC_ENCRYPTION_POLICY_MISMATCH|MAGDB_PROTECTION_STATE_INVALID/);
            await peer.close();
            await page.close();

            const resumed = await loadPage(context);
            await attach(resumed, { route: '/agility/engine', config });
            await resumed.evaluate(async config => {
                await api.authorizeManagedKeyRotation(config.name, 'test-key', await keyFor('test-key'), 'alternate', await keyFor('alternate'));
                const unsub = api.subscribeKeyRotationEvents(event => {
                    if (event.phase === 'verifying' && event.verified === 1) api.cancelManagedEncryptionKeyRotation(config.name);
                });
                try { await api.resumeManagedEncryptionKeyRotation(config.name, { batchSize: 1 }); }
                catch (error) { if (error.name !== 'AbortError') throw error; }
                finally { unsub(); }
            }, config);
            const verifying = await snapshot(resumed, evidenceKey);
            assert.equal(verifying.progress.verified, 1);
            assert.equal(verifying.progress.phase, 'verifying');
            assert.deepEqual(verifying.records[0], checkpoint.records[0]);
            assert.deepEqual(verifying.seals.map(row => row[1]), [alternate, aes, alternate]);
            const final = await resumed.evaluate(config => api.resumeManagedEncryptionKeyRotation(config.name, { batchSize: 1 }), config);
            assert.equal(final.retirementReady, true);
            assert.equal(final.verified, rows.length);
            const completed = await snapshot(resumed, evidenceKey);
            assert.equal(completed.progress, undefined);
            assert.deepEqual(completed.records, verifying.records);
            assert.deepEqual(completed.seals[2], verifying.seals[2]);
            assert.ok(completed.seals.every(row => row[1] === alternate));
            await resumed.close();

            const { page: targetOnly, attempted: aesRequests } = await restrictedPage(context, resumed.url(), '**/aesGcmSuite.js');
            await attach(targetOnly, { route: '/target-only/engine', config, id: 'alternate' });
            const check = (tab, route, keyId) => tab.evaluate(async ({ config, route, keyId }) => {
                const { createProtectedMigrationAdapter } = await import(route + '/migrations/protectedMigrationAdapter.js');
                const adapter = await createProtectedMigrationAdapter({ name: 'test', account: 'protected-test',
                    keyId, key: await keyFor(keyId) });
                const ready = await api.ensureProtectedMigration(config.name);
                const db = await openRaw('test');
                let proof;
                try {
                    const entry = ready.history[0];
                    const audit = await request(db.transaction('__magic_migrations__').objectStore('__magic_migrations__').get('recovery:' + entry.recovery.id));
                    proof = await adapter.verifyRecoveryEvidence(audit, entry);
                    const seal = await request(db.transaction('__magic_encryption').objectStore('__magic_encryption').get('policy'));
                    await adapter.verifyPolicy(seal, config.migrationSchema);
                } finally { db.close(); }
                return { rows: await api.toArray(config.name, 'clients'), lineage: adapter.keyLineage, proof, history: ready.history };
            }, { config, route, keyId });
            const targetEvidence = await check(targetOnly, '/target-only/engine', 'alternate');
            assert.deepEqual(targetEvidence.rows, expected);
            assert.deepEqual(targetEvidence.lineage.suites, [aes, alternate]);
            assert.equal(targetEvidence.history[0].recovery.id, recovery.id);
            // A later schema transition must maintain suite lineage through
            // its authenticated fence and re-created ready policy without AES.
            const later = appendRevision(plan, schema, [{ op: 'setMissing', store: 'clients', path: 'normalized', value: true }], 'resumable');
            const change = JSON.parse(assets.get(later.lastMigrationPath).body);
            change.requiredCapabilities = ['authenticatedMigrationsV1'];
            later.manifest.migrations.at(-1).sha256 = jsonAsset(later.lastMigrationPath, change).sha256;
            jsonAsset(later.base + '/manifest.json', later.manifest);
            await targetOnly.evaluate(config => api.releaseProtectedDatabase(config.name), config);
            await attach(targetOnly, { route: '/target-only/engine', config, id: 'alternate' });
            const advanced = await check(targetOnly, '/target-only/engine', 'alternate');
            const normalized = expected.map(row => ({ ...row, normalized: true }));
            assert.deepEqual(advanced.rows, normalized);
            assert.deepEqual(advanced.history[0], targetEvidence.history[0]);
            assert.equal(advanced.history.length, 2);
            assert.deepEqual(advanced.lineage, targetEvidence.lineage);
            assert.equal(advanced.proof, targetEvidence.proof);
            assert.deepEqual(aesRequests, []);
            await targetOnly.close();

            const reverse = await loadPage(context);
            await attach(reverse, { route: '/agility/engine', config, id: 'alternate' });
            const back = await reverse.evaluate(async ({ config, alternate, aes }) => {
                const opts = { targetKeyId: 'final', mode: 'exclusive', recoverable: true, batchSize: 1 };
                let refused;
                try { await api.rotateManagedEncryptionKey(config.name, opts, await keyFor('final')); }
                catch (error) { refused = error.message; }
                const done = await api.rotateManagedEncryptionKey(config.name, { ...opts, expectedSourceSuite: alternate,
                    expectedTargetSuite: aes, freshTargetKey: true }, await keyFor('final'));
                return { refused, done };
            }, { config, alternate, aes });
            assert.match(back.refused, /MAGIC_ROTATION_SUITE_MISMATCH/);
            assert.equal(back.done.retirementReady, true);
            await reverse.close();
            const { page: aesOnly, attempted: alternateRequests } = await restrictedPage(context, reverse.url(), '**/qualification/**');
            await attach(aesOnly, { route: '/engine', config, id: 'final' });
            const reversed = await check(aesOnly, '/engine', 'final');
            assert.deepEqual(reversed.rows, normalized);
            assert.deepEqual(reversed.lineage.generations, ['test-key', 'alternate', 'final']);
            assert.deepEqual(reversed.lineage.suites, [aes, alternate, aes]);
            assert.deepEqual(reversed.history, advanced.history);
            assert.equal(reversed.proof, targetEvidence.proof);
            assert.ok((await snapshot(aesOnly, evidenceKey)).seals.every(row => row[1] === aes && row[2] === 'final'));
            assert.deepEqual(alternateRequests, []);
            await aesOnly.close();
        });
    }
}

export function registerSuitePerformanceTest({ test, model, seed, planFor, jsonAsset }) {
    test('suite qualification measures steady CRUD, unlock, rotation phases and stored envelope sizes', async ({ page, context }) => {
        const schema = model({ exposedFields: ['id'] });
        const initial = planFor(schema, schema, []);
        initial.manifest.targetRevision = 1;
        initial.manifest.schemas = initial.manifest.schemas.slice(0, 1);
        initial.manifest.migrations = [];
        jsonAsset(initial.base + '/manifest.json', initial.manifest);
        const config = { name: '__magic_protected__:suite-measurement', migrationSchema: schema, migrationManifestUrl: initial.url,
            encryption: { physicalName: 'test', account: 'protected-test', explicitPhysicalBinding: true },
            storeSchemas: [{ tableName: 'clients', columnNamesInCompoundKey: ['id'], primaryKeyAuto: false,
                indexes: [], uniqueIndexes: [], columnNamesInCompoundIndex: [], exposedFields: ['id'] }] };
        await seed(page, schema, []);
        let cdp;
        if (context.browser().browserType().name() === 'chromium') cdp = await context.newCDPSession(page);
        const heap = async () => cdp ? (await cdp.send('Runtime.getHeapUsage')).usedSize : null;
        const heapBefore = await heap();
        const result = await page.evaluate(async ({ config, alternate, aes }) => {
            const api = await import('/agility/engine/magicDB.js');
            const { importQualificationKey } = await import('/qualification/qualification-cipher.mjs');
            const keys = { 'test-key': new Uint8Array(32).fill(73), alternate: importQualificationKey(new Uint8Array(32).fill(94)),
                final: new Uint8Array(32).fill(82), next: new Uint8Array(32).fill(86) };
            const metrics = { count: 32, payloadBytesPerRow: 16384, batchSize: 8, suites: [], rotations: [] };
            const payload = 'q'.repeat(metrics.payloadBytesPerRow);
            const now = () => performance.now();
            const time = async f => { const start = now(); await f(); return now() - start; };
            const shape = record => ({ dbName: config.name, storeName: 'clients', record });
            const rows = Array.from({ length: metrics.count }, (_, i) => ({ id: i + 1, name: payload }));
            const open = async id => {
                await api.createDb(config);
                const milliseconds = await time(async () => {
                    await api.unlockProtectedDatabase(config.name, id, keys[id]);
                    await api.ensureProtectedMigration(config.name);
                });
                return milliseconds;
            };
            const round = async (suite, id, exists) => {
                const unlockMs = await open(id);
                if (exists) {
                    for (const row of rows) await api.deleteItem(shape(row));
                }
                const createMs = await time(async () => {
                    for (const row of rows) await api.addItem(shape(row));
                });
                const readMs = await time(async () => {
                    for (const row of rows) {
                        if ((await api.findItem(config.name, 'clients', row.id)).name !== row.name)
                            throw new Error('Point read lost protected data.');
                    }
                });
                const updateMs = await time(async () => {
                    for (const row of rows) await api.updateItem(shape({ ...row, updated: true }));
                });
                const raw = await readRows('test');
                let nonceBytes = 0, ciphertextAndTagBytes = 0, suiteIdUtf8Bytes = 0;
                for (const record of raw) {
                    const envelope = record.__magic_record;
                    if ((envelope.suite ?? aes) !== suite || envelope.keyId !== id) throw new Error('Unexpected persisted suite.');
                    nonceBytes += envelope.nonce.byteLength;
                    ciphertextAndTagBytes += envelope.ciphertext.byteLength;
                    suiteIdUtf8Bytes += envelope.suite?.length ?? 0;
                }
                const deleteMs = await time(async () => {
                    for (const row of rows) await api.deleteItem(shape(row));
                });
                if ((await readRows('test')).length !== 0) throw new Error('Deletion left benchmark data.');
                await api.bulkAddItem(config.name, 'clients', rows);
                metrics.suites.push({ suite, unlockMs, createMs, readMs, updateMs, deleteMs, nonceBytes, ciphertextAndTagBytes,
                    suiteIdUtf8Bytes, updatedPrivateJsonBytes: metrics.count * new TextEncoder().encode(JSON.stringify({ name: payload, updated: true })).length });
            };
            const rotate = async (from, to, targetKeyId) => {
                const start = now();
                let admitted, verifying, converted, verified;
                const unsubscribe = api.subscribeKeyRotationEvents(event => {
                    if (event.phase === 'converting' && admitted === undefined) admitted = now();
                    if (event.phase === 'verifying' && verifying === undefined) verifying = now();
                });
                try {
                    const status = await api.rotateManagedEncryptionKey(config.name, { expectedSourceSuite: from, expectedTargetSuite: to,
                        targetKeyId, freshTargetKey: true, recoverable: true, mode: 'exclusive', batchSize: metrics.batchSize }, keys[targetKeyId]);
                    ({ converted, verified } = status);
                    if (!status.retirementReady || converted !== metrics.count || verified !== metrics.count ||
                        admitted === undefined || verifying === undefined) throw new Error('Incomplete benchmark transition.');
                    const end = now();
                    metrics.rotations.push({ from, to, converted, verified, admissionMs: admitted - start, conversionMs: verifying - admitted,
                        verifyFinalizeReopenMs: end - verifying, totalMs: end - start });
                } finally { unsubscribe(); }
            };
            await round(aes, 'test-key', false);
            await rotate(aes, alternate, 'alternate');
            api.releaseProtectedDatabase(config.name);
            await round(alternate, 'alternate', true);
            await rotate(alternate, aes, 'final');
            await rotate(aes, aes, 'next');
            const all = await api.toArray(config.name, 'clients');
            if (all.length !== rows.length || all.some(row => row.name !== payload)) throw new Error('Final read changed data.');
            api.releaseProtectedDatabase(config.name);
            return metrics;
        }, { config, alternate, aes });
        const heapAfter = await heap();
        await cdp?.detach();
        result.jsHeapSampleBytes = { before: heapBefore, after: heapAfter };
        for (const suite of result.suites) {
            assert.equal(suite.ciphertextAndTagBytes - suite.updatedPrivateJsonBytes, result.count * 16);
            assert.equal(suite.nonceBytes, result.count * (suite.suite === aes ? 12 : 24));
        }
        return { metrics: result };
    });
}
