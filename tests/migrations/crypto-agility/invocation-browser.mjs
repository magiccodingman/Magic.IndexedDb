import assert from 'node:assert/strict';

export function registerInvocationBudgetTests(test, loadPage) {
    test('AES-GCM grants share a strict bound across tabs and burn abandoned reservations', async ({ page, context }) => {
        const peer = await loadPage(context);
        const install = (tab, initialize, leaseSize) => tab.evaluate(async ({ initialize, leaseSize }) => {
            const { initializeAesInvocationGrant, bindAesInvocationGrant, getUnreservedAesInvocations } =
                await import('/engine/utilities/aesInvocationBudget.js');
            const api = await import('/engine/utilities/encryptionEnvelope.js');
            const key = await api.importEncryptionKey(new Uint8Array(32).fill(72));
            if (initialize) await initializeAesInvocationGrant('key-allocation', 9);
            const handle = bindAesInvocationGrant(key, 'key-allocation', leaseSize);
            const aad = { database: 'budget', account: 'test', store: 'records', primaryKey: 1, member: null };
            window.spend = async () => {
                try {
                    const encrypted = await api.encryptValue('value', handle, 'generation', aad);
                    if (await api.decryptValue(encrypted, handle, 'generation', aad) !== 'value')
                        throw Error('Budgeted AES did not authenticate its ciphertext.');
                    return Array.from(encrypted.nonce).join('.');
                } catch (error) {
                    if (error.message.includes('MAGIC_GCM_GRANT_UNAVAILABLE')) return null;
                    throw error;
                }
            };
            window.remaining = () => getUnreservedAesInvocations('key-allocation');
            window.resetGrant = () => initializeAesInvocationGrant('key-allocation', 9);
        }, { initialize, leaseSize });
        await install(page, true, 3);
        await install(peer, false, 1);
        assert.ok(await page.evaluate(() => spend()));
        assert.equal(await peer.evaluate(() => remaining()), 6);
        await page.close(); // Two invocations owned by the terminated tab stay spent.
        const third = await loadPage(context);
        await install(third, false, 1);
        const values = (await Promise.all([peer, third].map(tab => tab.evaluate(() =>
            Promise.all(Array.from({ length: 7 }, () => spend())))))).flat().filter(Boolean);
        assert.equal(values.length, 6);
        assert.equal(new Set(values).size, 6);
        const duplicate = await peer.evaluate(async () => {
            try { await resetGrant(); return 'accepted'; }
            catch (error) { return error.message; }
        });
        assert.match(duplicate, /MAGIC_GCM_GRANT_EXISTS/);
        assert.equal(await third.evaluate(() => spend()), null);
        assert.equal(await peer.evaluate(() => remaining()), 0);
    });
}

