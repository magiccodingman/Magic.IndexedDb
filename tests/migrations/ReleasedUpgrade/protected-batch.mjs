import assert from 'node:assert/strict';

export async function exerciseProtectedBatch(context, origin) {
    const manifestUrl = new URL('/releases/rotation/rotation-wasm/manifest.json', origin).href;
    const documents = 'rotation-records';
    const references = 'references';
    const route = '__magic_protected__:batch-fixture';
    const open = async initialize => {
        const page = await context.newPage();
        assert.ok((await page.goto(manifestUrl)).ok());
        await page.evaluate(async ({ manifestUrl, route, documents, references, initialize }) => {
            window.batchApi = await import('/_content/Magic.IndexedDb/magicDB.js');
            const manifest = await (await fetch(manifestUrl)).json();
            const target = manifest.schemas.find(item => item.revision === manifest.targetRevision);
            const model = await (await fetch(new URL(target.path, manifestUrl))).json();
            await batchApi.createDb({
                name: route,
                migrationManifestUrl: manifestUrl, migrationSchema: model,
                encryption: { account: 'batch-test', physicalName: route, explicitPhysicalBinding: true },
                storeSchemas: [documents, references].map(tableName => ({
                    tableName, primaryKeyAuto: false, columnNamesInCompoundKey: ['Id'],
                    indexes: ['Id'], uniqueIndexes: [], columnNamesInCompoundIndex: [], exposedFields: ['Id']
                }))
            });
            await batchApi.unlockProtectedDatabase(route, 'batch-key', new Uint8Array(32).fill(79), initialize);
            await batchApi.ensureProtectedMigration(route);
        }, { manifestUrl, route, documents, references, initialize });
        return page;
    };

    const tabA = await open(true);
    const tabB = await open(false);
    const write = (page, storeName, record) =>
        page.evaluate(({ route, storeName, record }) => batchApi.addItem({ dbName: route, storeName, record }),
            { route, storeName, record });
    const read = (page, store, key) =>
        page.evaluate(({ route, store, key }) => batchApi.findItem(route, store, key), { route, store, key });
    const commit = (page, entries) =>
        page.evaluate(({ route, entries }) => batchApi.conditionalProtectedBatch(route, entries), { route, entries });
    const entry = (store, Id, operation, member = null, expected = null, replacement = null) =>
        ({ store, key: { Id }, operation, member, expected, replacement });

    await write(tabA, documents, { Id: 100, Revision: 1, Generation: 7, Secret: 'Epoch' });
    const epoch = entry(documents, 100, 'check', 'Generation', 7);
    for (const [id, saveFirst] of [[1, true], [3, false]]) {
        const marker = id + 1;
        await write(tabA, documents, { Id: id, Revision: 1, Secret: 'Prepared document' });
        await write(tabA, documents, { Id: marker, Revision: 1, Generation: 0, Secret: 'Reference count' });
        // Both tabs finish making their decision before either tab is allowed to write.
        async function prepare(page) {
            const [record, state, fence] = await Promise.all([
                read(page, documents, id), read(page, documents, marker), read(page, documents, 100)
            ]);
            assert.equal(record.Revision, 1);
            assert.equal(state.Generation, 0);
            assert.equal(fence.Generation, 7);
        }
        await Promise.all([prepare(tabA), prepare(tabB)]);
        const eviction = [epoch, entry(documents, id, 'delete', 'Revision', 1),
            entry(documents, marker, 'delete', 'Revision', 1)];
        const save = [epoch, entry(documents, id, 'check', 'Revision', 1),
            entry(references, id, 'insert', null, null, { Id: id, Target: 'Secret reference' }),
            entry(documents, marker, 'replace', 'Revision', 1,
                { Id: marker, Revision: 2, Generation: 1, Secret: 'Reference count' })];
        if (saveFirst) {
            assert.equal(await commit(tabB, save), true);
            assert.equal(await commit(tabA, eviction), false);
            assert.equal((await read(tabA, documents, marker)).Generation, 1);
            assert.equal((await read(tabA, references, id)).Target, 'Secret reference');
        } else {
            assert.equal(await commit(tabA, eviction), true);
            assert.equal(await commit(tabB, save), false);
            assert.ok(!await read(tabB, references, id));
            assert.ok(!await read(tabB, documents, marker));
            await write(tabA, documents, { Id: id, Revision: 9, Secret: 'Different incarnation' });
            assert.equal(await commit(tabB, save), false);
        }
    }

    const insert = entry(references, 98, 'insert', null, null, { Id: 98, Target: 'Must not commit' });
    await assert.rejects(() => commit(tabA, [epoch, epoch, insert]), /Represent each store and primary key once/);
    await assert.rejects(() => commit(tabA, [entry(documents, 100, 'check', 'Id', 100), insert]),
        /Batch tokens must be encrypted/);
    assert.equal(await commit(tabA, [entry(documents, 100, 'check', 'Generation', 8), insert]), false);
    assert.equal(await commit(tabA, [entry(documents, 1, 'check'), insert]), false);
    assert.ok(!await read(tabA, references, 98));

    // Pause after Web Crypto has produced the new ciphertext and before
    // the first tab can open the write transaction. Retire each guard in turn.
    const largeInsert = entry(references, 98, 'insert', null, null, { Id: 98, Target: 'x'.repeat(2800 * 1024) });
    for (const retireReservation of [true, false]) {
        await tabA.evaluate(() => {
            const original = SubtleCrypto.prototype.encrypt;
            let resume;
            const resumed = new Promise(resolve => { resume = resolve; });
            let markPaused;
            window.batchPaused = new Promise(resolve => { markPaused = resolve; });
            window.resumeBatch = resume;
            SubtleCrypto.prototype.encrypt = async function (...args) {
                SubtleCrypto.prototype.encrypt = original;
                const ciphertext = await original.apply(this, args);
                markPaused();
                await resumed;
                return ciphertext;
            };
        });
        const reservation = entry(documents, 2, 'check', 'Revision', retireReservation ? 2 : 3);
        const racing = commit(tabA, [epoch, reservation, largeInsert]);
        try {
            await tabA.evaluate(() => batchPaused);
            const replacement = retireReservation
                ? entry(documents, 2, 'replace', 'Revision', 2,
                    { Id: 2, Revision: 3, Generation: 1, Secret: 'New reservation' })
                : entry(documents, 100, 'replace', 'Generation', 7,
                    { Id: 100, Revision: 2, Generation: 8, Secret: 'New epoch' });
            assert.equal(await commit(tabB, [replacement]), true);
        } finally {
            await tabA.evaluate(() => resumeBatch());
        }
        assert.equal(await racing, false, 'A guard changed after authentication and before native commit.');
        assert.ok(!await read(tabA, references, 98), 'The stale snapshot must leave zero writes.');
    }

    const aborted = await tabA.evaluate(async ({ route, documents, references, epoch }) => {
        const original = IDBObjectStore.prototype.add;
        let staged = false;
        IDBObjectStore.prototype.add = function (...args) {
            const request = original.apply(this, args);
            if (this.name === references && args[0].Id === 99) {
                request.addEventListener('success', () => {
                    staged = true;
                    this.transaction.abort();
                });
            }
            return request;
        };
        try {
            await batchApi.conditionalProtectedBatch(route, [
                epoch,
                { store: documents, key: { Id: 1 }, operation: 'replace', member: 'Revision', expected: 1,
                    replacement: { Id: 1, Revision: 2, Secret: 'Must roll back' } },
                { store: references, key: { Id: 99 }, operation: 'insert', member: null, expected: null,
                    replacement: { Id: 99, Target: 'Must roll back' } }
            ]);
            return false;
        } catch {
            return staged;
        } finally {
            IDBObjectStore.prototype.add = original;
        }
    }, { route, documents, references, epoch: { ...epoch, expected: 8 } });
    assert.equal(aborted, true, 'The native transaction must abort after staging its final write.');
    await tabA.close();
    await tabB.close();

    const reopened = await open(false);
    assert.equal((await read(reopened, documents, 1)).Secret, 'Prepared document');
    assert.equal((await read(reopened, references, 1)).Target, 'Secret reference');
    assert.ok(!await read(reopened, references, 99));
    const raw = await reopened.evaluate(({ route, references }) => new Promise((resolve, reject) => {
        const request = indexedDB.open(route);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const get = db.transaction(references).objectStore(references).get(1);
            get.onsuccess = () => {
                db.close();
                resolve(Object.keys(get.result).sort());
            };
            get.onerror = () => reject(get.error);
        };
    }), { route, references });
    assert.deepEqual(raw, ['Id', '__magic_record']);
    await reopened.close();
}
