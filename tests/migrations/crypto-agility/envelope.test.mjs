import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import sodium from 'libsodium-wrappers';
import { importQualificationKey, qualificationSuite } from './qualification-cipher.mjs';
import { qualificationCatalog } from './serve.mjs';
import * as production from '../../../Magic.IndexedDb/wwwroot/utilities/encryptionEnvelope.js';
import { aesGcmSuite } from '../../../Magic.IndexedDb/wwwroot/utilities/aesGcmSuite.js';

const utilities = new URL('../../../Magic.IndexedDb/wwwroot/utilities/', import.meta.url);
const aesModule = new URL('aesGcmSuite.js', utilities).href;
const cipherModule = new URL('./qualification-cipher.mjs', import.meta.url).href;
const catalogues = registerHooks({
    resolve(specifier, context, next) {
        if (specifier === './encryptionSuiteCatalog.js' && context.parentURL.endsWith('?qualification')) {
            return { url: 'data:text/javascript,' + encodeURIComponent(qualificationCatalog(cipherModule, aesModule)), shortCircuit: true };
        }
        return next(specifier, context);
    },
});
const engine = await import(new URL('encryptionEnvelope.js?qualification', utilities));
catalogues.deregister();
await sodium.ready;

globalThis.location = { origin: 'https://vault.example.test' };
const context = { database: 'notes', account: 'owner', store: 'documents', primaryKey: ['collection', 7], member: 'title' };
const keyId = 'generation-2';
const value = { title: 'Example 👋', size: '9007199254740993' };
const bytes = s => new Uint8Array(Buffer.from(s.replaceAll(' ', ''), 'hex'));
const utf8 = s => new TextEncoder().encode(s);
const hex = b => Buffer.from(b).toString('hex');
const sequence = (length, start) => Uint8Array.from({ length }, (_, index) => start + index);

test('released AES-256-GCM authenticates the NIST GCMVS empty-message vector', async () => {
    // NIST CAVP GCMVS gcmEncryptExtIV256.rsp, 96-bit IV / empty PT and AAD / 128-bit tag, Count = 0.
    const key = await production.importEncryptionKey(bytes('b52c505a37d78eda5dd34f20c22540ea1b58963cf8e5bf8ffa85f9f2492505b4'));
    assert.equal(key.extractable, false);
    const encrypted = await aesGcmSuite.encrypt(key, bytes('516c33929df5a3284ff463d7'), new Uint8Array(), new Uint8Array());
    assert.equal(hex(encrypted), 'bdc1ac884d332457a1d2664f168c76f0');
    assert.equal(production.encryptionSuiteOf(key), 'A256GCM');
});

test('qualification cipher matches published XChaCha20-Poly1305 vector in draft-irtf-cfrg-xchacha-03 Appendix A.3.1', async () => {
    const plaintext = utf8("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
    const key = importQualificationKey(sequence(32, 0x80));
    const nonce = sequence(24, 0x40);
    const aad = bytes('50515253c0c1c2c3c4c5c6c7');
    const expected = bytes('bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb' +
        '731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b452' +
        '2f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff9' +
        '21f9664c97637da9768812f615c68b13b52ec0875924c1c7987947deafd8780acf49');
    assert.deepEqual(new Uint8Array(await qualificationSuite.encrypt(key, nonce, aad, plaintext)), expected);
    assert.deepEqual(new Uint8Array(await qualificationSuite.decrypt(key, nonce, aad, expected.buffer)), plaintext);
});

test('version 2 wire format interoperates both ways with independent libsodium and separately encoded AAD', async () => {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = importQualificationKey(raw);
    const aad = utf8(JSON.stringify(['Magic.IndexedDb/envelope', 2, 'XChaCha20-Poly1305',
        'https://vault.example.test', 'notes', 'owner', 'documents', ['collection', 7], 'title', 'generation-2']));
    const message = utf8(JSON.stringify(value));
    const envelope = await engine.encryptValue(value, key, keyId, context);
    assert.deepEqual(Object.keys(envelope).sort(), ['ciphertext', 'keyId', 'nonce', 'suite', 'version']);
    assert.equal(envelope.version, 2);
    assert.equal(envelope.suite, qualificationSuite.id);
    assert.equal(envelope.nonce.length, 24);
    assert.deepEqual(sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, new Uint8Array(envelope.ciphertext), aad, envelope.nonce, raw), message);
    const nonce = sodium.randombytes_buf(24);
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(message, aad, null, nonce, raw);
    assert.deepEqual(await engine.decryptValue({ ...envelope, nonce, ciphertext: ciphertext.buffer }, key, keyId, context), value);
});

test('production catalog rejects qualification keys and untrusted suite identifiers', async () => {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = importQualificationKey(raw);
    assert.throws(() => production.assertEncryptionKey(key), /supported encryption key/);
    assert.throws(() => engine.assertEncryptionKey({ suite: qualificationSuite.id }), /supported encryption key/);
    const aesKey = await production.importEncryptionKey(raw);
    const legacy = await production.encryptValue(value, aesKey, keyId, context);
    const alternate = await engine.encryptValue(value, key, keyId, context);
    assert.deepEqual(Object.keys(legacy).sort(), ['ciphertext', 'keyId', 'nonce', 'version']);
    assert.deepEqual(await engine.decryptValue(legacy, aesKey, keyId, context), value);
    for (const [envelope, candidateKey] of [
        [alternate, aesKey], [legacy, key], [{ ...legacy, suite: 'A256GCM' }, aesKey],
        [{ ...alternate, version: 1 }, key], [{ ...alternate, suite: 'A256GCM' }, key],
        [{ ...alternate, suite: './untrusted.js' }, key], [{ ...alternate, nonce: new Uint8Array(12) }, key],
        [{ ...alternate, future: 'unauthenticated extension' }, key], [{ ...alternate, suite: undefined }, key],
    ]) {
        await assert.rejects(engine.decryptValue(envelope, candidateKey, keyId, context), /Invalid or unsupported/);
    }
    await assert.rejects(engine.decryptValue(alternate, key, keyId, { ...context, primaryKey: ['other', 7] }), /authentication failed/);
});
