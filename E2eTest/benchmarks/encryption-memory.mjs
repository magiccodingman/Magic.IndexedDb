// Chromium-only retained-memory measurements; CDP does not report a peak or
// whole-process RSS here. Each case uses a fresh browser context and vault.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { serveQualificationAsset } from '../../tests/migrations/crypto-agility/serve.mjs';

const driver = process.env.MAGIC_BENCHMARK_DRIVER
    ? pathToFileURL(path.resolve(process.env.MAGIC_BENCHMARK_DRIVER))
    : new URL('../bin/Release/net11.0/.playwright/package/index.mjs', import.meta.url);
const { chromium } = await import(driver);

const utilities = new URL('../../Magic.IndexedDb/wwwroot/utilities/', import.meta.url);
const server = createServer(async (request, response) => {
    try {
        const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
        if (await serveQualificationAsset(pathname, response)) return;
        if (pathname === '/') {
            response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Vault memory benchmark</title>');
            return;
        }
        const match = /^\/agility\/engine\/utilities\/([A-Za-z0-9]+\.js)$/.exec(pathname);
        if (match) {
            const source = await readFile(new URL(match[1], utilities));
            response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(source);
            return;
        }
        response.writeHead(404).end();
    } catch {
        response.writeHead(500).end();
    }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await chromium.launch();
    const measurements = [];
    for (const [rowCount, chars] of [[1000, 256], [64, 65536]]) {
        for (let sample = 0; sample < 5; sample++) {
            const modes = ['plaintext', 'A256GCM', 'XChaCha20-Poly1305'];
            // Rotate the run order to distribute host warmup across modes.
            for (let index = 0; index < modes.length; index++) {
                const mode = modes[(sample + index) % modes.length];
                const context = await browser.newContext();
                try {
                    const page = await context.newPage();
                    await page.goto(`http://127.0.0.1:${server.address().port}/`);
                    const cdp = await context.newCDPSession(page);
                    const heap = async () => {
                        await cdp.send('HeapProfiler.collectGarbage');
                        const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
                        assert.ok(Number.isFinite(usedSize) && Number.isFinite(backingStorageSize));
                        return { jsHeapBytes: usedSize, backingStorageBytes: backingStorageSize };
                    };
                    const evidence = await page.evaluate(async ({ rowCount, chars, mode }) => {
                        const api = await import('/agility/engine/utilities/encryptionEnvelope.js');
                        const { importQualificationKey } = await import('/qualification/qualification-cipher.mjs');
                        const material = crypto.getRandomValues(new Uint8Array(32));
                        const key = mode === 'XChaCha20-Poly1305' ? importQualificationKey(material) : await api.importEncryptionKey(material);
                        material.fill(0);
                        const request = operation => new Promise((resolve, reject) => {
                            operation.onsuccess = () => resolve(operation.result);
                            operation.onerror = () => reject(operation.error);
                        });
                        const opening = indexedDB.open('resource-profile');
                        opening.onupgradeneeded = () => opening.result.createObjectStore('records', { keyPath: 'id' });
                        const db = await request(opening);
                        const location = primaryKey => ({ database: db.name, account: 'profile', store: 'records', primaryKey, member: 'value' });
                        const makeValue = id => {
                            // Deterministic ASCII noise gives every mode the same
                            // contents without measuring compression of one repeated character.
                            let seed = id + 1;
                            return Array.from({ length: chars }, () => {
                                seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                                return String.fromCharCode(32 + (seed >>> 24) % 90);
                            }).join('');
                        };
                        const usage = async () => (await navigator.storage.estimate()).usageDetails?.indexedDB ?? null;
                        const empty = await usage();
                        for (let start = 0; start < rowCount; start += 32) {
                            const batch = await Promise.all(Array.from({ length: Math.min(32, rowCount - start) }, async (_, offset) => {
                                const id = start + offset;
                                const value = makeValue(id);
                                return { id, value: mode === 'plaintext' ? value : await api.encryptValue(value, key, 'active', location(id)) };
                            }));
                            const tx = db.transaction('records', 'readwrite');
                            const done = new Promise((resolve, reject) => {
                                tx.oncomplete = resolve;
                                tx.onabort = () => reject(tx.error);
                            });
                            for (const row of batch) tx.objectStore('records').add(row);
                            await done;
                        }
                        // Keep precisely the raw rows and the equivalent decoded
                        // values alive, as a consumer that had materialized both.
                        globalThis.retain = async () => {
                            const raw = await request(db.transaction('records').objectStore('records').getAll());
                            const values = mode === 'plaintext' ? raw.map(row => row.value)
                                : await Promise.all(raw.map(row => api.decryptValue(row.value, key, 'active', location(row.id))));
                            for (const [i, row] of raw.entries()) {
                                if (row.id !== i || values[i] !== makeValue(i)) throw new Error('Materialized value mismatch.');
                            }
                            globalThis.retained = { raw, values };
                        };
                        const filled = await usage();
                        return { estimatedIdbBytes: filled === null || empty === null ? null : filled - empty };
                    }, { rowCount, chars, mode });
                    const baseline = await heap();
                    await page.evaluate(() => globalThis.retain());
                    const retained = await heap();
                    measurements.push({ rowCount, chars, mode, sample, baseline, retained, ...evidence });
                } finally {
                    await context.close();
                }
            }
        }
    }
    console.log(JSON.stringify({ browser: browser.version(), measurements }, null, 2));
} finally {
    await browser?.close();
    server.close();
}
