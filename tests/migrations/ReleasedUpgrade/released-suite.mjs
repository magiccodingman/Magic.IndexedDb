import assert from 'node:assert/strict';

// Keep both genuinely released clients alive through the candidate transition.
export async function seedReleasedSuiteVault(context, origin) {
    const manifestUrl = new URL('/releases/rotation/rotation-wasm/manifest.json', origin).href;
    const page = await context.newPage();
    assert.ok((await page.goto(manifestUrl)).ok());
    await page.evaluate(async manifestUrl => {
        window.releasedClient = await import('/released-client.mjs');
        await releasedClient.open(manifestUrl, true);
        const worker = new Worker('/released-client.mjs', { type: 'module' });
        window.sendToReleasedWorker = message => new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data.result);
            worker.onerror = event => reject(Error(event.message));
            worker.postMessage(message);
        });
        await sendToReleasedWorker(manifestUrl);
    }, manifestUrl);
    return async () => {
        const results = await page.evaluate(() => Promise.all([releasedClient.lateWrite(), sendToReleasedWorker('write')]));
        for (const result of results) assert.match(result, /MAGIC_ENCRYPTION_|MAGDB_|MAGIC_ROTATION_/);
        await page.close();
    };
}
