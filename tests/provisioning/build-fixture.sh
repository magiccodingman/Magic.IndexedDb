#!/usr/bin/env bash
# Build the test-only OpenPGP verifier, issue one synthetic delivery, and keep
# third-party license texts with the distributable qualification artifact.
set -euo pipefail
fixture="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$1"
out="$(cd "$1" && pwd)"
cd "$fixture/openpgp"
cargo build --locked --target wasm32-unknown-unknown --release
wasm-bindgen --target web --out-dir "$out" target/wasm32-unknown-unknown/release/magic_provisioning_vector_qualification.wasm

cargo metadata --locked --format-version=1 | python3 -c '
import json, pathlib, shutil, sys
out = pathlib.Path(sys.argv[1]) / "licenses"
packages = json.load(sys.stdin)["packages"]
for package in packages:
    if package["source"] is None:
        continue
    root = pathlib.Path(package["manifest_path"]).parent
    dest = out / (package["name"] + "-" + package["version"])
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "package.txt").write_text((package.get("license") or "") + "\n" + (package.get("repository") or "") + "\n")
    for source in root.iterdir():
        if source.name.lower().startswith(("license", "licence", "copying", "notice", "copyright")):
            if source.is_file():
                shutil.copy2(source, dest)
            elif source.is_dir():
                shutil.copytree(source, dest / source.name, dirs_exist_ok=True)
    # cx448 declares BSD-3-Clause in its manifest. Its published crate retains
    # copyright lines in two source files but omits a standalone license file.
    # Include both original notices and the BSD-3-Clause conditions/disclaimer.
    if package["name"] == "cx448":
        for name in ["README.md", "Cargo.toml.orig", "src/curve/montgomery.rs", "src/macros.rs"]:
            shutil.copy2(root / name, dest / pathlib.Path(name).name)
        dalek = next(p for p in packages if p["name"] == "curve25519-dalek")
        text = (pathlib.Path(dalek["manifest_path"]).parent / "LICENSE").read_text()
        (dest / "BSD-3-Clause.txt").write_text(text[text.index("Redistribution and use"):])
    if len(list(dest.iterdir())) < 2:
        raise ValueError("Unresolved license notice for " + package["name"])
' "$out"
cp "$fixture/../../LICENSE.txt" "$out/LICENSE.txt"
cd "$fixture"
curl --fail --silent --show-error --location https://www.rfc-editor.org/rfc/rfc9980.txt -o "$out/rfc9980.txt"
# openPgpVectors verifies the RFC digest before returning its public test key.
node --input-type=module -e 'import {openPgpVectors} from "./openpgp-vectors.mjs"; process.stdout.write((await openPgpVectors(process.argv[1])).issuer)' "$out/rfc9980.txt" |
    (cd issuer && go run -mod=readonly . "$out/enrollment.json") > "$out/delivery.json"
