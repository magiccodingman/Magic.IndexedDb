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
