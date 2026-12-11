// The RFC test keys are intentionally public. Load from the normative publication
// and pin the exact bytes. Nothing from this fixture belongs in a consumer app.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function openPgpVectors(localRfc) {
    const source = 'https://www.rfc-editor.org/rfc/rfc9980.txt';
    const bytes = localRfc ? await readFile(localRfc) : await (async () => {
        const response = await fetch(source);
        assert.ok(response.ok);
        return Buffer.from(await response.arrayBuffer());
    })();
    assert.equal(createHash('sha256').update(bytes).digest('hex'),
        '3d2b30bdaecaf28bfde85545bd24e661a97f1e7b371a963778d4314a678c93ac');
    const rfc = bytes.toString('utf8');
    function object(section, type) {
        const start = rfc.indexOf('\n' + section + '  ');
        assert.ok(start >= 0, section);
        const text = rfc.slice(start).split('\n').map(line => line.trimStart()).join('\n');
        const begin = '-----BEGIN PGP ' + type + '-----';
        const end = '-----END PGP ' + type + '-----';
        const i = text.indexOf(begin), j = text.indexOf(end);
        assert.ok(i > 0 && j > i, type);
        return text.slice(i, j + end.length) + '\n';
    }
    return {
        secret: object('A.4.1.', 'PRIVATE KEY BLOCK'),
        issuer: object('A.4.2.', 'PUBLIC KEY BLOCK'),
        message: object('A.4.3.', 'MESSAGE'),
        lowerProfile: object('A.3.3.', 'MESSAGE'),
        otherSecret: object('A.3.1.', 'PRIVATE KEY BLOCK'),
        otherIssuer: object('A.3.2.', 'PUBLIC KEY BLOCK')
    };
}
