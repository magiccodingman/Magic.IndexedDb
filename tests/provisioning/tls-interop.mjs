// A loopback-only TLS fixture restricted to one RFC 10024 group. The operating
// system OpenSSL CLI only issues ephemeral test certificates. Node's linked
// OpenSSL performs the TLS handshake; Go uses its independent implementation.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const run = promisify(execFile);
const dir = await mkdtemp(path.join(tmpdir(), 'magic-provisioning-'));
const read = name => readFile(path.join(dir, name));
const openssl = (...args) => run('openssl', args, { cwd: dir });
let server;
try {
    await openssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-384','-nodes','-days','1',
        '-subj','/CN=Fixture issuer','-addext','basicConstraints=critical,CA:TRUE','-keyout','ca.key','-out','ca.crt');
    for (const name of ['server', 'recipient', 'other']) {
        await openssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-384','-nodes',
            '-subj','/CN='+name,'-keyout',name+'.key','-out',name+'.csr');
        const usage = name === 'server' ? 'serverAuth\nsubjectAltName=IP:127.0.0.1' : 'clientAuth';
        await writeFile(path.join(dir,'extensions'), 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage='+usage+'\n');
        await openssl('x509','-req','-days','1','-in',name+'.csr','-CA','ca.crt','-CAkey','ca.key',
            '-CAcreateserial','-extfile','extensions','-out',name+'.crt');
    }
    const recipient = new X509Certificate(await read('recipient.crt')).fingerprint256;
    const dataKey = randomBytes(32);
    let releases = 0;
    server = createServer({
        ca: await read('ca.crt'), cert: await read('server.crt'), key: await read('server.key'),
        minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: 'SecP384r1MLKEM1024',
        ciphers: 'TLS_AES_256_GCM_SHA384', requestCert: true, rejectUnauthorized: true
    }, (req, res) => {
        if (!req.socket.authorized || req.socket.getPeerCertificate().fingerprint256 !== recipient ||
            req.url !== '/fixture/vault/account-1/generation-1') {
            res.writeHead(403).end();
            return;
        }
        releases++;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).end(dataKey);
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const client = path.join(import.meta.dirname, 'interop-client.go');
    const endpoint = 'https://127.0.0.1:'+server.address().port;
    const { stdout } = await run('go', ['run', client, dir, endpoint, createHash('sha256').update(dataKey).digest('hex')]);
    assert.equal(releases, 1);
    console.log(stdout.trim(), 'Node', process.version, 'OpenSSL', process.versions.openssl);
} finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
}
