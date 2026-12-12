#!/usr/bin/env bash
set -euo pipefail
output=$1
mkdir -p "$output"
archive="$output/Magic.IndexedDb.4.2.0.nupkg"
curl --fail --silent --show-error --location --retry 3 \
    https://api.nuget.org/v3-flatcontainer/magic.indexeddb/4.2.0/magic.indexeddb.4.2.0.nupkg \
    --output "$archive"
# Hash of the repository-signed archive independently restored at release.
echo "e9656caa4274e3a5a3b671574edd8955a79c94626965d4bf3b783db68667db5b  $archive" | sha256sum --check
unzip -qo "$archive" 'staticwebassets/*' -d "$output"
