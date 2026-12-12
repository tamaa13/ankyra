#!/usr/bin/env bash
# Copy the program client's IDL and IDL type into the bots (test/idl.test.ts checks they are equal).
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
src="$here/../program/client/src/idl"
json=$(ls "$src"/*.json); ts=$(ls "$src"/*.ts)
cp "$json" "$here/src/chain/idl/program.json"
cp "$ts" "$here/src/chain/idl/program-types.ts"
echo "synced $(basename "$json") and $(basename "$ts")"
