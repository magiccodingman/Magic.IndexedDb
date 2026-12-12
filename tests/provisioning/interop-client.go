// Qualification-only peer. Its TLS and ML-KEM implementations are independent
// of the Node/OpenSSL server. All certificates and key bytes are synthetic.
package main

import (
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

func main() {
	dir, endpoint, keyHash := os.Args[1], os.Args[2], os.Args[3]
	read := func(name string) []byte {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			panic(err)
		}
		return b
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(read("ca.crt")) {
		panic("missing test issuer")
	}
	cert := func(name string) tls.Certificate {
		c, err := tls.X509KeyPair(read(name+".crt"), read(name+".key"))
		if err != nil {
			panic(err)
		}
		return c
	}
	base := &tls.Config{MinVersion: tls.VersionTLS13, MaxVersion: tls.VersionTLS13, RootCAs: roots,
		Certificates: []tls.Certificate{cert("recipient")}, CurvePreferences: []tls.CurveID{tls.SecP384r1MLKEM1024}}
	const route = "/fixture/vault/account-1/generation-1"
	attempts := 0
	for _, scenario := range []string{"deliver", "classical-only", "wrong-group", "other-recipient", "no-credential", "untrusted-server", "wrong-generation"} {
		cfg, path := base.Clone(), route
		switch scenario {
		case "classical-only":
			cfg.CurvePreferences = []tls.CurveID{tls.CurveP384}
		case "wrong-group":
			cfg.CurvePreferences = []tls.CurveID{tls.X25519MLKEM768}
		case "other-recipient":
			cfg.Certificates = []tls.Certificate{cert("other")}
		case "no-credential":
			cfg.Certificates = nil
		case "untrusted-server":
			cfg.RootCAs = x509.NewCertPool()
		case "wrong-generation":
			path += "-wrong"
		}
		transport := &http.Transport{TLSClientConfig: cfg, DisableKeepAlives: true}
		client := &http.Client{Transport: transport, Timeout: 10 * time.Second}
		start := time.Now()
		r, err := client.Get(endpoint + path)
		elapsed := time.Since(start)
		switch scenario {
		case "deliver", "other-recipient", "wrong-generation":
			if err != nil {
				panic(err)
			}
			if r.TLS.Version != tls.VersionTLS13 || r.TLS.CurveID != tls.SecP384r1MLKEM1024 || r.TLS.CipherSuite != tls.TLS_AES_256_GCM_SHA384 || len(r.TLS.VerifiedChains) == 0 {
				panic("unqualified negotiated channel")
			}
			data, err := io.ReadAll(io.LimitReader(r.Body, 1024))
			r.Body.Close()
			if err != nil {
				panic(err)
			}
			if scenario == "deliver" {
				hash := sha256.Sum256(data)
				if r.StatusCode != 200 || len(data) != 32 || hex.EncodeToString(hash[:]) != keyHash {
					panic("wrong data key")
				}
				fmt.Printf("TLS group=%s cipher=%s fresh local provisioning=%s\n", r.TLS.CurveID, tls.CipherSuiteName(r.TLS.CipherSuite), elapsed)
			} else if r.StatusCode != 403 || len(data) != 0 {
				panic("unexpected key release")
			}
		default:
			if err == nil {
				r.Body.Close()
				panic("unexpected successful TLS handshake: " + scenario)
			}
		}
		transport.CloseIdleConnections()
		attempts++
	}
	fmt.Printf("Go %s, interop scenarios %d/7 passed\n", runtime.Version(), attempts)
}
