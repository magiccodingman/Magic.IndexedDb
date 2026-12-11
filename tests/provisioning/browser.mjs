// node browser.mjs <chromium|firefox|webkit> <installed playwright index.mjs>
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openPgpVectors } from './openpgp-vectors.mjs';
const [engine, entry, wasmDirectory, localRfc] = process.argv.slice(2);
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine));
const { [engine]: driver } = await import(pathToFileURL(path.resolve(entry)));
const helper = await readFile(new URL('../../Magic.IndexedDb/wwwroot/utilities/provisionedKey.js', import.meta.url));
const routes = new Map();
if (wasmDirectory) {
    const module = 'magic_provisioning_vector_qualification';
    routes.set('/rfc.js', ['text/javascript', await readFile(path.join(wasmDirectory, module+'.js'))]);
    routes.set('/'+module+'_bg.wasm', ['application/wasm', await readFile(path.join(wasmDirectory, module+'_bg.wasm'))]);
    routes.set('/delivery', ['application/json', await readFile(path.join(wasmDirectory, 'delivery.json'))]);
    routes.set('/vectors', ['application/json', JSON.stringify(await openPgpVectors(localRfc))]);
}
routes.set('/helper.js', ['text/javascript', helper]);
routes.set('/', ['text/html', '<!doctype html><title>Local fixture</title>']);
let browser;
try {
    browser = await driver.launch();
    const page = await browser.newPage();
    // Fixed synthetic origin so the independently produced signed delivery
    // binds to this origin on every OS. No real remote request takes place.
    await page.route('https://fixture.example/**', route => {
        const response = routes.get(new URL(route.request().url()).pathname);
        return response ? route.fulfill({ contentType:response[0], body:response[1] }) : route.abort();
    });
    await page.goto('https://fixture.example/');
    const report = await page.evaluate(async () => {
        const { acquireProvisionedKey } = await import('/helper.js');
        const request = { databaseName:'documents', accountScope:'account-a', keyId:'generation-2' };
        const policy = { recipientId:'device-1', issuerId:'issuer-1', profile:'fixture-profile' };
        const acquire = adapter => acquireProvisionedKey(request, policy, adapter);
        const aes = { name:'AES-GCM', length:256 };
        const key = await crypto.subtle.generateKey(aes, false, ['encrypt','decrypt']);
        const status = [];
        const reject = async (name, code, operation) => {
            try { await operation(); } catch (error) {
                if (error.code !== code || error.message !== code) throw Error('Unexpected error in ' + name);
                status.push(name);
                return;
            }
            throw Error('Accepted invalid result in '+name);
        };
        let preserved;
        const accepted = await acquire(binding => {
            preserved = binding;
            return { binding: { ...binding }, key };
        });
        if (accepted !== key || !Object.isFrozen(preserved) || preserved.origin !== location.origin) throw Error('Key context changed.');
        status.push('opaque key identity');
        for (const field of Object.keys(preserved)) {
            await reject('wrong '+field, 'MAGDB_PROVISIONING_BINDING_MISMATCH',
                () => acquire(binding => ({ binding:{ ...binding, [field]:'different' }, key })));
        }
        await reject('missing adapter','MAGDB_PROVISIONING_UNAVAILABLE',() => acquire(undefined));
        await reject('unavailable enrollment','MAGDB_PROVISIONING_UNAVAILABLE',() => acquire(() => null));
        await reject('redacted adapter failure','MAGDB_PROVISIONING_FAILED',() => acquire(() => { throw Error('private value'); }));
        await reject('invalid request','MAGDB_PROVISIONING_INVALID_CONTEXT',
            () => acquireProvisionedKey({}, policy, () => { throw Error('unexpected'); }));
        for (const [label, candidate] of [
            ['raw bytes', new Uint8Array(32)],
            ['extractable key', await crypto.subtle.generateKey(aes, true, ['encrypt','decrypt'])],
            ['wrong usage', await crypto.subtle.generateKey(aes, false, ['encrypt'])],
            ['wrong key size', await crypto.subtle.generateKey({ ...aes,length:128 }, false, ['encrypt','decrypt'])],
            ['wrong algorithm', await crypto.subtle.generateKey({ name:'AES-CTR',length:256 }, false, ['encrypt','decrypt'])]
        ]) {
            await reject(label,'MAGDB_PROVISIONING_INVALID_KEY',() => acquire(binding => ({ binding, key:candidate })));
        }
        let kem;
        try {
            if (typeof crypto.subtle.encapsulateBits !== 'function' || typeof crypto.subtle.decapsulateBits !== 'function') {
                return { status, kem: 'native KEM operations unavailable' };
            }
            const pair = await crypto.subtle.generateKey('ML-KEM-1024', false, ['encapsulateBits','decapsulateBits']);
            const { ciphertext, sharedKey } = await crypto.subtle.encapsulateBits('ML-KEM-1024', pair.publicKey);
            const recovered = new Uint8Array(await crypto.subtle.decapsulateBits('ML-KEM-1024', pair.privateKey, ciphertext));
            const expected = new Uint8Array(sharedKey);
            if (ciphertext.byteLength !== 1568 || expected.length !== 32 || recovered.length !== 32 ||
                !recovered.every((b,i) => b === expected[i])) throw Error('Invalid native ML-KEM output');
            kem = 'native round trip';
        } catch (e) {
            if (e.name !== 'NotSupportedError') throw e;
            kem = 'not supported';
        }
        return { status, kem };
    });
    assert.equal(report.status.length, 17);
    const rfc = wasmDirectory ? await page.evaluate(async () => {
        const { default: initialize, verify_fixture } = await import('/rfc.js');
        await initialize();
        const vectors = await (await fetch('/vectors')).json();
        const delivery = await (await fetch('/delivery')).json();
        const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
        const bytes = value => typeof value === 'string' ? new TextEncoder().encode(value) : value;
        function verify(issuer, recipient, message) {
            return verify_fixture(bytes(recipient), bytes(issuer), bytes(message));
        }
        const start = performance.now();
        const result = verify(vectors.issuer, vectors.secret, vectors.message);
        if (new TextDecoder().decode(result) !== 'Testing\n') throw Error('RFC 9980 cleartext mismatch');
        const duration = performance.now() - start;
        const status = ['A.4 authenticated message'];
        const badMessage = vectors.message.replace(/\n\n(.)/, (_, first) => '\n\n'+(first === 'A' ? 'B' : 'A'));
        if (badMessage === vectors.message) throw Error('Failed to alter vector');
        for (const [label, issuer, secret, message] of [
            ['different ML-DSA-87 sender', decode(delivery.issuer), vectors.secret, vectors.message],
            ['valid lower-strength envelope', vectors.otherIssuer, vectors.otherSecret, vectors.lowerProfile],
            ['other recipient', vectors.issuer, vectors.otherSecret, vectors.message],
            ['damaged message', vectors.issuer, vectors.secret, badMessage]
        ]) {
            try { verify(issuer, secret, message); } catch { status.push(label); continue; }
            throw Error('Unexpected acceptance in '+label);
        }
        const { acquireProvisionedKey } = await import('/helper.js');
        const request = { databaseName:'documents', accountScope:'account-a', keyId:'generation-2' };
        const policy = { recipientId:delivery.recipientId, issuerId:delivery.issuerId, profile:'rfc9980-1024-87-v1' };
        const receive = async () => {
            const data = verify_fixture(bytes(vectors.secret), decode(delivery.issuer), bytes(delivery.message));
            const content = JSON.parse(new TextDecoder().decode(data));
            data.fill(0);
            const material = decode(content.DataKey);
            try {
                return { binding:content.Binding, key:await crypto.subtle.importKey('raw', material,
                    'AES-GCM', false, ['encrypt','decrypt']) };
            } finally { material.fill(0); }
        };
        const delivered = await acquireProvisionedKey(request, policy, receive);
        const challenge = await crypto.subtle.decrypt({ name:'AES-GCM', iv:decode(delivery.nonce) },
            delivered, decode(delivery.challenge));
        if (new TextDecoder().decode(challenge) !== 'qualified data key') throw Error('Provisioned a different data key');
        status.push('independent signed Go delivery imported as opaque browser AES key');
        try {
            await acquireProvisionedKey({ ...request, keyId:'generation-3' }, policy, receive);
            throw Error('Accepted replay under a different generation');
        } catch (error) {
            if (error.code !== 'MAGDB_PROVISIONING_BINDING_MISMATCH') throw error;
            status.push('authentic delivery rejected for a later generation');
        }
        return { durationMs:duration, status };
    }) : undefined;
    if (rfc) assert.equal(rfc.status.length, 7);
    console.log(JSON.stringify({ engine, version:browser.version(), expected:rfc ? 24 : 17,
        passed:report.status.length+(rfc?.status.length ?? 0), ...report, rfc9980:rfc }));
} finally {
    await browser?.close();
}
