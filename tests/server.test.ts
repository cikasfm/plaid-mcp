import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaidApiError, PlaidClient } from "../src/plaid-client.js";
import { createPlaidMcpServer } from "../src/server.js";
import type {
  PlaidAccount,
  PlaidConfig,
  PlaidTransaction,
  StoredItem,
  TokenStore,
} from "../src/types.js";

class MemoryTokenStore implements TokenStore {
  constructor(private items: StoredItem[] = []) {}
  async listItems(): Promise<StoredItem[]> {
    return [...this.items];
  }
  async getItem(itemId: string): Promise<StoredItem | undefined> {
    return this.items.find((i) => i.itemId === itemId);
  }
  async saveItem(item: StoredItem): Promise<void> {
    const idx = this.items.findIndex((i) => i.itemId === item.itemId);
    if (idx >= 0) this.items[idx] = item;
    else this.items.push(item);
  }
  async removeItem(itemId: string): Promise<boolean> {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.itemId !== itemId);
    return this.items.length < before;
  }
  async updateCursor(itemId: string, cursor: string): Promise<void> {
    const item = this.items.find((i) => i.itemId === itemId);
    if (item) {
      item.syncCursor = cursor;
      item.lastSyncedAt = "2026-12-01T10:00:00.000Z";
    }
  }
}

const config: PlaidConfig = {
  clientId: "cid",
  secret: "sec",
  env: "production",
  products: ["transactions"],
  countryCodes: ["US"],
};

const sampleItems: StoredItem[] = [
  {
    itemId: "item-1",
    accessToken: "tok-1",
    institutionId: "ins_1",
    institutionName: "Bank of America",
    env: "production",
    addedAt: "2026-12-01T00:00:00.000Z",
    syncCursor: "cur-init",
  },
  {
    itemId: "item-2",
    accessToken: "tok-2",
    institutionId: "ins_2",
    institutionName: "Robinhood",
    env: "production",
    addedAt: "2026-12-01T00:00:00.000Z",
  },
];

const sampleAccounts: PlaidAccount[] = [
  {
    account_id: "acct-1",
    name: "Checking",
    official_name: "Adv Plus Banking",
    mask: "1798",
    type: "depository",
    subtype: "checking",
    balances: {
      available: 1200,
      current: 1300,
      limit: null,
      iso_currency_code: "USD",
      unofficial_currency_code: null,
    },
  },
];

const sampleTransactions: PlaidTransaction[] = [
  {
    transaction_id: "tx-1",
    account_id: "acct-1",
    amount: 100,
    iso_currency_code: "USD",
    date: "2026-11-15",
    authorized_date: "2026-11-14",
    name: "DIEGOCACOURTPYMT",
    merchant_name: null,
    pending: false,
    payment_channel: "in store",
    category: null,
    personal_finance_category: {
      primary: "GOVERNMENT_AND_NON_PROFIT",
      detailed: "GOVERNMENT_AND_NON_PROFIT_GOVERNMENT_DEPARTMENTS_AND_AGENCIES",
    },
  },
  {
    transaction_id: "tx-2",
    account_id: "acct-1",
    amount: 50.25,
    iso_currency_code: "USD",
    date: "2026-11-20",
    authorized_date: "2026-11-20",
    name: "TRADER JOES #123",
    merchant_name: "Trader Joe's",
    pending: false,
    payment_channel: "in store",
    category: null,
    personal_finance_category: {
      primary: "FOOD_AND_DRINK",
      detailed: "FOOD_AND_DRINK_GROCERIES",
    },
  },
  {
    transaction_id: "tx-3",
    account_id: "acct-1",
    amount: 500,
    iso_currency_code: "USD",
    date: "2026-11-18",
    authorized_date: null,
    name: "OVERDRAFT PROTECTION TO 2532",
    merchant_name: null,
    pending: false,
    payment_channel: "other",
    category: null,
    personal_finance_category: {
      primary: "BANK_FEES",
      detailed: "BANK_FEES_OVERDRAFT_FEES",
    },
  },
  {
    transaction_id: "tx-4",
    account_id: "acct-1",
    amount: -2500,
    iso_currency_code: "USD",
    date: "2026-11-01",
    authorized_date: null,
    name: "PAYROLL DIRECT DEPOSIT",
    merchant_name: "Employer",
    pending: false,
    payment_channel: "other",
    category: null,
    personal_finance_category: {
      primary: "INCOME",
      detailed: "INCOME_WAGES",
    },
  },
  {
    transaction_id: "tx-5",
    account_id: "acct-1",
    amount: 20,
    iso_currency_code: "USD",
    date: "2026-11-29",
    authorized_date: null,
    name: "PENDING COFFEE",
    merchant_name: "Coffee Shop",
    pending: true,
    payment_channel: "in store",
    category: ["Food and Drink"],
    personal_finance_category: null,
  },
];