export function registerRotationBudgetTest({ test, model, seed, planFor, jsonAsset, rows }) {
    test('exhausted source allowance preserves committed rotation progress until a separately issued reserve is authorized', async ({ page }) => {
        const schema = model({ exposedFields: ['id'] });
        const initial = planFor(schema, schema, []);
        initial.manifest.targetRevision = 1;
        initial.manifest.schemas = initial.manifest.schemas.slice(0, 1);
        initial.manifest.migrations = [];
        jsonAsset(initial.base + '/manifest.json', initial.manifest);
        const config = {
            name: '__magic_protected__:rotation-budget', migrationSchema: schema, migrationManifestUrl: initial.url,
            encryption: { physicalName: 'test', account: 'protected-test', explicitPhysicalBinding: true },
            storeSchemas: [{ tableName: 'clients', columnNamesInCompoundKey: ['id'], primaryKeyAuto: false,
                indexes: [], uniqueIndexes: [], columnNamesInCompoundIndex: [], exposedFields: ['id'] }]
        };
        await seed(page, schema);
        const result = await page.evaluate(async config => {
            const api = await import('/engine/magicDB.js');
            const { bindAesInvocationGrant, initializeAesInvocationGrant, getUnreservedAesInvocations } =
                await import('/engine/utilities/aesInvocationBudget.js');
            const { importEncryptionKey } = await import('/engine/utilities/encryptionEnvelope.js');
            const key = await importEncryptionKey(new Uint8Array(32).fill(73));
            const target = await importEncryptionKey(new Uint8Array(32).fill(91));
            // Both shares are preissued against the same key's lifetime, after
            // accounting for fixture setup. Source pays one same-suite challenge,
            // admission proof and proof for the first one-row checkpoint.
            await initializeAesInvocationGrant('operating-share', 3);
            await initializeAesInvocationGrant('retirement-share', 32);
            const source = bindAesInvocationGrant(key, 'operating-share', 1);
            await api.createDb(config);
            await api.unlockProtectedDatabase(config.name, 'test-key', source);
            await api.ensureProtectedMigration(config.name);
            const failure = async operation => {
                try { await operation(); } catch (e) { return String(e.message); }
                throw Error('Rotation unexpectedly continued');
            };
            const snapshot = async () => {
                const db = await openRaw('test');
                try {
                    const tx = db.transaction(['clients', '__magic_encryption', '__magic_migrations__']);
                    const stores = await Promise.all(Array.from(tx.objectStoreNames, async name => {
                        const store = tx.objectStore(name);
                        return [name, ...(await Promise.all([request(store.getAllKeys()), request(store.getAll())]))];
                    }));
                    return JSON.stringify(stores, (_, value) => value instanceof ArrayBuffer ?
                        Array.from(new Uint8Array(value)) : value);
                } finally { db.close(); }
            };
            const admission = await failure(() => api.rotateManagedEncryptionKey(config.name,
                { targetKeyId:'next', mode:'exclusive', batchSize:1, recoverable:true }, target));
            const status = await api.getManagedKeyRotationStatus(config.name);
            const raw = await readRows('test');
            const before = await snapshot();
            const retry = await failure(() => api.resumeManagedEncryptionKeyRotation(config.name, { batchSize:1 }));
            const unchanged = before === await snapshot();
            const fenced = await failure(() => api.findItem(config.name, 'clients', 1));
            const available = await getUnreservedAesInvocations('operating-share');
            const reserveBefore = await getUnreservedAesInvocations('retirement-share');
            api.lockProtectedDatabase(config.name);
            const retiredSource = bindAesInvocationGrant(key, 'retirement-share', 1);
            const authorized = await api.authorizeManagedKeyRotation(config.name, 'test-key', retiredSource, 'next', target);
            const completed = await api.resumeManagedEncryptionKeyRotation(config.name, { batchSize:1 });
            api.releaseProtectedDatabase(config.name);
            await api.createDb(config);
            await api.unlockProtectedDatabase(config.name, 'next', target);
            await api.ensureProtectedMigration(config.name);
            const finalRows = await Promise.all(raw.map(r => api.findItem(config.name, 'clients', r.id)));
            return { admission, retry, available, reserveBefore, unchanged, fenced,
                keys:raw.map(r => r.__magic_record.keyId), authorized, status, completed, finalRows,
                finalKeys:(await readRows('test')).map(r => r.__magic_record.keyId),
                reserveAfter:await getUnreservedAesInvocations('retirement-share') };
        }, config);
        assert.match(result.admission, /MAGIC_GCM_GRANT_UNAVAILABLE/);
        assert.match(result.retry, /MAGIC_GCM_GRANT_UNAVAILABLE/);
        assert.match(result.fenced, /MAGIC_ROTATION_ACCESS_FENCED/);
        assert.equal(result.available, 0);
        assert.equal(result.reserveBefore, 32);
        assert.equal(result.unchanged, true);
        assert.deepEqual(result.keys, ['next', 'test-key', 'test-key']);
        assert.equal(result.status.retirementReady, false);
        assert.equal(result.status.converted, 1);
        assert.equal(result.authorized.converted, 1);
        assert.equal(result.authorized.rotationId, result.status.rotationId);
        assert.equal(result.completed.retirementReady, true);
        assert.equal(result.completed.converted, rows.length);
        assert.equal(result.completed.verified, rows.length);
        assert.ok(result.reserveAfter < result.reserveBefore);
        assert.deepEqual(result.finalKeys, rows.map(() => 'next'));
        assert.deepEqual(result.finalRows, rows);
    });
}
