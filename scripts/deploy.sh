#!/usr/bin/env bash
# Usage: ./scripts/deploy.sh testnet|mainnet     (reads PRIVATE_KEY [, AGENT_ADDRESS] from .env)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a
: "${PRIVATE_KEY:?Set PRIVATE_KEY in .env}"
NET="${1:-testnet}"
case "$NET" in testnet) RPC=hsk_testnet;; mainnet) RPC=hsk_mainnet;; *) echo "testnet|mainnet"; exit 1;; esac
export PATH="$HOME/.foundry/bin:$PATH"
forge script script/Deploy.s.sol --rpc-url "$RPC" --broadcast --slow
echo "Put the address into app/.env as VAULT_ADDRESS_$(echo $NET | tr a-z A-Z) and README.md"
