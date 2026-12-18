#!/usr/bin/env bash
# Refresh src/storage/bundled_registry.json with the latest ACP agent registry.
# The bundled copy is the offline fallback used when no cached registry exists.
set -euo pipefail

URL="https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json"
DEST="$(cd "$(dirname "$0")/.." && pwd)/src/storage/bundled_registry.json"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

curl -fsSL "$URL" -o "$TMP"
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["agents"], "empty registry"' "$TMP"
mv "$TMP" "$DEST"
trap - EXIT

python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["agents"]), "agents")' "$DEST"
