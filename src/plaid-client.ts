import type {
  PlaidAccount,
  PlaidApiErrorBody,
  PlaidConfig,
  PlaidEnv,
  PlaidRecurringStream,
  PlaidTransaction,
} from "./types.js";

const PLAID_BASE_URLS: Record<PlaidEnv, string> = {
  sandbox: "https://sandbox.plaid.com",
  development: "https://development.plaid.com",
  production: "https://production.plaid.com",
};

export class PlaidApiError extends Error {
  public readonly status: number;
  public readonly errorType: string;
  public readonly errorCode: string;
  public readonly requestId?: string;

  constructor(status: number, body: PlaidApiErrorBody) {
    super(
      `Plaid API error (${body.error_type}/${body.error_code}): ${body.error_message}`
    );
    this.name = "PlaidApiError";
    this.status = status;
    this.errorType = body.error_type;
    this.errorCode = body.error_code;
    this.requestId = body.request_id;
  }
}

/**
 * Pure Web-standard fetch Plaid REST client.
 * Works identically in Node.js 18+ and Cloudflare Workers.
 */
export class PlaidClient {
  private readonly baseUrl: string;

  constructor(private readonly config: PlaidConfig) {
    this.baseUrl = PLAID_BASE_URLS[config.env];
  }

  get env(): PlaidEnv {
    return this.config.env;
  }

  private async post<T>(
    endpoint: string,
    payload: Record<string, unknown> = {}
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Plaid-Version": "2020-09-14",
      },
      body: JSON.stringify({
        client_id: this.config.clientId,
        secret: this.config.secret,
        ...payload,
      }),
    });

    const data = (await response.json()) as T & PlaidApiErrorBody;
    if (!response.ok) {
      throw new PlaidApiError(response.status, data);
    }
    return data;
  }

  async createLinkToken(options?: {
    userId?: string;
    accessToken?: string;
    products?: string[];
  }): Promise<{ link_token: string; expiration: string }> {
    const body: Record<string, unknown> = {
      user: { client_user_id: options?.userId ?? "local-user" },
      client_name: "Plaid MCP",
      country_codes: this.config.countryCodes,
      language: "en",
    };

    if (options?.accessToken) {
      // Update mode (re-authenticating an existing Item)
      body.access_token = options.accessToken;
    } else {
      body.products = options?.products ?? this.config.products;
    }

    if (this.config.redirectUri) {
      body.redirect_uri = this.config.redirectUri;
    }

    return this.post("/link/token/create", body);
  }

  async exchangePublicToken(
    publicToken: string
  ): Promise<{ access_token: string; item_id: string }> {
    return this.post("/item/public_token/exchange", {
      public_token: publicToken,
    });
  }

  async createSandboxPublicToken(
    institutionId = "ins_109508",
    initialProducts?: string[]
  ): Promise<{ public_token: string }> {
    return this.post("/sandbox/public_token/create", {
      institution_id: institutionId,
      initial_products: initialProducts ?? this.config.products,
    });
  }

  async getAccounts(
    accessToken: string,
    realtime = false
  ): Promise<{ accounts: PlaidAccount[] }> {
    const endpoint = realtime ? "/accounts/balance/get" : "/accounts/get";
    return this.post(endpoint, { access_token: accessToken });
  }

  async getTransactions(
    accessToken: string,
    startDate: string,
    endDate: string,
    options?: {
      accountIds?: string[];
      maxTransactions?: number;
    }
  ): Promise<{
    accounts: PlaidAccount[];
    transactions: PlaidTransaction[];
    total_transactions: number;
  }> {
    const maxTransactions = options?.maxTransactions ?? 500;
    const allTransactions: PlaidTransaction[] = [];
    let accounts: PlaidAccount[] = [];
    let totalTransactions = 0;
    let offset = 0;

    while (allTransactions.length < maxTransactions) {
      const batchSize = Math.min(500, maxTransactions - allTransactions.length);
      const reqOptions: Record<string, unknown> = {
        count: batchSize,
        offset,
        include_personal_finance_category: true,
      };
      if (options?.accountIds && options.accountIds.length > 0) {
        reqOptions.account_ids = options.accountIds;
      }

      const res = await this.post<{
        accounts: PlaidAccount[];
        transactions: PlaidTransaction[];
        total_transactions: number;
      }>("/transactions/get", {
        access_token: accessToken,
        start_date: startDate,
        end_date: endDate,
        options: reqOptions,
      });

      accounts = res.accounts;
      totalTransactions = res.total_transactions;
      allTransactions.push(...res.transactions);

      if (
        res.transactions.length === 0 ||
        allTransactions.length >= totalTransactions
      ) {
        break;
      }
      offset += res.transactions.length;
    }

    return {
      accounts,
      transactions: allTransactions,
      total_transactions: totalTransactions,
    };
  }

  async syncTransactions(
    accessToken: string,
    cursor?: string,
    maxPages = 10
  ): Promise<{
    added: PlaidTransaction[];
    modified: PlaidTransaction[];
    removed: { transaction_id: string }[];
    next_cursor: string;
    has_more: boolean;
  }> {
    const added: PlaidTransaction[] = [];
    const modified: PlaidTransaction[] = [];
    const removed: { transaction_id: string }[] = [];
    let currentCursor = cursor;
    let hasMore = true;
    let page = 0;

    while (hasMore && page < maxPages) {
      const payload: Record<string, unknown> = {
        access_token: accessToken,
        count: 500,
        options: { include_personal_finance_category: true },
      };
      if (currentCursor) {
        payload.cursor = currentCursor;
      }

      const res = await this.post<{
        added: PlaidTransaction[];
        modified: PlaidTransaction[];
        removed: { transaction_id: string }[];
        next_cursor: string;
        has_more: boolean;
      }>("/transactions/sync", payload);

      added.push(...res.added);
      modified.push(...res.modified);
      removed.push(...res.removed);
      currentCursor = res.next_cursor;
      hasMore = res.has_more;
      page++;
    }

    return {
      added,
      modified,
      removed,
      next_cursor: currentCursor ?? "",
      has_more: hasMore,
    };
  }

  async getRecurringTransactions(
    accessToken: string,
    accountIds?: string[]
  ): Promise<{
    inflow_streams: PlaidRecurringStream[];
    outflow_streams: PlaidRecurringStream[];
    updated_datetime: string;
  }> {
    const payload: Record<string, unknown> = { access_token: accessToken };
    if (accountIds && accountIds.length > 0) {
      payload.account_ids = accountIds;
    }
    return this.post("/transactions/recurring/get", payload);
  }

  async getLiabilities(accessToken: string): Promise<{
    accounts: PlaidAccount[];
    liabilities: {
      credit: Record<string, unknown>[] | null;
      mortgage: Record<string, unknown>[] | null;
      student: Record<string, unknown>[] | null;
    };
  }> {
    return this.post("/liabilities/get", { access_token: accessToken });
  }

  async getInvestmentsHoldings(accessToken: string): Promise<{
    accounts: PlaidAccount[];
    holdings: Record<string, unknown>[];
    securities: Record<string, unknown>[];
  }> {
    return this.post("/investments/holdings/get", {
      access_token: accessToken,
    });
  }
}
