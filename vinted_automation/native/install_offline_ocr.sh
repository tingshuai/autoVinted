#!/bin/sh
# Recreate the tested offline OCR environment on the project's Intel Mac.
set -eu
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = x86_64 ] || {
    printf '%s\n' 'This lock file is for macOS x86_64.' >&2; exit 1;
}
base="${VINTED_OCR_ROOT:-$HOME/CodexData/CodexDownloads/vinted-ocr}"
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mkdir -p "$base/bootstrap"
archive="$base/bootstrap/micromamba-2.10.0.tar.bz2"
if [ ! -f "$archive" ]; then
    curl -fLsS --max-time 120 https://micro.mamba.pm/api/micromamba/osx-64/2.10.0 -o "$archive"
fi
expected=17b20c4271d65c030a5c86788f5ca86eb575187209f626edabdb8c6a875c6838
actual=$(shasum -a 256 "$archive" | awk '{print $1}')
[ "$actual" = "$expected" ] || { printf '%s\n' 'micromamba checksum mismatch.' >&2; exit 1; }
tar -xjf "$archive" -C "$base/bootstrap" bin/micromamba
if [ -e "$base/env" ]; then
    printf '%s\n' 'OCR environment already exists; preserving it.'
    "$base/env/bin/tesseract" --version
    exit 0
fi
"$base/bootstrap/bin/micromamba" create --yes --root-prefix "$base/mamba" --prefix "$base/env" --file "$script_dir/ocr-osx-64.lock"
"$base/env/bin/tesseract" --list-langs
