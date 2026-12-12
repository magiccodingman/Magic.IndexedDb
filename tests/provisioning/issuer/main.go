// Emit a signed and encrypted synthetic delivery for the RFC's public test
// recipient. The fresh issuer private key and data key never leave this process
// in plaintext. The OpenPGP implementation is independent of the WASM receiver.
package main

import (
	"bytes"
	"crypto"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"

	"github.com/ProtonMail/go-crypto/openpgp/armor"
	"github.com/ProtonMail/go-crypto/openpgp/packet"
	pgp "github.com/ProtonMail/go-crypto/openpgp/v2"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	recipients, err := pgp.ReadArmoredKeyRing(os.Stdin)
	check(err)
	if len(recipients) != 1 || len(recipients[0].Subkeys) != 1 ||
		recipients[0].Subkeys[0].PublicKey.PubKeyAlgo != packet.PubKeyAlgoMlkem1024X448 {
		panic("unexpected test recipient")
	}
	config := &packet.Config{V6Keys: true, Algorithm: packet.PubKeyAlgoMldsa87Ed448, DefaultCipher: packet.CipherAES256,
		DefaultHash: crypto.SHA512, AEADConfig: &packet.AEADConfig{DefaultMode: packet.AEADModeOCB}}
	issuer, err := pgp.NewEntity("Fixture Issuer", "", "fixture@example.invalid", config)
	check(err)
	var public bytes.Buffer
	check(issuer.Serialize(&public))
	k := make([]byte, 32)
	_, err = rand.Read(k)
	check(err)
	binding := map[string]string{"origin": "https://fixture.example", "databaseName": "documents", "accountScope": "account-a",
		"keyId": "generation-2", "recipientId": hex.EncodeToString(recipients[0].PrimaryKey.Fingerprint),
		"issuerId": hex.EncodeToString(issuer.PrimaryKey.Fingerprint), "profile": "rfc9980-1024-87-v1"}
	content, err := json.Marshal(struct {
		Binding map[string]string
		DataKey []byte
	}{binding, k})
	check(err)
	// A distinct, valid signer will assert exactly the approved issuer's identity
	// in the signed body. Only the application's pinned verification key can
	// distinguish the forged enrollment.
	unapproved, err := pgp.NewEntity("Other Issuer", "", "other@example.invalid", config)
	check(err)
	sign := func(sender *pgp.Entity) string {
		var message bytes.Buffer
		armored, err := armor.Encode(&message, "PGP MESSAGE", nil)
		check(err)
		envelope, err := pgp.Encrypt(armored, recipients, nil, []*pgp.Entity{sender}, nil, config)
		check(err)
		_, err = envelope.Write(content)
		check(err)
		check(envelope.Close())
		check(armored.Close())
		return message.String()
	}
	// Enrollment is provisioned to the test runner separately. Neither
	// verification keys nor expected identities come from the delivery route.
	enrollment, err := json.Marshal(map[string]any{
		"issuer": public.Bytes(), "issuerId": binding["issuerId"], "recipientId": binding["recipientId"],
	})
	check(err)
	check(os.WriteFile(os.Args[1], enrollment, 0600))
	// A fixed-answer encryption challenge proves the browser received the
	// intended random secret while keeping the browser key non-extractable.
	// This fixture uses its key for this one challenge only.
	block, err := aes.NewCipher(k)
	check(err)
	aead, err := cipher.NewGCM(block)
	check(err)
	nonce := make([]byte, aead.NonceSize())
	_, err = rand.Read(nonce)
	check(err)
	challenge := aead.Seal(nil, nonce, []byte("qualified data key"), nil)
	check(json.NewEncoder(os.Stdout).Encode(map[string]any{
		"message": sign(issuer), "otherSigned": sign(unapproved), "nonce": nonce, "challenge": challenge,
	}))
}
