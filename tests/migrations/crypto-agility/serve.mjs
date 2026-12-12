import { readFile } from 'node:fs/promises';

// This static qualification deployment supplies a different build-time catalog.
// Its two variants share the exact provider module (and realm-local handles).
const assets = new Set([
    'qualification-cipher.mjs',
    ...['chacha', '_arx', '_poly1305', 'utils'].map(name => `node_modules/@noble/ciphers/${name}.js`),
]);

export function qualificationCatalog(cipherModule, aesModule) {
    const imports = [`import { qualificationSuite } from ${JSON.stringify(cipherModule)};`];
    if (aesModule) imports.push(`import { aesGcmSuite } from ${JSON.stringify(aesModule)};`);
    const entries = aesModule ? 'aesGcmSuite, qualificationSuite' : 'qualificationSuite';
    return [...imports, `export const encryptionSuites = Object.freeze([${entries}]);`].join('\n');
}

export async function serveQualificationAsset(pathname, response, { engineBase = '/agility/engine', targetOnly = false } = {}) {
    let body;
    if (pathname === engineBase + '/utilities/encryptionSuiteCatalog.js') {
        body = qualificationCatalog('/qualification/qualification-cipher.mjs', targetOnly ? null : './aesGcmSuite.js');
    } else if (pathname.startsWith('/qualification/') && assets.has(pathname.slice('/qualification/'.length))) {
        body = await readFile(new URL(pathname.slice('/qualification/'.length), import.meta.url));
    } else {
        return false;
    }
    response.setHeader('Content-Type', 'text/javascript');
    response.end(body);
    return true;
}
