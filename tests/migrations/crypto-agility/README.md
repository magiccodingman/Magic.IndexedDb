# Cipher qualification

Production ships the frozen catalog in `Magic.IndexedDb/wwwroot/utilities/encryptionSuiteCatalog.js`. It includes only AES-256-GCM. The test server serves an alternate catalog at `/agility/engine/` and a catalog containing only the successor at `/target-only/engine/`. The latter never imports the AES implementation. Both fixtures use the production envelope, storage, and rotation modules verbatim. Installing these npm dependencies affects only the qualification harness.

```sh
npm ci --prefix tests/migrations/crypto-agility --ignore-scripts
node --test tests/migrations/crypto-agility/envelope.test.mjs
```

The second suite uses a stream cipher and a polynomial authenticator independent of AES-GCM. The test provider copies key material into JavaScript memory under a realm-local opaque handle. This imitates provider lifetime for integration testing. A production non-exportable key has stronger protection. The implementation comes from integrity-pinned `@noble/ciphers`; its independent interoperability peer is libsodium. XChaCha20-Poly1305 uses a 192-bit random nonce. The XChaCha specification is an expired Internet-Draft. Its use here demonstrates cipher transitions without adding a production algorithm. [Specification and test vector](https://datatracker.ietf.org/doc/html/draft-irtf-cfrg-xchacha-03#appendix-A.3.1) · [libsodium construction](https://doc.libsodium.org/secret-key_cryptography/aead/chacha20-poly1305/xchacha20-poly1305_construction)

The v1 AES case uses NIST GCMVS `gcmEncryptExtIV256.rsp` with Keylen 256, IVlen 96, PTlen 0, AADlen 0, Taglen 128 and Count 0. The v2 case compares the published ciphertext and tag, then exercises both directions against independently encoded associated data and libsodium. The negative cases reject an unsupported capability, a substituted or missing suite, a changed version, a changed storage location, and an invalid nonce length. [NIST test vectors](https://csrc.nist.gov/Projects/cryptographic-algorithm-validation-program/cavp-testing-block-cipher-modes) · [GCMVS vector mirror](https://github.com/pyca/cryptography/blob/main/vectors/cryptography_vectors/ciphers/AES/GCM/gcmEncryptExtIV256.rsp)
