#!/usr/bin/env bash
# Live terminal part of the demo video: every line runs against Concordium testnet.
cd "$(dirname "$0")/../agent" || exit 1
run() { printf '\n\033[1;32m$ %s\033[0m\n' "$*"; sleep 0.8; eval "$@" 2>&1 | grep -v '^\s*at '; }
say() { printf '\n\033[1;36m# %s\033[0m\n' "$*"; sleep 1.2; }
say "Owner: prove 18+ in zero knowledge and escrow 30 CCD for the agent"
run node cli.mjs owner create --cap 30 --per 15 --days 3 --purpose \"Office snacks\"
ID=$(node -e "import('./lib.mjs').then(async({invoke})=>console.log(Number((await invoke('view_counts')).value.mandates)-1))")
say "Agent: a task inside the mandate"
run node cli.mjs agent buy $ID beans-1kg 1
say "Agent: a task outside the mandate"
run node cli.mjs agent buy $ID grinder 1
say "A misbehaving agent ignores its own check"
run node cli.mjs agent buy $ID grinder 1 --force
say "Merchant: who stands behind this payment?"
P=$(node -e "import('./lib.mjs').then(async({invoke})=>console.log(Number((await invoke('view_counts')).value.payments)-1))")
run node cli.mjs merchant verify $P
say "Owner revokes; the rest of the escrow goes back"
run node cli.mjs owner revoke $ID
run node cli.mjs agent buy $ID filters-100 1
