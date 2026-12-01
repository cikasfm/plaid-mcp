#!/usr/bin/env node
import http from "node:http";
import { execFile } from "node:child_process";
import { PlaidClient } from "./plaid-client.js";
import { LocalFileTokenStore, loadPlaidConfig } from "./store.js";

const PORT = Number(process.env.PLAID_LINK_PORT || 8787);

function openBrowser(url: string) {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  execFile(cmd, args, () => {
    // Ignore errors if headless
  });
}

function renderHtml(env: string, linkedItems: { institutionName: string; itemId: string }[]): string {
  const listHtml =
    linkedItems.length === 0
      ? `<p class="muted">No banks linked yet in <code>${env}</code>.</p>`
      : `<ul>${linkedItems
          .map(
            (i) =>
              `<li><strong>${escapeHtml(i.institutionName)}</strong> <code>${escapeHtml(i.itemId)}</code></li>`
          )
          .join("")}</ul>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Plaid MCP — Connect Bank</title>
  <script src="https://cdn.plaid.com/link/v2/stable/link-initialize.js"></script>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 620px; margin: 48px auto; padding: 0 20px; color: #111; line-height: 1.5; }
    .card { border: 1px solid #e5e7eb; border-radius: 12px; padding: 24px; box-shadow: 0 1px 3px rgba(0,0,0,0.05); }
    button { background: #111827; color: #fff; border: 0; border-radius: 8px; padding: 12px 20px; font-size: 15px; font-weight: 600; cursor: pointer; }
    button:hover { background: #374151; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    code { background: #f3f4f6; padding: 2px 6px; border-radius: 4px; font-size: 13px; }
    .muted { color: #6b7280; }
    .status { margin-top: 16px; padding: 12px; border-radius: 8px; display: none; }
    .status.ok { display: block; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
    .status.err { display: block; background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Plaid MCP — Connect a Bank</h1>
    <p class="muted">Environment: <code>${escapeHtml(env)}</code> · Tokens are stored locally in <code>~/.plaid-mcp/tokens.json</code></p>
    <button id="connectBtn">Connect Bank via Plaid Link</button>
    <div id="status" class="status"></div>
    <h3>Connected Banks</h3>
    <div id="linkedList">${listHtml}</div>
  </div>
  <script>
    const btn = document.getElementById("connectBtn");
    const statusEl = document.getElementById("status");

    function showStatus(msg, isError) {
      statusEl.textContent = msg;
      statusEl.className = "status " + (isError ? "err" : "ok");
    }

    async function startLink(receivedRedirectUri) {
      btn.disabled = true;
      showStatus("Creating Plaid Link session...", false);
      try {
        let linkToken = sessionStorage.getItem("plaid_link_token");
        if (!receivedRedirectUri || !linkToken) {
          const res = await fetch("/api/link-token", { method: "POST" });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Failed to create link token");
          linkToken = data.link_token;
          sessionStorage.setItem("plaid_link_token", linkToken);
        }

        const config = {
          token: linkToken,
          onSuccess: async (public_token, metadata) => {
            showStatus("Exchanging token & saving locally...", false);
            const ex = await fetch("/api/exchange", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                public_token,
                institution_id: metadata?.institution?.institution_id,
                institution_name: metadata?.institution?.name || "Unknown Bank"
              })
            });
            const exData = await ex.json();
            if (!ex.ok) throw new Error(exData.error || "Token exchange failed");
            sessionStorage.removeItem("plaid_link_token");
            showStatus("Connected " + exData.institutionName + "! You can connect another bank or close this tab.", false);
            setTimeout(() => window.location.assign("/"), 1200);
          },
          onExit: (err) => {
            btn.disabled = false;
            if (err) {
              showStatus("Plaid Link exited: " + (err.display_message || err.error_message || err.error_code), true);
            } else {
              statusEl.className = "status";
            }
          }
        };

        if (receivedRedirectUri) {
          config.receivedRedirectUri = receivedRedirectUri;
        }

        const handler = Plaid.create(config);
        handler.open();
      } catch (e) {
        btn.disabled = false;
        showStatus("Error: " + e.message, true);
      }
    }

    btn.addEventListener("click", () => startLink(null));

    // Resume OAuth flow automatically if returning from bank OAuth
    if (window.location.pathname === "/oauth-return" && window.location.search.includes("oauth_state_id=")) {
      startLink(window.location.href);
    }
  </script>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

async function main() {
  const args = process.argv.slice(2);
  const store = new LocalFileTokenStore();

  if (args.includes("--list")) {
    const items = await store.listItems();
    if (items.length === 0) {
      console.log(`No linked institutions in ${store.path}`);
    } else {
      for (const item of items) {
        console.log(
          `- [${item.env}] ${item.institutionName} (item_id: ${item.itemId}, added: ${item.addedAt})`
        );
      }
    }
    return;
  }

  const removeIdx = args.indexOf("--remove");
  if (removeIdx >= 0) {
    const targetId = args[removeIdx + 1];
    if (!targetId) {
      console.error("Usage: npm run link -- --remove <item_id>");
      process.exit(1);
    }
    const removed = await store.removeItem(targetId);
    console.log(removed ? `Removed item ${targetId}.` : `Item ${targetId} not found.`);
    return;
  }

  const config = loadPlaidConfig();
  const client = new PlaidClient(config);

  if (args.includes("--sandbox")) {
    if (config.env !== "sandbox") {
      console.error(
        `--sandbox requires PLAID_ENV=sandbox (currently "${config.env}").`
      );
      process.exit(1);
    }
    const { public_token } = await client.createSandboxPublicToken();
    const { access_token, item_id } = await client.exchangePublicToken(public_token);
    await store.saveItem({
      itemId: item_id,
      accessToken: access_token,
      institutionId: "ins_109508",
      institutionName: "First Platypus Bank (Sandbox)",
      env: "sandbox",
      addedAt: new Date().toISOString(),
    });
    console.log(`Linked Sandbox bank (item_id=${item_id}) -> ${store.path}`);
    return;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://localhost:${PORT}`);

      if (
        req.method === "GET" &&
        (url.pathname === "/" || url.pathname === "/oauth-return")
      ) {
        const items = (await store.listItems()).filter((i) => i.env === config.env);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderHtml(config.env, items));
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/link-token") {
        const data = await client.createLinkToken();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/exchange") {
        const body = await readJsonBody(req);
        const publicToken = String(body.public_token || "");
        const institutionName = String(body.institution_name || "Unknown Bank");
        const institutionId = body.institution_id
          ? String(body.institution_id)
          : undefined;

        const { access_token, item_id } =
          await client.exchangePublicToken(publicToken);

        await store.saveItem({
          itemId: item_id,
          accessToken: access_token,
          institutionId,
          institutionName,
          env: config.env,
          addedAt: new Date().toISOString(),
        });

        console.log(`Connected ${institutionName} (item_id=${item_id})`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, itemId: item_id, institutionName }));
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[link] Error:", message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: message }));
    }
  });

  server.listen(PORT, "127.0.0.1", () => {
    const url = `http://localhost:${PORT}`;
    console.log(`Plaid Link helper running at ${url} (env=${config.env})`);
    console.log(`Press Ctrl+C when you're done linking banks.`);
    openBrowser(url);
  });
}

main().catch((err) => {
  console.error("[plaid-mcp-link] Error:", err);
  process.exit(1);
});
