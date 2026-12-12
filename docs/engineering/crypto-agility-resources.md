# Cryptographic agility resource measurements

## Ordinary CRUD

The local run used Linux x86-64, Headless Chromium 151.0.7922.34, a single origin, and fresh IndexedDB databases. It interleaved plaintext, the released 4.2.0 envelope, and the candidate catalog with its ordinary unmetered AES key. The public runtime archive SHA-256 was `e9656caa4274e3a5a3b671574edd8955a79c94626965d4bf3b783db68667db5b`. Each mode had one warm-up and 12 timed samples. Order rotated on every round. Rows contained one 256-character string. Reads checked the decrypted value; the indexed query and scan also checked row counts. Figures are per-workload median milliseconds.

| Workload | Plaintext | Released AES-GCM | Candidate AES-GCM |
| --- | ---: | ---: | ---: |
| 100 individual writes | 81.45 | 89.15 | 91.85 |
| 1,000 batched writes | 147.50 | 184.20 | 166.60 |
| 100 individual reads | 39.45 | 58.40 | 50.85 |
| Indexed read of 100 rows | 1.95 | 3.75 | 3.65 |
| Scan of 1,000 rows | 13.95 | 34.15 | 27.70 |

The largest increase in this sample was 2.70 ms across 100 individual writes. Run-to-run variance makes these observations unsuitable as a latency guarantee. These operations use local symmetric encryption only.

## Browser memory and storage

The Chromium probe took five independent fresh-context measurements per case. It generated deterministic ASCII data and checked every read. Values below are medians in bytes. Heap and backing storage are CDP `Runtime.getHeapUsage` deltas after garbage collection, from a populated vault to holding all raw rows plus all decoded values in memory. The plaintext case reuses the raw string reference. The encrypted cases retain ciphertext as well as the decoded strings. The storage column is Chromium's `navigator.storage.estimate().usageDetails.indexedDB` change from an empty database to a populated one.

| Rows × characters | Storage policy | Retained JS heap | Retained backing storage | Estimated IndexedDB usage |
| --- | --- | ---: | ---: | ---: |
| 1,000 × 256 | Plaintext | 311,412 | 8 | 345,184 |
| 1,000 × 256 | AES-256-GCM | 539,928 | 291,969 | 391,901 |
| 1,000 × 256 | Qualification XChaCha20-Poly1305 | 603,528 | 303,969 | 406,442 |
| 64 × 65,536 | Plaintext | 4,204,856 | 8 | 4,211,796 |
| 64 × 65,536 | AES-256-GCM | 4,226,032 | 4,294,387 | 4,315,391 |
| 64 × 65,536 | Qualification XChaCha20-Poly1305 | 4,242,068 | 4,295,155 | 4,317,887 |

Browser-process RSS, peak memory during encryption, and physical disk allocation require different instrumentation. These figures apply to Chromium. No Firefox or WebKit CDP equivalent was assumed.

## Reproduce

Build `E2eTest` in Release or set `MAGIC_BENCHMARK_DRIVER` to the Playwright package's `index.mjs` from the migration browser driver. Install its Chromium browser and restore the fixture-only dependencies. Pass the extracted public package's `staticwebassets/utilities` directory as the argument to the CRUD benchmark. The Chromium released-upgrade CI job uploads both raw JSON reports with its evidence.

```sh
npm ci --prefix tests/migrations/crypto-agility --ignore-scripts
node E2eTest/benchmarks/encryption-envelope.mjs "$RELEASED_UTILITIES"
node E2eTest/benchmarks/encryption-memory.mjs
```

## Independent lifecycle checks

An independent source review at `5712d6818895bd1ee1a3479af572907dbfcbf6b9` traced each rotation checkpoint to its two authenticated journal seals, the current policy fence and the transactional comparisons of expected metadata and prior record values. The reviewed changes reject unknown top-level journal fields and unknown version-2 envelope fields. The final scan uses the target key alone. The target-only qualification deployment omits the retired AES module and asserts that the fresh browser page made zero attempts to fetch it. The AES-only reverse deployment excludes the alternate implementation. The focused envelope, journal and record tests passed 16/16.

