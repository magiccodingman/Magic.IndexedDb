# Provision a vault key through an authenticated provider

A vault encrypted with AES-256-GCM can receive its existing random 256-bit data key on another approved device without rewriting IndexedDB. A newly generated data key requires managed key rotation. Changing the record cipher requires a suite transition. Choose each operation according to the material that must be retired. [Managed rotation guide](managed-key-rotation.md)

ML-KEM establishes a shared secret. The delivery protocol must also authenticate its peers or messages and protect the data key. NSA's CNSA 2.0 algorithm guidance names ML-KEM-1024 for key establishment and AES-256 for bulk encryption. Algorithm selection alone establishes neither an NSS approval nor the security of an application's enrollment and recovery paths. [NSA suite and FAQ](https://www.nsa.gov/Resources/CNSA-Suite/) · [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) · [NIST SP 800-227](https://csrc.nist.gov/pubs/sp/800/227/final)

## Integrate a provider

Keep the existing typed queries and asynchronous key provider. The optional browser helper validates the output of **one application-selected authenticated adapter**. It is loaded only by that provider. The adapter can obtain a new delivery during explicit enrollment or reacquire a protected local receipt after sign-in. Ordinary operations need no network or post-quantum computation.

```javascript
import { acquireProvisionedKey } from
    './_content/Magic.IndexedDb/utilities/provisionedKey.js';

// The application module supplies enrollment state and its verified receiver.
export async function getVaultKey(databaseName, accountScope, keyId) {
    const enrollment = await currentAuthorizedEnrollment(databaseName, accountScope);
    return acquireProvisionedKey({ databaseName, accountScope, keyId }, {
        recipientId: enrollment.recipientFingerprint,
        issuerId: enrollment.approvedIssuerFingerprint,
        profile: enrollment.requiredVersionedDeliveryProfile
    }, expected => enrollment.acquireVerifiedDelivery(expected));
}
```

From the existing C# provider, pass the request's three strings to the application module's `getVaultKey` using `InvokeAsync<IJSObjectReference>`. Return `MagicEncryptionKey.FromBrowserKey(reference)`. The application owns and ultimately disposes the JS reference. The provider can resolve different generations during rotation. Configure the existing `IMagicEncryptionRotationKeyProvider` only when both generations genuinely remain reacquirable following restart.

The adapter returns `{ binding, key }` after verifying the protected delivery. Obtain `binding` from authenticated content or the authenticated, locally protected enrollment record. Copying the requested fields into the result defeats substitution checks. The helper compares the origin, logical database, account scope, key generation, issuer, recipient and versioned delivery profile exactly. It accepts a non-extractable AES-256-GCM browser key usable for encryption and decryption. This works with existing vault envelopes. A non-extractable handle limits exports after import. A software receiver that imports raw bytes still handles those bytes temporarily.

Keep physical vault incarnations distinct by never reusing the logical database/account/key-generation tuple. Applications that recreate a database or share logical names across devices must issue a new generation or independently bind the authenticated delivery to the intended incarnation. Pin issuer and recipient keys through a trusted enrollment or PKI procedure. Validate current authorization, revocation, key expiry, freshness and anti-replay policy **before returning**. A same-generation delivery replay is indistinguishable to the helper. Compare the authenticated profile against what the adapter actually negotiated or verified. An incoming profile label or an HTTPS response header proves neither.

| Result | Provider-side meaning |
| --- | --- |
| `MAGDB_PROVISIONING_UNAVAILABLE` | Missing adapter, unsupported secure context, or the verified receiver had no suitable enrollment/key. |
| `MAGDB_PROVISIONING_FAILED` | Adapter operation failed. Its exception contents are withheld. |
| `MAGDB_PROVISIONING_INVALID_CONTEXT` | Required local context or a policy identifier was empty. |
| `MAGDB_PROVISIONING_BINDING_MISMATCH` | Verified delivery belongs to another context, generation, endpoint identity or profile. |
| `MAGDB_PROVISIONING_INVALID_KEY` | Adapter returned raw bytes, an extractable key, a different cipher or strength, or insufficient key usages. |

An application requiring this profile must keep the vault locked when delivery fails. Its provider must not silently switch protocols. A caller cancelling its .NET wait can leave the underlying request active. Use the existing lock or deactivation operation to invalidate pending unlocks. The adapter owns cancellation, temporary material, device credentials and restart-safe local custody. Keeping a CryptoKey directly accessible to same-origin code with an offline profile can bypass an intended login gate. Backups, downgrade/rollback protection outside the vault, archived key exchanges, and device loss require an explicit application policy.

## Choose a delivery protocol

| Use | Qualification and deployment requirements |
| --- | --- |
| **Online enrollment through a controlled TLS endpoint** | TLS 1.3 group `SecP384r1MLKEM1024` combines P-384 ECDHE with ML-KEM-1024. Use an endpoint that enforces the exact group, rejects fallback, authenticates the requesting device and authorizes the actual vault/generation for that device. Browser fetch has no portable API to pin or inspect the negotiated TLS group. Validate every terminator and subsequent hop before using this path. Our independent test uses Go and OpenSSL with synthetic P-384 mutual certificates. It qualifies hybrid key exchange and classical certificate authentication. Post-quantum certificate authentication remains a separate deployment decision. [RFC 10024](https://www.rfc-editor.org/rfc/rfc10024.html) |
| **An authenticated package deliverable offline** | RFC 9980 specifies ML-KEM-1024 + X448 encryption and ML-DSA-87 + Ed448 signatures. One intended recipient and a pinned signer make the key-delivery boundary explicit. In qualification, signatures cover the vault/account/origin/generation and identity fields together with the data key. All recipients, including recovery recipients, must meet the required policy. Adding a classical-only alternative exposes the same data key. [RFC 9980](https://www.rfc-editor.org/rfc/rfc9980.html) |
| **Deployments already using CMS/PKI** | RFC 9936 defines ML-KEM recipients using standardized KDF, wrapping and algorithm identifiers. KEMRecipientInfo by itself cannot establish issuer identity. Select a reviewed signed key-package profile, validate the issuer chain, key usage and recipient binding, then independently qualify both endpoints. This is a documented alternative with no Magic CMS implementation or interoperability claim. [RFC 9936](https://www.rfc-editor.org/rfc/rfc9936.html) · [RFC 9629](https://www.rfc-editor.org/rfc/rfc9629.html) · [RFC 6032](https://www.rfc-editor.org/rfc/rfc6032.html) |

The hybrid constructions above already define how classical and post-quantum secrets are combined. Use the protocol implementation's KDF and wrapping functions. An application delivering a data key via a password or a hardware keystore should version the local wrapping key ID, KDF and its parameters, wrapping algorithm, and enrollment policy independently of the data key ID and stored record suite. A different wrapping key or recovery credential for the same data key leaves record ciphertext unchanged. An attacker who already acquired the old data key retains access to archived data. [NIST KEM recommendations](https://csrc.nist.gov/pubs/sp/800/227/final)

## What has been exercised

The portable qualification uses all 202 cases in the digest-pinned Wycheproof ML-KEM-1024 decapsulation file. The TLS loopback test requires seven positive and negative outcomes across Go crypto/tls and Node's OpenSSL. Checks include classical-only negotiation, a different hybrid group, untrusted server, missing credentials, unauthorized certificate, and wrong generation.

The browser fixture reads RFC 9980 Appendix A.4's signed encrypted message using the test-only rPGP WASM build. A separate Go implementation issues a fresh, signed and encrypted data-key delivery to the RFC's public test recipient. Browser tests verify the sender, decrypt and import the delivered data key as non-extractable, open an independently generated authenticated ciphertext, reject a valid older-generation delivery, and reject substitution and downgrade cases. A separate enrollment fixture pins the issuer verification key. A second signer asserting the same identities fails signature verification. With networking disabled, the receiver can reacquire the same key from its encrypted IndexedDB receipt. The test page has a fixed synthetic origin; its mocked asset routes provide no TLS evidence. The TLS test uses a real loopback handshake.

These checks exercise protocol interoperability. The test keys in the RFC are public. The WASM receiver and independent test issuer are excluded from the library and CLI packages. In particular, the receiver's `cx448` 0.1.1 dependency explicitly disclaims an independent review or audit. Shipping it as a default production provider requires a reviewed implementation of the chosen parameter set, reviewed provenance and dependencies, bounded hostile-input handling, trusted provisioning/enrollment and rollback-resistant offline recipient-key custody. Browser-native ML-KEM is optional and insufficient on its own to process authenticated messages. Requalify selected implementations, custody, trust-anchor updates, backup/restore, and the actual browser/device combinations before enabling production enrollment. [Qualification sources and commands](../../tests/provisioning/README.md) · [cx448 provenance and audit status](https://github.com/dignifiedquire/cx448/blob/58785c9ea154f646d03ccec4185f0a1ffa1c67e5/README.md) · [Web Crypto modern algorithms](https://wicg.github.io/webcrypto-modern-algos/)
