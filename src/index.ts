#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PlaidClient } from "./plaid-client.js";
import { createPlaidMcpServer } from "./server.js";
import { LocalFileTokenStore, loadPlaidConfig } from "./store.js";

async function main() {
  const config = loadPlaidConfig();
  const client = new PlaidClient(config);
  const store = new LocalFileTokenStore();
  const server = createPlaidMcpServer(client, store);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[plaid-mcp] Running on stdio (env=${config.env}, store=${store.path})`
  );
}

main().catch((err) => {
  console.error("[plaid-mcp] Fatal startup error:", err);
  process.exit(1);
});
