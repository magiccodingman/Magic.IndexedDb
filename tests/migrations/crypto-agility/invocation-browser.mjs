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
