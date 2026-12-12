#!/bin/sh
# Copy the generated IDL + TS types into the committed client package.
set -e
cd "$(dirname "$0")/.."
cp target/idl/ankyra.json client/src/idl/ankyra.json
cp target/types/ankyra.ts client/src/idl/ankyra.ts
echo "synced IDL ($(wc -c < client/src/idl/ankyra.json) bytes) into client/src/idl/"
