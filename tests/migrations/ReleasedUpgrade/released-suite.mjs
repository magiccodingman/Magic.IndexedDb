import assert from 'node:assert/strict';

// The pinned published adapter creates the managed state and all encrypted
// records. The next navigation uses the candidate package on the same origin.
export async function seedReleasedSuiteVault(context, origin) {
    const manifestUrl = new URL('/releases/rotation/rotation-wasm/manifest.json', origin).href;
    const page = await context.newPage();
    assert.ok((await page.goto(manifestUrl)).ok());
    await page.evaluate(async manifestUrl => {
        const api = await import('/released-4.2.0/magicDB.js');
        const manifest = await (await fetch(manifestUrl)).json();
        const reference = manifest.schemas.find(item => item.revision === manifest.targetRevision);
        const model = await (await fetch(new URL(reference.path, manifestUrl))).json();
        const physicalName = '__magic_protected__:published-rotation-fixture';
        const name = physicalName + ':historical';
        await api.createDb({
            name, migrationManifestUrl: manifestUrl, migrationSchema: model,
            encryption: { account: 'published-account', physicalName, explicitPhysicalBinding: true },
            storeSchemas: model.stores.map(store => ({
                tableName: store.name, primaryKeyAuto: false, columnNamesInCompoundKey: ['Id'],
                indexes: ['Id'], uniqueIndexes: [], columnNamesInCompoundIndex: [], exposedFields: ['Id']
            }))
        });
        await api.unlockProtectedDatabase(name, 'rotation-source', new Uint8Array(32).fill(71), true);
        await api.ensureProtectedMigration(name);
        for (const Id of [1, 2, 3]) {
            await api.addItem({ dbName: name, storeName: 'rotation-records',
                record: { Id, Revision: Id + 5, Generation: 7, Secret: 'Historical ' + Id } });
        }
        api.releaseProtectedDatabase(name);
    }, manifestUrl);
    await page.close();
}
