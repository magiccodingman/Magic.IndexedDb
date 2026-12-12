# Key-provisioning qualification

The only packaged source in this fixture's execution path is the browser provider boundary in `Magic.IndexedDb/wwwroot/utilities/provisionedKey.js`. Go, Rust, test vectors, test keys and the WASM executable stay in qualification. The underlying standards and deployment limitations are in the [provider guide](../../docs/guides/post-quantum-provisioning.md).

Run from the repository root with Node 26.7.0, Go 1.27.5, OpenSSL CLI, Rust 1.98.0 with target `wasm32-unknown-unknown`, wasm-bindgen CLI 0.2.100, curl and Python 3. Restore the repository's pinned Microsoft.Playwright (1.62.0) as in migration CI. The workflow pins the fixture tooling and builds the transferable browser fixture once.

```sh
node tests/provisioning/vectors.mjs
node tests/provisioning/tls-interop.mjs
bash tests/provisioning/build-fixture.sh artifacts/provisioning-vector-wasm
node tests/provisioning/browser.mjs chromium \
  tests/migrations/BrowserDriver/bin/Release/net11.0/.playwright/package/index.mjs \
  artifacts/provisioning-vector-wasm artifacts/provisioning-vector-wasm/rfc9980.txt
```

Repeat the browser command for Firefox, Linux WebKit and macOS WebKit. The full browser gate requires 26 cases per engine (17 adapter contracts and nine authenticated delivery cases). A two-argument browser invocation exercises just the 17 adapter checks. Native ML-KEM Web Crypto support is recorded separately. An unavailable native implementation must never cause a downgrade. The test-only WASM fixture must run regardless of native support.

`vectors.mjs` checks all 202 Wycheproof ML-KEM-1024 decapsulation cases against their expected secret or rejection, including invalid lengths and malleable ciphertexts. Give it a local copy as its first argument when running offline. SHA-256 is checked before parsing. `tls-interop.mjs` generates temporary P-384 certificate credentials and a synthetic AES key, then requires seven TLS 1.3 handshake/authorization outcomes and exactly one key release. `openpgp-vectors.mjs` validates the entire RFC text digest before extracting RFC 9980 vectors. `issuer/main.go` generates a distinct signing identity using ProtonMail/go-crypto and sends a synthetic 256-bit data key through a signed RFC 9980 message. The browser imports that key and verifies an independent AES-GCM challenge. The receipt is bound to the test origin, account, database, generation and both endpoint identities. The receiver pins a separate local enrollment artifact. A second issuer signs the same receipt body, including the approved issuer ID, and is rejected. The valid encrypted receipt is saved to IndexedDB, then reacquired with networking disabled. Same-generation replay remains an application policy.

Per-browser JSON includes the engine version, native capability and separate timings for the first A.4 receiver operation after instantiation, independent delivery verification/import and offline receipt reacquisition. This includes both test-key binding checks, decryption and signature verification. Local latency includes browser scheduling and is sensitive to WASM tiering. The loopback time covers the first authenticated handshake and HTTP response. These are separate from CRUD or whole-vault rotation. They measure a test profile and do not establish hardware security, a production latency guarantee, or end-to-end protection for an application's deployment.

The published RFC and Wycheproof files are fetched from their original publishers, with full-file digest checks. The Rust and Go dependency graphs are locked in `Cargo.lock` and `go.sum`. The fixture artifact includes the RFC and notices for compiled Rust dependencies. The RFC's test recipient private key is public by design. Never use it for real enrollment.
