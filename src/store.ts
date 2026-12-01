import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PlaidConfig, PlaidEnv, StoredItem, TokenStore } from "./types.js";

export function getDataDir(): string {
  return process.env.PLAID_MCP_DATA_DIR || path.join(os.homedir(), ".plaid-mcp");
}

function parseEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  const result: Record<string, string> = {};
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/**
 * Loads Plaid config with precedence:
 * 1. process.env
 * 2. ./.env (project-local)
 * 3. ~/.plaid-mcp/.env (recommended for local MCP so secrets stay out of repos & mcp_config.json)
 */
export function loadPlaidConfig(): PlaidConfig {
  const globalEnv = parseEnvFile(path.join(getDataDir(), ".env"));
  const localEnv = parseEnvFile(path.resolve(process.cwd(), ".env"));
  const merged = { ...globalEnv, ...localEnv, ...process.env };

  const clientId = merged.PLAID_CLIENT_ID?.trim();
  const secret = merged.PLAID_SECRET?.trim();
  if (!clientId || !secret) {
    throw new Error(
      `Missing PLAID_CLIENT_ID or PLAID_SECRET. Create ${path.join(
        getDataDir(),
        ".env"
      )} (or set environment variables) with your Plaid credentials.`
    );
  }

  const rawEnv = (merged.PLAID_ENV?.trim().toLowerCase() ||
    "production") as PlaidEnv;
  if (!["sandbox", "development", "production"].includes(rawEnv)) {
    throw new Error(
      `Invalid PLAID_ENV "${rawEnv}". Expected "sandbox", "development", or "production".`
    );
  }

  const products = (merged.PLAID_PRODUCTS || "transactions")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const countryCodes = (merged.PLAID_COUNTRY_CODES || "US")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  return {
    clientId,
    secret,
    env: rawEnv,
    products,
    countryCodes,
    redirectUri: merged.PLAID_REDIRECT_URI?.trim() || undefined,
  };
}

interface TokenFileSchema {
  version: 1;
  items: StoredItem[];
}

export class LocalFileTokenStore implements TokenStore {
  private readonly filePath: string;

  constructor(dataDir = getDataDir()) {
    this.filePath = path.join(dataDir, "tokens.json");
  }

  get path(): string {
    return this.filePath;
  }

  private async readAll(): Promise<TokenFileSchema> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as TokenFileSchema;
      if (!Array.isArray(parsed.items)) {
        return { version: 1, items: [] };
      }
      return parsed;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return { version: 1, items: [] };
      }
      throw err;
    }
  }

  private async writeAll(data: TokenFileSchema): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(this.filePath, JSON.stringify(data, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  async listItems(): Promise<StoredItem[]> {
    const data = await this.readAll();
    return data.items;
  }

  async getItem(itemId: string): Promise<StoredItem | undefined> {
    const data = await this.readAll();
    return data.items.find((i) => i.itemId === itemId);
  }

  async saveItem(item: StoredItem): Promise<void> {
    const data = await this.readAll();
    const idx = data.items.findIndex((i) => i.itemId === item.itemId);
    if (idx >= 0) {
      data.items[idx] = item;
    } else {
      data.items.push(item);
    }
    await this.writeAll(data);
  }

  async removeItem(itemId: string): Promise<boolean> {
    const data = await this.readAll();
    const next = data.items.filter((i) => i.itemId !== itemId);
    if (next.length === data.items.length) return false;
    await this.writeAll({ version: 1, items: next });
    return true;
  }

  async updateCursor(itemId: string, cursor: string): Promise<void> {
    const data = await this.readAll();
    const item = data.items.find((i) => i.itemId === itemId);
    if (!item) return;
    item.syncCursor = cursor;
    item.lastSyncedAt = new Date().toISOString();
    await this.writeAll(data);
  }
}
