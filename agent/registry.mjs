// Concordium Agent Registry (CIS-8004) via the hosted MCP service: it builds the payloads, we sign and send them.
export const MCP = 'https://agent-registry-mcp.concordium.com';
export const REGISTRY = { index: 12802n, subindex: 0n }; // CIS-8004 on testnet (contract_info)

let id = 0;
export async function tool(name, args) {
  const r = await fetch(`${MCP}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: { network: 'testnet', ...args } } }),
  });
  const j = await r.json();
  if (j.error || j.result?.isError) throw new Error(`${name}: ${JSON.stringify(j.error ?? j.result.content)}`);
  const text = j.result.content[0].text;
  try { return JSON.parse(text); } catch { return text; }
}

/** Verdict of the hosted resolver for a badge (owner, status, card hash). */
export const checkBadge = async (badge) => (await fetch(`${MCP}/v1/check-badge/${badge}`)).json();
