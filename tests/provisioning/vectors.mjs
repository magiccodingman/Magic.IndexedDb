// Exercise the complete, immutable Wycheproof FIPS 203 decapsulation file.
// Accept a local copy in disconnected environments. Check its digest either way.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const source = 'https://raw.githubusercontent.com/C2SP/wycheproof/c0cfeee0654850a5f407628a00381e6e685227cd/testvectors_v1/mlkem_1024_test.json';
const hash = '17c5b764d78c05522f1980fcb41d82add573f11de5d13004ae0b83bf46d9c43a';
const bytes = process.argv[2] ? await readFile(process.argv[2]) : await (async () => {
    const response = await fetch(source);
    assert.ok(response.ok);
    return Buffer.from(await response.arrayBuffer());
})();
assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
const vectors = JSON.parse(bytes);
let count = 0;
for (const group of vectors.testGroups) {
    for (const vector of group.tests) {
        const decapsulate = async () => {
            const key = await crypto.subtle.importKey('raw-seed', Buffer.from(vector.seed, 'hex'),
                'ML-KEM-1024', false, ['decapsulateBits']);
            return Buffer.from(await crypto.subtle.decapsulateBits('ML-KEM-1024', key, Buffer.from(vector.c, 'hex')));
        };
        if (vector.result === 'valid') {
            assert.deepEqual(await decapsulate(), Buffer.from(vector.K, 'hex'), 'tcId ' + vector.tcId);
        } else {
            assert.equal(vector.result, 'invalid');
            await assert.rejects(decapsulate, error => ['DataError', 'OperationError'].includes(error.name), 'tcId ' + vector.tcId);
        }
        count++;
    }
}
assert.equal(count, 202);
console.log(JSON.stringify({ expected: 202, passed: count, source, sha256: hash, node: process.version, openssl: process.versions.openssl }));
