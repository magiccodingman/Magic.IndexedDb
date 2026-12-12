"""Check the exact packed browser distribution against the reviewed source tree."""
from pathlib import Path
import sys
from zipfile import ZipFile

root = Path(__file__).resolve().parents[2] / "Magic.IndexedDb" / "wwwroot"
sources = {
    "staticwebassets/" + file.relative_to(root).as_posix(): file
    for file in root.rglob("*") if file.is_file()
}
with ZipFile(sys.argv[1]) as package:
    assets = [entry for entry in package.namelist() if entry.startswith("staticwebassets/")]
    if len(set(assets)) != len(assets) or set(assets) != sources.keys():
        raise SystemExit(f"Runtime asset mismatch: {sorted(set(assets) ^ sources.keys())} or duplicate entries")
    for entry, source in sources.items():
        if package.read(entry) != source.read_bytes():
            raise SystemExit(f"Packed browser asset differs from its source: {entry}")
    print(f"Validated {len(assets)} production browser assets byte-for-byte.")
