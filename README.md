# plaid-mcp

A local-first, **Cloudflare-Workers-ready** TypeScript [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for querying your personal banking accounts, transactions, recurring bills, liabilities, and investments via **Plaid**.

## Architecture

- **`src/plaid-client.ts`** — Pure Web-standard `fetch` Plaid REST client (zero Node-only dependencies).
- **`src/server.ts`** — Runtime-agnostic `McpServer` factory (`createPlaidMcpServer(client, store)`).
- **`src/types.ts`** — Defines a pluggable `TokenStore` interface so local JSON storage (`src/store.ts`) can be swapped for Cloudflare KV / D1 / Durable Objects without changing any MCP tool logic.
- **`src/index.ts`** — Local Stdio MCP server entrypoint for Antigravity, Claude Desktop, Cursor, etc.
- **`src/link.ts`** — Local `localhost` Plaid Link browser helper to connect banks and save `access_token`s to `~/.plaid-mcp/tokens.json` (`0600`).

## Tools Exposed

| Tool | Description |
| :--- | :--- |
| `list_institutions` | List connected banks / Plaid Items |
| `get_accounts` | List all accounts with balances (uses `/accounts/get` by default; optional `realtime_balance: true`) |
| `get_transactions` | Query & filter transactions by date, institution, account, merchant, category, and amount |
| `get_spending_summary` | Aggregate spend & income by category, month, and top merchants (ideal for reports) |
| `sync_transactions` | Incremental `/transactions/sync` with persisted cursor |
| `get_recurring_transactions` | Recurring bills, subscriptions, and paychecks |
| `get_liabilities` | Credit card APRs, minimum payments, and loan balances (if enabled) |
| `get_investments` | Brokerage holdings and securities (if enabled) |

## Quick Start

### 1. Add your Plaid credentials

Create `~/.plaid-mcp/.env` (keeps secrets outside git and `mcp_config.json`):

```bash
mkdir -p ~/.plaid-mcp
cp .env.example ~/.plaid-mcp/.env
```

Edit `~/.plaid-mcp/.env` with your `PLAID_CLIENT_ID`, `PLAID_SECRET`, and `PLAID_ENV` (`production` or `sandbox`).

### 2. Install & Build

```bash
npm install
npm run build
```

### 3. Link your bank(s)

```bash
npm run link
```

This opens `http://localhost:8787` in your browser so you can connect one or more banks through Plaid Link.

Other helper flags:
- `npm run link -- --sandbox` — Instantly link Plaid's sandbox test bank (`PLAID_ENV=sandbox`)
- `npm run link -- --list` — Show linked banks
- `npm run link -- --remove <item_id>` — Unlink a saved bank

### 4. Configure Antigravity / Claude / Cursor (`mcp_config.json`)

```json
{
  "mcpServers": {
    "plaid-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/plaid-mcp/dist/index.js"]
    }
  }
}
```

## Deploying to Cloudflare Workers (Future)

Because `src/plaid-client.ts` and `src/server.ts` only use standard Web APIs (`fetch`, `URL`) and the `TokenStore` interface:
1. Implement `TokenStore` backed by Cloudflare KV or D1.
2. Mount `createPlaidMcpServer(client, kvStore)` behind Cloudflare's `agents` (`McpAgent`) or Streamable HTTP transport with OAuth/Bearer auth.
