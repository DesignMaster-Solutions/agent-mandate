#!/usr/bin/env bash
# Ask the official Concordium Agent Registry resolver about a Verified by Concordium badge.
curl -s "https://agent-registry-mcp.concordium.com/v1/check-badge/$1" | python3 -c "
import json, sys
d = json.load(sys.stdin)
print('token', d['token_id'], d['token_address'])
print('owner', d['on_chain']['owner_account'], d['on_chain']['status'])
for k in ('hash_matches_on_chain', 'owner_matches', 'badge_well_formed', 'extension_conformant'): print(k, d['checks'][k])
print('badge_valid', d['badge_valid'], 'issues', d['issues'])"