Review of the offline provisioning fixture led to separating trusted enrollment material from the delivery object. The receiver now uses the independently supplied signer key when a second valid signer sends the same claimed issuer, identities and data. Independently rerunning the browser fixture on the revision above passed 26/26 on each of Chromium 151.0.7922.34, Firefox 153.0 and Linux WebKit 26.5. Each engine authenticated the RFC 9980 message, rejected the alternate signer and reopened the retained encrypted receipt after disconnect. Each reported unavailable native ML-KEM operations and used the pinned qualification WASM for OpenPGP. These runs exercise application-selected trust anchors. Deployment-specific identity, custody and snapshot freshness require separate evidence.

## Managed vault operations and transitions

A separate local run executed all 149 native migration scenarios on each of chromium 151.0.7922.34, firefox 153.0, webkit 26.5, using Linux x86-64, Node 26.7.0, the installed CLI fixture and the pinned v1 compatibility engine. All 447 passed with zero failures and skips. The source archive was `f8ecf892d07c91649a29d3d686acbb71757cfcfe`. These figures are one observation per workload under shared workstation load. The multi-sample comparison above provides the ordinary AES regression measurement.

The managed vault contained 32 whole-record-encrypted rows of 16,384 ASCII characters. Each CRUD column is elapsed milliseconds for 32 sequential operations. Unlock includes authentication of the ready registration. Reads checked every private field.

| Engine | Suite | Unlock | Create | Read | Update | Delete |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| chromium | A256GCM | 30 | 106 | 136 | 144 | 64 |
| chromium | XChaCha20-Poly1305 | 14 | 100 | 104 | 123 | 80 |
| firefox | A256GCM | 22 | 98 | 280 | 198 | 103 |
| firefox | XChaCha20-Poly1305 | 69 | 135 | 200 | 152 | 209 |
| webkit | A256GCM | 24 | 84 | 168 | 120 | 50 |
| webkit | XChaCha20-Poly1305 | 13 | 63 | 138 | 88 | 63 |

Exclusive rotation used native batches of eight. Each transition converted and verified 32 application rows. Verification timing includes atomic finalization and target-only reauthorization. Phases and totals are rounded independently, in milliseconds.

| Engine | Source → target | Admission | Conversion | Verify and finalize | Total |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | A256GCM → XChaCha20-Poly1305 | 17 | 98 | 47 | 162 |
| chromium | XChaCha20-Poly1305 → A256GCM | 5 | 88 | 102 | 195 |
| chromium | A256GCM → A256GCM | 10 | 77 | 73 | 161 |
| firefox | A256GCM → XChaCha20-Poly1305 | 19 | 208 | 155 | 382 |
| firefox | XChaCha20-Poly1305 → A256GCM | 89 | 112 | 153 | 354 |
| firefox | A256GCM → A256GCM | 22 | 128 | 119 | 269 |
| webkit | A256GCM → XChaCha20-Poly1305 | 10 | 47 | 42 | 99 |
| webkit | XChaCha20-Poly1305 → A256GCM | 10 | 77 | 48 | 135 |
| webkit | A256GCM → A256GCM | 5 | 32 | 37 | 74 |

For both suites, 525,120 private JSON bytes produced 525,632 ciphertext-and-tag bytes across the updated rows. The 32 AES envelopes also contained 384 nonce bytes. The alternate envelopes contained 768 nonce bytes and 576 ASCII bytes of explicit suite IDs. Index pages, structured-clone metadata, key IDs and filesystem overhead are outside those byte counts. Run `tests/migrations/run.mjs` with the CLI fixture and inspect the `metrics` field of the managed suite measurement in its JSON report.