async function setupMcp(items: StoredItem[] = sampleItems) {
  const plaid = new PlaidClient(config);
  const store = new MemoryTokenStore(items);
  const server = createPlaidMcpServer(plaid, store);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    mcpClient.connect(clientTransport),
  ]);

  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await mcpClient.callTool({ name, arguments: args });
    const content = res.content as Array<{ type: string; text: string }>;
    return {
      isError: Boolean(res.isError),
      text: content[0]?.text ?? "",
      json: () => JSON.parse(content[0]?.text ?? "{}"),
    };
  };

  return { plaid, store, mcpClient, server, callTool };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Plaid MCP Server tools", () => {
  it("lists all 8 registered tools and handles empty institutions", async () => {
    const { mcpClient, callTool } = await setupMcp([]);
    const tools = await mcpClient.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "get_accounts",
      "get_investments",
      "get_liabilities",
      "get_recurring_transactions",
      "get_spending_summary",
      "get_transactions",
      "list_institutions",
      "sync_transactions",
    ]);

    const listRes = await callTool("list_institutions");
    expect(listRes.json().institutions).toEqual([]);

    for (const toolName of [
      "get_accounts",
      "get_transactions",
      "get_spending_summary",
      "sync_transactions",
      "get_recurring_transactions",
      "get_liabilities",
      "get_investments",
    ]) {
      const errRes = await callTool(toolName);
      expect(errRes.isError).toBe(true);
      expect(errRes.text).toContain("No linked institutions found");
    }
  });

  it("list_institutions and get_accounts (including partial errors & filtering)", async () => {
    const { plaid, callTool } = await setupMcp();
    vi.spyOn(plaid, "getAccounts").mockImplementation(async (tok) => {
      if (tok === "tok-2") throw new Error("Robinhood timeout");
      return { accounts: sampleAccounts };
    });

    const inst = (await callTool("list_institutions")).json();
    expect(inst.institutions).toHaveLength(2);

    const accts = (await callTool("get_accounts", { realtime_balance: true })).json();
    expect(accts.account_count).toBe(1);
    expect(accts.accounts[0].current_balance).toBe(1300);
    expect(accts.errors).toHaveLength(1);
    expect(accts.errors[0].institution).toBe("Robinhood");

    const filtered = (await callTool("get_accounts", { institution: "Bank of America" })).json();
    expect(filtered.account_count).toBe(1);
    expect(filtered.errors).toBeUndefined();
  });

  it("get_transactions filters by merchant, category, amount, pending, and handles errors", async () => {
    const { plaid, callTool } = await setupMcp();
    vi.spyOn(plaid, "getTransactions").mockImplementation(async (tok) => {
      if (tok === "tok-2") throw new Error("No txns");
      return {
        accounts: sampleAccounts,
        transactions: sampleTransactions,
        total_transactions: sampleTransactions.length,
      };
    });

    const all = (
      await callTool("get_transactions", {
        start_date: "2026-11-01",
        end_date: "2026-12-01",
      })
    ).json();
    expect(all.matched_count).toBe(5);
    expect(all.errors).toHaveLength(1);

    const filtered = (
      await callTool("get_transactions", {
        institution: "item-1",
        merchant_query: "court",
        category: "government",
        min_amount: 50,
        max_amount: 150,
        include_pending: false,
      })
    ).json();
    expect(filtered.matched_count).toBe(1);
    expect(filtered.transactions[0].raw_name).toBe("DIEGOCACOURTPYMT");
    expect(filtered.summary.total_outflow).toBe(100);
  });

  it("get_spending_summary excludes overdraft protection & transfers by default", async () => {
    const { plaid, callTool } = await setupMcp([sampleItems[0]]);
    vi.spyOn(plaid, "getTransactions").mockResolvedValue({
      accounts: sampleAccounts,
      transactions: sampleTransactions,
      total_transactions: sampleTransactions.length,
    });

    const summary = (
      await callTool("get_spending_summary", {
        start_date: "2026-11-01",
        end_date: "2026-12-01",
      })
    ).json();

    // Pending tx-5 skipped; OVERDRAFT PROTECTION tx-3 excluded
    expect(summary.excluded_transfer_count).toBe(1);
    expect(summary.totals.total_spend).toBe(150.25);
    expect(summary.totals.total_inflow).toBe(2500);
    expect(summary.totals.net_cash_flow).toBe(2349.75);
    expect(summary.by_month).toHaveLength(1);
    expect(summary.top_merchants[0].spend).toBe(100);

    // With exclude_transfers=false, OVERDRAFT PROTECTION is included
    const withTransfers = (
      await callTool("get_spending_summary", {
        exclude_transfers: false,
      })
    ).json();
    expect(withTransfers.totals.total_spend).toBe(650.25);
  });

  it("sync_transactions updates cursor and supports reset_cursor", async () => {
    const { plaid, store, callTool } = await setupMcp([sampleItems[0]]);
    const spy = vi.spyOn(plaid, "syncTransactions").mockResolvedValue({
      added: [sampleTransactions[0]],
      modified: [],
      removed: [],
      next_cursor: "cur-next",
      has_more: false,
    });

    const res = (await callTool("sync_transactions")).json();
    expect(res.synced[0].added_count).toBe(1);
    expect(spy).toHaveBeenCalledWith("tok-1", "cur-init");
    expect((await store.getItem("item-1"))?.syncCursor).toBe("cur-next");

    await callTool("sync_transactions", { reset_cursor: true });
    expect(spy).toHaveBeenLastCalledWith("tok-1", undefined);
  });

  it("get_recurring_transactions returns sorted inflows and outflows", async () => {
    const { plaid, callTool } = await setupMcp([sampleItems[0]]);
    vi.spyOn(plaid, "getRecurringTransactions").mockResolvedValue({
      updated_datetime: "2026-12-01T00:00:00Z",
      outflow_streams: [
        {
          stream_id: "s1",
          account_id: "acct-1",
          description: "Spectrum",
          merchant_name: "Spectrum",
          first_date: "2026-01-13",
          last_date: "2026-11-13",
          predicted_next_date: "2026-12-13",
          frequency: "MONTHLY",
          average_amount: { amount: 130, iso_currency_code: "USD" },
          last_amount: { amount: 130, iso_currency_code: "USD" },
          is_active: true,
          status: "MATURE",
          personal_finance_category: { primary: "RENT_AND_UTILITIES", detailed: "INTERNET" },
        },
      ],
      inflow_streams: [
        {
          stream_id: "s2",
          account_id: "acct-1",
          description: "Payroll",
          merchant_name: "Employer",
          first_date: "2026-01-01",
          last_date: "2026-11-15",
          predicted_next_date: "2026-12-01",
          frequency: "BIWEEKLY",
          average_amount: { amount: -4000, iso_currency_code: "USD" },
          last_amount: { amount: -4000, iso_currency_code: "USD" },
          is_active: true,
          status: "MATURE",
        },
      ],
    });

    const res = (await callTool("get_recurring_transactions")).json();
    expect(res.recurring_outflows).toHaveLength(1);
    expect(res.recurring_inflows[0].average_amount).toBe(4000);
  });

  it("get_liabilities and get_investments return data and gracefully skip unsupported items", async () => {
    const { plaid, callTool } = await setupMcp();
    vi.spyOn(plaid, "getLiabilities").mockImplementation(async (tok) => {
      if (tok === "tok-2") {
        throw new PlaidApiError(400, {
          error_type: "INVALID_INPUT",
          error_code: "PRODUCTS_NOT_SUPPORTED",
          error_message: "not supported",
          display_message: null,
        });
      }
      return {
        accounts: sampleAccounts,
        liabilities: { credit: [{ account_id: "acct-1" }], mortgage: null, student: null },
      };
    });
    vi.spyOn(plaid, "getInvestmentsHoldings").mockImplementation(async (tok) => {
      if (tok === "tok-1") throw new Error("Not an investment account");
      return {
        accounts: [],
        holdings: [{ security_id: "sec-1", quantity: 10 }],
        securities: [{ security_id: "sec-1", ticker_symbol: "NVDA" }],
      };
    });

    const liab = (await callTool("get_liabilities")).json();
    expect(liab.liabilities).toHaveLength(1);
    expect(liab.skipped).toHaveLength(1);
    expect(liab.skipped[0].reason).toContain("Liabilities product not enabled");

    const inv = (await callTool("get_investments")).json();
    expect(inv.investments).toHaveLength(1);
    expect(inv.investments[0].securities[0].ticker_symbol).toBe("NVDA");
    expect(inv.skipped).toHaveLength(1);
  });

  it("covers error branches, sorting, and fallback paths across tools", async () => {
    const { plaid, callTool } = await setupMcp();

    // get_spending_summary error branch + multi-month + fallback category
    vi.spyOn(plaid, "getTransactions").mockImplementation(async (tok) => {
      if (tok === "tok-2") throw new Error("Summary failed");
      return {
        accounts: sampleAccounts,
        transactions: [
          ...sampleTransactions,
          {
            ...sampleTransactions[1],
            transaction_id: "tx-6",
            date: "2026-10-05",
            amount: 25,
            merchant_name: null,
            name: "CORNER STORE",
            personal_finance_category: null,
            category: null,
          },
          {
            ...sampleTransactions[1],
            transaction_id: "tx-7",
            date: "2026-10-06",
            amount: 75,
            merchant_name: "Trader Joe's",
            personal_finance_category: {
              primary: "FOOD_AND_DRINK",
              detailed: "FOOD_AND_DRINK_GROCERIES",
            },
          },
        ],
        total_transactions: 7,
      };
    });

    const summary = (await callTool("get_spending_summary")).json();
    expect(summary.errors).toHaveLength(1);
    expect(summary.by_month.map((m: { month: string }) => m.month)).toEqual([
      "2026-10",
      "2026-11",
    ]);

    // get_transactions with account_id + mismatched filters
    const none = (
      await callTool("get_transactions", {
        institution: "Bank of America",
        account_id: "acct-1",
        merchant_query: "nonexistent-merchant",
      })
    ).json();
    expect(none.matched_count).toBe(0);

    const catMiss = (
      await callTool("get_transactions", {
        institution: "Bank of America",
        category: "nonexistent-cat",
      })
    ).json();
    expect(catMiss.matched_count).toBe(0);

    const maxMiss = (
      await callTool("get_transactions", {
        institution: "Bank of America",
        max_amount: -99999,
      })
    ).json();
    expect(maxMiss.matched_count).toBe(0);

    const minMiss = (
      await callTool("get_transactions", {
        institution: "Bank of America",
        min_amount: 99999,
      })
    ).json();
    expect(minMiss.matched_count).toBe(0);

    // sync_transactions error branch + null category
    vi.spyOn(plaid, "syncTransactions").mockImplementation(async (tok) => {
      if (tok === "tok-2") throw new Error("Sync exploded");
      return {
        added: [sampleTransactions[4]],
        modified: [],
        removed: [],
        next_cursor: "",
        has_more: false,
      };
    });
    const syncRes = (await callTool("sync_transactions")).json();
    expect(syncRes.synced[0].added_sample[0].category).toBe("UNCATEGORIZED");
    expect(syncRes.synced[1].error).toContain("Sync exploded");

    // get_recurring_transactions error branch + multi-stream sort
    vi.spyOn(plaid, "getRecurringTransactions").mockImplementation(async (tok) => {
      if (tok === "tok-2") throw new Error("Recurring failed");
      return {
        updated_datetime: "2026-12-01T00:00:00Z",
        outflow_streams: [
          {
            stream_id: "o1",
            account_id: "acct-1",
            description: "Small Sub",
            merchant_name: null,
            first_date: "2026-01-01",
            last_date: "2026-11-01",
            predicted_next_date: null,
            frequency: "MONTHLY",
            average_amount: { amount: 10, iso_currency_code: "USD" },
            last_amount: { amount: 10, iso_currency_code: "USD" },
            is_active: true,
            status: "MATURE",
          },
          {
            stream_id: "o2",
            account_id: "acct-1",
            description: "Big Sub",
            merchant_name: "Big Co",
            first_date: "2026-01-01",
            last_date: "2026-11-01",
            predicted_next_date: null,
            frequency: "MONTHLY",
            average_amount: { amount: 200, iso_currency_code: "USD" },
            last_amount: { amount: 200, iso_currency_code: "USD" },
            is_active: true,
            status: "MATURE",
          },
        ],
        inflow_streams: [
          {
            stream_id: "i1",
            account_id: "acct-1",
            description: "Small Inflow",
            merchant_name: null,
            first_date: "2026-01-01",
            last_date: "2026-11-01",
            predicted_next_date: null,
            frequency: "MONTHLY",
            average_amount: { amount: -100, iso_currency_code: "USD" },
            last_amount: { amount: -100, iso_currency_code: "USD" },
            is_active: true,
            status: "MATURE",
          },
          {
            stream_id: "i2",
            account_id: "acct-1",
            description: "Big Inflow",
            merchant_name: "Employer",
            first_date: "2026-01-01",
            last_date: "2026-11-01",
            predicted_next_date: null,
            frequency: "MONTHLY",
            average_amount: { amount: -5000, iso_currency_code: "USD" },
            last_amount: { amount: -5000, iso_currency_code: "USD" },
            is_active: true,
            status: "MATURE",
          },
        ],
      };
    });
    const recRes = (await callTool("get_recurring_transactions")).json();
    expect(recRes.recurring_outflows[0].average_amount).toBe(200);
    expect(recRes.recurring_inflows[0].average_amount).toBe(5000);
    expect(recRes.errors).toHaveLength(1);

    // get_liabilities generic error branch
    vi.spyOn(plaid, "getLiabilities").mockRejectedValue(new Error("Generic error"));
    const liabErr = (await callTool("get_liabilities")).json();
    expect(liabErr.skipped).toHaveLength(2);
    expect(liabErr.skipped[0].reason).toContain("Generic error");
  });
});
