import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocalFileTokenStore,
  getDataDir,
  loadPlaidConfig,
} from "../src/store.js";
import type { StoredItem } from "../src/types.js";

const ENV_KEYS = [
  "PLAID_MCP_DATA_DIR",
  "PLAID_CLIENT_ID",
  "PLAID_SECRET",
  "PLAID_ENV",
  "PLAID_PRODUCTS",
  "PLAID_COUNTRY_CODES",
  "PLAID_REDIRECT_URI",
];

let tmpDir = "";
let savedEnv: Record<string, string | undefined> = {};
let savedCwd = "";

beforeEach(async () => {
  savedCwd = process.cwd();
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "plaid-mcp-test-"));
  process.env.PLAID_MCP_DATA_DIR = tmpDir;
  process.chdir(tmpDir);
});

afterEach(async () => {
  process.chdir(savedCwd);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = savedEnv[k];
    }
  }
  if (tmpDir) {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

describe("LocalFileTokenStore", () => {
  const sampleItem: StoredItem = {
    itemId: "item-bofa",
    accessToken: "access-production-abc",
    institutionId: "ins_127989",
    institutionName: "Bank of America",
    env: "production",
    addedAt: "2026-12-01T00:00:00.000Z",
  };

  it("returns empty list when tokens.json does not exist yet", async () => {
    const store = new LocalFileTokenStore(tmpDir);
    expect(store.path).toBe(path.join(tmpDir, "tokens.json"));
    expect(await store.listItems()).toEqual([]);
    expect(await store.getItem("missing")).toBeUndefined();
    expect(await store.removeItem("missing")).toBe(false);
  });

  it("saves, updates, lists, updates cursor, and removes items with 0600 permissions", async () => {
    const store = new LocalFileTokenStore(tmpDir);
    await store.saveItem(sampleItem);

    const stat = await fs.stat(store.path);
    expect(stat.mode & 0o777).toBe(0o600);

    expect(await store.getItem("item-bofa")).toEqual(sampleItem);
    expect(await store.listItems()).toHaveLength(1);

    // Updating existing item replaces in place
    await store.saveItem({ ...sampleItem, institutionName: "BofA Updated" });
    expect((await store.listItems())[0].institutionName).toBe("BofA Updated");

    // Cursor update
    await store.updateCursor("item-bofa", "cursor-xyz");
    const updated = await store.getItem("item-bofa");
    expect(updated?.syncCursor).toBe("cursor-xyz");
    expect(updated?.lastSyncedAt).toBeDefined();

    // Cursor update on missing item is a safe no-op
    await store.updateCursor("nonexistent", "cursor-ignored");

    // Remove item
    expect(await store.removeItem("item-bofa")).toBe(true);
    expect(await store.listItems()).toEqual([]);
  });

  it("handles malformed items array gracefully and propagates invalid JSON", async () => {
    const store = new LocalFileTokenStore(tmpDir);
    await fs.writeFile(store.path, JSON.stringify({ version: 1, items: "bad" }));
    expect(await store.listItems()).toEqual([]);

    await fs.writeFile(store.path, "{not-valid-json");
    await expect(store.listItems()).rejects.toThrow();
  });
});

describe("loadPlaidConfig & getDataDir", () => {
  it("resolves default data dir when PLAID_MCP_DATA_DIR is unset", () => {
    delete process.env.PLAID_MCP_DATA_DIR;
    expect(getDataDir()).toBe(path.join(os.homedir(), ".plaid-mcp"));
  });

  it("loads from ~/.plaid-mcp/.env with quoted values, comments, and env precedence", async () => {
    await fs.writeFile(
      path.join(tmpDir, ".env"),
      [
        "# comment line",
        "INVALID_LINE_WITHOUT_EQ",
        'PLAID_CLIENT_ID="file-client"',
        "PLAID_SECRET='file-secret'",
        "PLAID_ENV=sandbox",
        "PLAID_PRODUCTS=transactions, investments",
        "PLAID_COUNTRY_CODES=us, ca",
        "PLAID_REDIRECT_URI=http://localhost:8787/oauth-return",
      ].join("\n")
    );

    const fromFile = loadPlaidConfig();
    expect(fromFile).toEqual({
      clientId: "file-client",
      secret: "file-secret",
      env: "sandbox",
      products: ["transactions", "investments"],
      countryCodes: ["US", "CA"],
      redirectUri: "http://localhost:8787/oauth-return",
    });

    // process.env overrides file values
    process.env.PLAID_CLIENT_ID = "env-client";
    process.env.PLAID_ENV = "production";
    const overridden = loadPlaidConfig();
    expect(overridden.clientId).toBe("env-client");
    expect(overridden.env).toBe("production");
  });

  it("throws clear error when credentials are missing or PLAID_ENV is invalid", () => {
    expect(() => loadPlaidConfig()).toThrow(/Missing PLAID_CLIENT_ID or PLAID_SECRET/);

    process.env.PLAID_CLIENT_ID = "id";
    process.env.PLAID_SECRET = "sec";
    process.env.PLAID_ENV = "staging";
    expect(() => loadPlaidConfig()).toThrow(/Invalid PLAID_ENV/);
  });
});
