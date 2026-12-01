import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaidApiError, PlaidClient } from "../src/plaid-client.js";
import type { PlaidConfig } from "../src/types.js";

const baseConfig: PlaidConfig = {
  clientId: "test-client-id",
  secret: "test-secret",
  env: "sandbox",
  products: ["transactions"],
  countryCodes: ["US"],
};

function mockFetchSequence(
  responses: Array<{ ok?: boolean; status?: number; body: unknown }>
) {
  const fn = vi.fn();
  for (const r of responses) {
    fn.mockResolvedValueOnce({
      ok: r.ok ?? true,
      status: r.status ?? (r.ok === false ? 400 : 200),
      json: async () => r.body,
    });
  }
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PlaidClient", () => {
  it("exposes configured env and sends Plaid headers/auth", async () => {
    const fetchMock = mockFetchSequence([
      { body: { link_token: "link-sandbox-123", expiration: "2026-12-01T12:00:00Z" } },
    ]);
    const client = new PlaidClient({
      ...baseConfig,
      redirectUri: "http://localhost:8787/oauth-return",
    });

    expect(client.env).toBe("sandbox");
    const res = await client.createLinkToken({ userId: "u-1" });
    expect(res.link_token).toBe("link-sandbox-123");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://sandbox.plaid.com/link/token/create");
    expect(init.headers["Plaid-Version"]).toBe("2020-09-14");
    const sent = JSON.parse(init.body);
    expect(sent.client_id).toBe("test-client-id");
    expect(sent.secret).toBe("test-secret");
    expect(sent.user.client_user_id).toBe("u-1");
    expect(sent.products).toEqual(["transactions"]);
    expect(sent.redirect_uri).toBe("http://localhost:8787/oauth-return");
  });

  it("supports link token update mode (accessToken without products)", async () => {
    const fetchMock = mockFetchSequence([
      { body: { link_token: "link-update-1", expiration: "2026-12-01T12:00:00Z" } },
    ]);
    const client = new PlaidClient({ ...baseConfig, env: "production" });

    await client.createLinkToken({ accessToken: "access-prod-1" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://production.plaid.com/link/token/create");
    const sent = JSON.parse(init.body);
    expect(sent.access_token).toBe("access-prod-1");
    expect(sent.products).toBeUndefined();
  });

  it("throws PlaidApiError on non-OK API responses", async () => {
    mockFetchSequence([
      {
        ok: false,
        status: 400,
        body: {
          error_type: "ITEM_ERROR",
          error_code: "ITEM_LOGIN_REQUIRED",
          error_message: "the login details of this item have changed",
          display_message: null,
          request_id: "req-42",
        },
      },
    ]);
    const client = new PlaidClient(baseConfig);

    await expect(client.getAccounts("access-1")).rejects.toMatchObject({
      name: "PlaidApiError",
      status: 400,
      errorType: "ITEM_ERROR",
      errorCode: "ITEM_LOGIN_REQUIRED",
      requestId: "req-42",
    });
    await expect(
      Promise.reject(
        new PlaidApiError(400, {
          error_type: "INVALID_REQUEST",
          error_code: "MISSING_FIELDS",
          error_message: "missing",
          display_message: null,
        })
      )
    ).rejects.toBeInstanceOf(PlaidApiError);
  });

  it("exchanges public token and creates sandbox public token", async () => {
    const fetchMock = mockFetchSequence([
      { body: { public_token: "public-sandbox-1" } },
      { body: { access_token: "access-sandbox-1", item_id: "item-1" } },
    ]);
    const client = new PlaidClient(baseConfig);

    const pub = await client.createSandboxPublicToken();
    expect(pub.public_token).toBe("public-sandbox-1");
    const ex = await client.exchangePublicToken(pub.public_token);
    expect(ex).toEqual({ access_token: "access-sandbox-1", item_id: "item-1" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("calls /accounts/get by default and /accounts/balance/get when realtime=true", async () => {
    const fetchMock = mockFetchSequence([
      { body: { accounts: [] } },
      { body: { accounts: [] } },
    ]);
    const client = new PlaidClient(baseConfig);

    await client.getAccounts("access-1");
    await client.getAccounts("access-1", true);

    expect(fetchMock.mock.calls[0][0]).toBe("https://sandbox.plaid.com/accounts/get");
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://sandbox.plaid.com/accounts/balance/get"
    );
  });

  it("paginates getTransactions across multiple pages and supports accountIds", async () => {
    const fetchMock = mockFetchSequence([
      {
        body: {
          accounts: [{ account_id: "a1", name: "Checking" }],
          transactions: [{ transaction_id: "t1" }, { transaction_id: "t2" }],
          total_transactions: 3,
        },
      },
      {
        body: {
          accounts: [{ account_id: "a1", name: "Checking" }],
          transactions: [{ transaction_id: "t3" }],
          total_transactions: 3,
        },
      },
    ]);
    const client = new PlaidClient(baseConfig);

    const res = await client.getTransactions("access-1", "2026-09-01", "2026-12-01", {
      accountIds: ["a1"],
      maxTransactions: 10,
    });
    expect(res.transactions.map((t) => t.transaction_id)).toEqual(["t1", "t2", "t3"]);
    expect(res.total_transactions).toBe(3);

    const firstBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(firstBody.options.account_ids).toEqual(["a1"]);
    expect(firstBody.options.offset).toBe(0);
    expect(secondBody.options.offset).toBe(2);
  });

  it("paginates syncTransactions across cursors", async () => {
    const fetchMock = mockFetchSequence([
      {
        body: {
          added: [{ transaction_id: "t1" }],
          modified: [],
          removed: [],
          next_cursor: "cur-2",
          has_more: true,
        },
      },
      {
        body: {
          added: [{ transaction_id: "t2" }],
          modified: [{ transaction_id: "t1" }],
          removed: [{ transaction_id: "t0" }],
          next_cursor: "cur-3",
          has_more: false,
        },
      },
    ]);
    const client = new PlaidClient(baseConfig);

    const res = await client.syncTransactions("access-1", "cur-1");
    expect(res.added).toHaveLength(2);
    expect(res.modified).toHaveLength(1);
    expect(res.removed).toHaveLength(1);
    expect(res.next_cursor).toBe("cur-3");
    expect(res.has_more).toBe(false);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).cursor).toBe("cur-1");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).cursor).toBe("cur-2");
  });

  it("calls recurring, liabilities, and investments endpoints", async () => {
    const fetchMock = mockFetchSequence([
      { body: { inflow_streams: [], outflow_streams: [], updated_datetime: "2026-12-01" } },
      { body: { accounts: [], liabilities: { credit: [], mortgage: null, student: null } } },
      { body: { accounts: [], holdings: [], securities: [] } },
    ]);
    const client = new PlaidClient(baseConfig);

    await client.getRecurringTransactions("access-1", ["a1"]);
    await client.getLiabilities("access-1");
    await client.getInvestmentsHoldings("access-1");

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://sandbox.plaid.com/transactions/recurring/get"
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).account_ids).toEqual(["a1"]);
    expect(fetchMock.mock.calls[1][0]).toBe("https://sandbox.plaid.com/liabilities/get");
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://sandbox.plaid.com/investments/holdings/get"
    );
  });

  it("handles default options on getTransactions, syncTransactions, and recurring", async () => {
    mockFetchSequence([
      { body: { accounts: [], transactions: [], total_transactions: 0 } },
      { body: { added: [], modified: [], removed: [], next_cursor: "", has_more: false } },
      { body: { inflow_streams: [], outflow_streams: [], updated_datetime: "2026-12-01" } },
    ]);
    const client = new PlaidClient(baseConfig);

    const tx = await client.getTransactions("access-1", "2026-11-01", "2026-12-01");
    expect(tx.transactions).toEqual([]);
    const sync = await client.syncTransactions("access-1");
    expect(sync.next_cursor).toBe("");
    const rec = await client.getRecurringTransactions("access-1");
    expect(rec.inflow_streams).toEqual([]);
  });
});
