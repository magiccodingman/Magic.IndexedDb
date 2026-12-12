// Load this file in both a Window and a dedicated Worker under the test origin.
import * as api from '/released-4.2.0/magicDB.js';

const physicalName = '__magic_protected__:published-rotation-fixture';
const name = physicalName + ':historical';

export async function open(manifestUrl, initialize) {
    const manifest = await (await fetch(manifestUrl)).json();
    const reference = manifest.schemas.find(item => item.revision === manifest.targetRevision);
    const model = await (await fetch(new URL(reference.path, manifestUrl))).json();
    await api.createDb({
        name, migrationManifestUrl: manifestUrl, migrationSchema: model,
        encryption: { account: 'published-account', physicalName, explicitPhysicalBinding: true },
        storeSchemas: model.stores.map(store => ({
            tableName: store.name, primaryKeyAuto: false, columnNamesInCompoundKey: ['Id'],
            indexes: ['Id'], uniqueIndexes: [], columnNamesInCompoundIndex: [], exposedFields: ['Id']
        }))
    });
    await api.unlockProtectedDatabase(name, 'rotation-source', new Uint8Array(32).fill(71), initialize);
    await api.ensureProtectedMigration(name);
    if (initialize) {
        for (const Id of [1, 2, 3]) await api.addItem({ dbName: name, storeName: 'rotation-records',
            record: { Id, Revision: Id + 5, Generation: 7, Secret: 'Historical ' + Id } });
    }
    const first = await api.findItem(name, 'rotation-records', 1);
    if (first?.Secret !== 'Historical 1') throw Error('Released client failed to unlock the historical vault.');
}

export async function lateWrite() {
    try {
        await api.addItem({ dbName: name, storeName: 'rotation-records',
            record: { Id: 373, Revision: 1, Generation: 7, Secret: 'Stale writer' } });
        return 'applied';
    } catch (error) { return error.message; }
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
    self.onmessage = async ({ data }) => {
        try { self.postMessage({ result: data === 'write' ? await lateWrite() : await open(data, false) }); }
        catch (error) { self.postMessage({ error: error.message }); }
    };
}
