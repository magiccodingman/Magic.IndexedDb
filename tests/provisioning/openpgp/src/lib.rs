// Reads the fixed qualification profile, including the normative RFC 9980 A.4
// vectors. All callers are synthetic fixtures. The actual application chooses
// its trust anchors, enrollment, key custody, replay and expiration policies.
use pgp::{
    composed::{Deserializable, Edata, Esk, Message, SignedPublicKey, SignedSecretKey},
    crypto::{public_key::PublicKeyAlgorithm, sym::SymmetricKeyAlgorithm},
    packet::{ProtectedDataConfig, SignatureVersion, SymEncryptedProtectedDataConfig},
    types::{KeyDetails, Password, PkeskVersion},
};
use std::io::Read;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn verify_fixture(secret: &[u8], issuer: &[u8], message: &[u8]) -> Result<Vec<u8>, JsError> {
    let unsupported = || JsError::new("Unsupported provisioning fixture profile");
    if [secret, issuer, message]
        .iter()
        .any(|b| b.len() > 128 * 1024)
    {
        return Err(unsupported());
    }
    let (recipient, _) = SignedSecretKey::from_reader_single(secret)?;
    recipient.verify_bindings()?;
    let (sender, _) = SignedPublicKey::from_reader_single(issuer)?;
    sender.verify_bindings()?;
    if sender.primary_key.algorithm() != PublicKeyAlgorithm::MlDsa87Ed448 {
        return Err(unsupported());
    }
    let (encoded, _) = Message::from_armor(message)?;
    let Message::Encrypted {
        esk,
        edata: Edata::SymEncryptedProtectedData { reader },
        ..
    } = &encoded
    else {
        return Err(unsupported());
    };
    let [Esk::PublicKeyEncryptedSessionKey(encrypted)] = esk.as_slice() else {
        return Err(unsupported());
    };
    if encrypted.version() != PkeskVersion::V6
        || encrypted.algorithm()? != PublicKeyAlgorithm::MlKem1024X448
        || !matches!(
            reader.config(),
            ProtectedDataConfig::Seipd(SymEncryptedProtectedDataConfig::V2 {
                sym_alg: SymmetricKeyAlgorithm::AES256,
                ..
            })
        )
    {
        return Err(unsupported());
    }
    let mut decoded = encoded.decrypt(&Password::empty(), &recipient)?;
    let mut payload = Vec::new();
    (&mut decoded).take(4097).read_to_end(&mut payload)?;
    if payload.len() > 4096 {
        return Err(unsupported());
    }
    let signature = decoded.verify(&sender.primary_key)?;
    if signature.version() != SignatureVersion::V6
        || signature.config().map(|c| c.pub_alg) != Some(PublicKeyAlgorithm::MlDsa87Ed448)
    {
        return Err(unsupported());
    }
    Ok(payload)
}
