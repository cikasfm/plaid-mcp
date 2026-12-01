import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PlaidApiError, PlaidClient } from "./plaid-client.js";
import type { PlaidTransaction, StoredItem, TokenStore } from "./types.js";

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function defaultDateRange(daysBack = 30): { startDate: string; endDate: string } {
  const end = new Date();
  const start = new Date(end.getTime() - daysBack * 24 * 60 * 60 * 1000);
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}

function formatTransaction(
  tx: PlaidTransaction,
  institutionName: string,
  accountName: string
) {
  return {
    transaction_id: tx.transaction_id,
    date: tx.date,
    authorized_date: tx.authorized_date,
    institution: institutionName,
    account_id: tx.account_id,
    account_name: accountName,
    merchant: tx.merchant_name || tx.name,
    raw_name: tx.name,
    // Plaid convention: positive = money leaving account (expense), negative = money entering (income/refund)
    amount: tx.amount,
    currency: tx.iso_currency_code ?? "USD",
    pending: tx.pending,
    payment_channel: tx.payment_channel,
    category_primary: tx.personal_finance_category?.primary ?? tx.category?.[0] ?? "UNCATEGORIZED",
    category_detailed:
      tx.personal_finance_category?.detailed ?? tx.category?.join(" > ") ?? "UNCATEGORIZED",
  };
}

async function resolveItems(
  store: TokenStore,
  env: string,
  itemId?: string
): Promise<StoredItem[]> {
  const all = (await store.listItems()).filter((i) => i.env === env);
  if (!itemId) return all;
  return all.filter(
    (i) =>
      i.itemId === itemId ||
      i.institutionName.toLowerCase().includes(itemId.toLowerCase())
  );
}

/**
 * Runtime-agnostic MCP server factory.
 * Works with StdioServerTransport locally and Streamable HTTP on Cloudflare Workers.
 */
export function createPlaidMcpServer(
  client: PlaidClient,
  store: TokenStore
): McpServer {
  const server = new McpServer({
    name: "plaid-mcp",
    version: "0.1.0",
  });

  // 1. list_institutions
  server.tool(
    "list_institutions",
    "List all connected financial institutions (Plaid Items) available for querying in the current Plaid environment.",
    {},
    async () => {
      const items = await resolveItems(store, client.env);
      if (items.length === 0) {
        return jsonResult({
          env: client.env,
          institutions: [],
          note: "No banks linked yet. Run `npm run link` in the plaid-mcp directory to connect a bank via Plaid Link.",
        });
      }
      return jsonResult({
        env: client.env,
        institutions: items.map((i) => ({
          item_id: i.itemId,
          institution_id: i.institutionId ?? null,
          institution_name: i.institutionName,
          added_at: i.addedAt,
          last_synced_at: i.lastSyncedAt ?? null,
        })),
      });
    }
  );

  // 2. get_accounts
  server.tool(
    "get_accounts",
    "List all linked bank, credit card, loan, and investment accounts with their balances.",
    {
      institution: z
        .string()
        .optional()
        .describe("Optional institution name or item_id to filter by."),
      realtime_balance: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "If true, calls /accounts/balance/get for live real-time balances (may incur Plaid Balance API usage). Defaults to false (/accounts/get)."
        ),
    },
    async ({ institution, realtime_balance }) => {
      const items = await resolveItems(store, client.env, institution);
      if (items.length === 0) {
        return errorResult(
          `No linked institutions found in "${client.env}" environment. Run \`npm run link\` first.`
        );
      }

      const results = [];
      const errors = [];

      for (const item of items) {
        try {
          const res = await client.getAccounts(item.accessToken, realtime_balance);
          for (const acct of res.accounts) {
            results.push({
              item_id: item.itemId,
              institution: item.institutionName,
              account_id: acct.account_id,
              name: acct.name,
              official_name: acct.official_name,
              mask: acct.mask,
              type: acct.type,
              subtype: acct.subtype,
              current_balance: acct.balances.current,
              available_balance: acct.balances.available,
              credit_limit: acct.balances.limit,
              currency: acct.balances.iso_currency_code ?? "USD",
            });
          }
        } catch (err) {
          errors.push({
            institution: item.institutionName,
            item_id: item.itemId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return jsonResult({
        account_count: results.length,
        accounts: results,
        ...(errors.length > 0 ? { errors } : {}),
      });
    }
  );

  // 3. get_transactions
  server.tool(
    "get_transactions",
    "Fetch and filter bank/credit card transactions across linked accounts for a date range. Note: in Plaid, positive amounts are outflows/expenses and negative amounts are inflows/income/refunds.",
    {
      start_date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe("Start date in YYYY-MM-DD format (defaults to 30 days ago)."),
      end_date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe("End date in YYYY-MM-DD format (defaults to today)."),
      institution: z
        .string()
        .optional()
        .describe("Optional institution name or item_id to filter by."),
      account_id: z
        .string()
        .optional()
        .describe("Optional Plaid account_id to filter by."),
      merchant_query: z
        .string()
        .optional()
        .describe("Case-insensitive substring match against merchant or description."),
      category: z
        .string()
        .optional()
        .describe("Case-insensitive substring match against personal_finance_category."),
      min_amount: z
        .number()
        .optional()
        .describe("Minimum transaction amount (positive = outflow, negative = inflow)."),
      max_amount: z
        .number()
        .optional()
        .describe("Maximum transaction amount."),
      include_pending: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether to include pending transactions (default: true)."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .default(200)
        .describe("Maximum number of transactions to return (default: 200, max: 1000)."),
    },
    async (args) => {
      const defaults = defaultDateRange(30);
      const startDate = args.start_date ?? defaults.startDate;
      const endDate = args.end_date ?? defaults.endDate;

      const items = await resolveItems(store, client.env, args.institution);
      if (items.length === 0) {
        return errorResult(
          `No linked institutions found in "${client.env}" environment. Run \`npm run link\` first.`
        );
      }

      const allFormatted = [];
      const errors = [];

      for (const item of items) {
        try {
          const res = await client.getTransactions(
            item.accessToken,
            startDate,
            endDate,
            {
              accountIds: args.account_id ? [args.account_id] : undefined,
              maxTransactions: 1000,
            }
          );
          const accountMap = new Map(
            res.accounts.map((a) => [a.account_id, `${a.name}${a.mask ? ` (${a.mask})` : ""}`])
          );
          for (const tx of res.transactions) {
            allFormatted.push(
              formatTransaction(
                tx,
                item.institutionName,
                accountMap.get(tx.account_id) ?? tx.account_id
              )
            );
          }
        } catch (err) {
          errors.push({
            institution: item.institutionName,
            item_id: item.itemId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const merchantNeedle = args.merchant_query?.toLowerCase();
      const categoryNeedle = args.category?.toLowerCase();

      const filtered = allFormatted
        .filter((tx) => {
          if (!args.include_pending && tx.pending) return false;
          if (
            merchantNeedle &&
            !tx.merchant.toLowerCase().includes(merchantNeedle) &&
            !tx.raw_name.toLowerCase().includes(merchantNeedle)
          ) {
            return false;
          }
          if (
            categoryNeedle &&
            !tx.category_primary.toLowerCase().includes(categoryNeedle) &&
            !tx.category_detailed.toLowerCase().includes(categoryNeedle)
          ) {
            return false;
          }
          if (args.min_amount !== undefined && tx.amount < args.min_amount) {
            return false;
          }
          if (args.max_amount !== undefined && tx.amount > args.max_amount) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.date.localeCompare(a.date));

      const sliced = filtered.slice(0, args.limit);
      const totalOutflow = filtered
        .filter((t) => t.amount > 0)
        .reduce((sum, t) => sum + t.amount, 0);
      const totalInflow = filtered
        .filter((t) => t.amount < 0)
        .reduce((sum, t) => sum + Math.abs(t.amount), 0);

      return jsonResult({
        date_range: { start_date: startDate, end_date: endDate },
        matched_count: filtered.length,
        returned_count: sliced.length,
        summary: {
          total_outflow: Number(totalOutflow.toFixed(2)),
          total_inflow: Number(totalInflow.toFixed(2)),
          net_cash_flow: Number((totalInflow - totalOutflow).toFixed(2)),
        },
        transactions: sliced,
        ...(errors.length > 0 ? { errors } : {}),
      });
    }
  );

  // 4. get_spending_summary
  server.tool(
    "get_spending_summary",
    "Aggregate spending and income by category, month, and top merchants over a date range. Ideal for building financial reports, cash-flow analysis, and recommendations without flooding context with raw transactions.",
    {
      start_date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe("Start date in YYYY-MM-DD format (defaults to 90 days ago)."),
      end_date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe("End date in YYYY-MM-DD format (defaults to today)."),
      institution: z
        .string()
        .optional()
        .describe("Optional institution name or item_id to filter by."),
      exclude_transfers: z
        .boolean()
        .optional()
        .default(true)
        .describe(
          "Exclude TRANSFER_IN, TRANSFER_OUT, and LOAN_PAYMENTS categories from spending totals (default: true)."
        ),
      top_merchants: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .default(15)
        .describe("Number of top merchants by spend to include (default: 15)."),
    },
    async ({ start_date, end_date, institution, exclude_transfers, top_merchants }) => {
      const defaults = defaultDateRange(90);
      const startDate = start_date ?? defaults.startDate;
      const endDate = end_date ?? defaults.endDate;

      const items = await resolveItems(store, client.env, institution);
      if (items.length === 0) {
        return errorResult(
          `No linked institutions found in "${client.env}" environment. Run \`npm run link\` first.`
        );
      }

      const transferCategories = new Set(["TRANSFER_IN", "TRANSFER_OUT", "LOAN_PAYMENTS"]);
      const byCategory = new Map<string, { spend: number; inflow: number; count: number }>();
      const byMonth = new Map<string, { spend: number; inflow: number; count: number }>();
      const byMerchant = new Map<string, { spend: number; count: number; category: string }>();

      let totalSpend = 0;
      let totalInflow = 0;
      let txCount = 0;
      let excludedCount = 0;
      const errors = [];

      for (const item of items) {
        try {
          const res = await client.getTransactions(
            item.accessToken,
            startDate,
            endDate,
            { maxTransactions: 2000 }
          );
          for (const tx of res.transactions) {
            if (tx.pending) continue;
            const cat =
              tx.personal_finance_category?.primary ?? tx.category?.[0] ?? "UNCATEGORIZED";
            const rawLabel = `${tx.merchant_name || ""} ${tx.name || ""}`.toUpperCase();
            const isOverdraftTransfer = rawLabel.includes("OVERDRAFT PROTECTION");
            if (exclude_transfers && (transferCategories.has(cat) || isOverdraftTransfer)) {
              excludedCount++;
              continue;
            }
            txCount++;
            const month = tx.date.slice(0, 7);
            const merchant = tx.merchant_name || tx.name;

            const catEntry = byCategory.get(cat) ?? { spend: 0, inflow: 0, count: 0 };
            const monthEntry = byMonth.get(month) ?? { spend: 0, inflow: 0, count: 0 };

            if (tx.amount > 0) {
              totalSpend += tx.amount;
              catEntry.spend += tx.amount;
              monthEntry.spend += tx.amount;

              const mEntry = byMerchant.get(merchant) ?? { spend: 0, count: 0, category: cat };
              mEntry.spend += tx.amount;
              mEntry.count += 1;
              byMerchant.set(merchant, mEntry);
            } else {
              const inflow = Math.abs(tx.amount);
              totalInflow += inflow;
              catEntry.inflow += inflow;
              monthEntry.inflow += inflow;
            }

            catEntry.count += 1;
            monthEntry.count += 1;
            byCategory.set(cat, catEntry);
            byMonth.set(month, monthEntry);
          }
        } catch (err) {
          errors.push({
            institution: item.institutionName,
            item_id: item.itemId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return jsonResult({
        date_range: { start_date: startDate, end_date: endDate },
        exclude_transfers,
        transaction_count: txCount,
        excluded_transfer_count: excludedCount,
        totals: {
          total_spend: Number(totalSpend.toFixed(2)),
          total_inflow: Number(totalInflow.toFixed(2)),
          net_cash_flow: Number((totalInflow - totalSpend).toFixed(2)),
        },
        by_category: Array.from(byCategory.entries())
          .map(([category, v]) => ({
            category,
            spend: Number(v.spend.toFixed(2)),
            inflow: Number(v.inflow.toFixed(2)),
            count: v.count,
          }))
          .sort((a, b) => b.spend - a.spend),
        by_month: Array.from(byMonth.entries())
          .map(([month, v]) => ({
            month,
            spend: Number(v.spend.toFixed(2)),
            inflow: Number(v.inflow.toFixed(2)),
            net: Number((v.inflow - v.spend).toFixed(2)),
            count: v.count,
          }))
          .sort((a, b) => a.month.localeCompare(b.month)),
        top_merchants: Array.from(byMerchant.entries())
          .map(([merchant, v]) => ({
            merchant,
            category: v.category,
            spend: Number(v.spend.toFixed(2)),
            count: v.count,
          }))
          .sort((a, b) => b.spend - a.spend)
          .slice(0, top_merchants),
        ...(errors.length > 0 ? { errors } : {}),
      });
    }
  );

  // 5. sync_transactions
  server.tool(
    "sync_transactions",
    "Run Plaid's incremental /transactions/sync for one or all linked institutions and persist the updated sync cursor.",
    {
      institution: z
        .string()
        .optional()
        .describe("Optional institution name or item_id to sync."),
      reset_cursor: z
        .boolean()
        .optional()
        .default(false)
        .describe("If true, ignores saved cursor and fetches from the beginning."),
    },
    async ({ institution, reset_cursor }) => {
      const items = await resolveItems(store, client.env, institution);
      if (items.length === 0) {
        return errorResult(
          `No linked institutions found in "${client.env}" environment. Run \`npm run link\` first.`
        );
      }

      const results = [];
      for (const item of items) {
        try {
          const res = await client.syncTransactions(
            item.accessToken,
            reset_cursor ? undefined : item.syncCursor
          );
          if (res.next_cursor) {
            await store.updateCursor(item.itemId, res.next_cursor);
          }
          results.push({
            institution: item.institutionName,
            item_id: item.itemId,
            added_count: res.added.length,
            modified_count: res.modified.length,
            removed_count: res.removed.length,
            has_more: res.has_more,
            added_sample: res.added.slice(0, 25).map((tx) => ({
              date: tx.date,
              merchant: tx.merchant_name || tx.name,
              amount: tx.amount,
              category: tx.personal_finance_category?.primary ?? "UNCATEGORIZED",
              pending: tx.pending,
            })),
          });
        } catch (err) {
          results.push({
            institution: item.institutionName,
            item_id: item.itemId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return jsonResult({ synced: results });
    }
  );

  // 6. get_recurring_transactions
  server.tool(
    "get_recurring_transactions",
    "List detected recurring inflows (paychecks, deposits) and recurring outflows (subscriptions, utilities, rent, bills).",
    {
      institution: z
        .string()
        .optional()
        .describe("Optional institution name or item_id to filter by."),
    },
    async ({ institution }) => {
      const items = await resolveItems(store, client.env, institution);
      if (items.length === 0) {
        return errorResult(
          `No linked institutions found in "${client.env}" environment. Run \`npm run link\` first.`
        );
      }

      const outflows = [];
      const inflows = [];
      const errors = [];

      for (const item of items) {
        try {
          const res = await client.getRecurringTransactions(item.accessToken);
          for (const s of res.outflow_streams) {
            outflows.push({
              institution: item.institutionName,
              merchant: s.merchant_name || s.description,
              frequency: s.frequency,
              average_amount: s.average_amount.amount,
              last_amount: s.last_amount.amount,
              last_date: s.last_date,
              predicted_next_date: s.predicted_next_date,
              is_active: s.is_active,
              category: s.personal_finance_category?.primary ?? "UNCATEGORIZED",
            });
          }
          for (const s of res.inflow_streams) {
            inflows.push({
              institution: item.institutionName,
              merchant: s.merchant_name || s.description,
              frequency: s.frequency,
              average_amount: Math.abs(s.average_amount.amount),
              last_amount: Math.abs(s.last_amount.amount),
              last_date: s.last_date,
              predicted_next_date: s.predicted_next_date,
              is_active: s.is_active,
            });
          }
        } catch (err) {
          errors.push({
            institution: item.institutionName,
            item_id: item.itemId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return jsonResult({
        recurring_outflows: outflows.sort((a, b) => b.average_amount - a.average_amount),
        recurring_inflows: inflows.sort((a, b) => b.average_amount - a.average_amount),
        ...(errors.length > 0 ? { errors } : {}),
      });
    }
  );

  // 7. get_liabilities
  server.tool(
    "get_liabilities",
    "Fetch credit card APRs, minimum payments, statement balances, mortgages, and student loans (requires the liabilities product to be enabled for the linked item).",
    {
      institution: z
        .string()
        .optional()
        .describe("Optional institution name or item_id to filter by."),
    },
    async ({ institution }) => {
      const items = await resolveItems(store, client.env, institution);
      if (items.length === 0) {
        return errorResult(
          `No linked institutions found in "${client.env}" environment. Run \`npm run link\` first.`
        );
      }

      const results = [];
      const skipped = [];

      for (const item of items) {
        try {
          const res = await client.getLiabilities(item.accessToken);
          results.push({
            institution: item.institutionName,
            liabilities: res.liabilities,
          });
        } catch (err) {
          if (err instanceof PlaidApiError && err.errorCode === "PRODUCTS_NOT_SUPPORTED") {
            skipped.push({
              institution: item.institutionName,
              reason: "Liabilities product not enabled or supported on this item.",
            });
          } else {
            skipped.push({
              institution: item.institutionName,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      return jsonResult({
        liabilities: results,
        ...(skipped.length > 0 ? { skipped } : {}),
      });
    }
  );

  // 8. get_investments
  server.tool(
    "get_investments",
    "Fetch investment holdings and securities across linked brokerage accounts (requires the investments product to be enabled for the linked item).",
    {
      institution: z
        .string()
        .optional()
        .describe("Optional institution name or item_id to filter by."),
    },
    async ({ institution }) => {
      const items = await resolveItems(store, client.env, institution);
      if (items.length === 0) {
        return errorResult(
          `No linked institutions found in "${client.env}" environment. Run \`npm run link\` first.`
        );
      }

      const results = [];
      const skipped = [];

      for (const item of items) {
        try {
          const res = await client.getInvestmentsHoldings(item.accessToken);
          results.push({
            institution: item.institutionName,
            holdings: res.holdings,
            securities: res.securities,
          });
        } catch (err) {
          skipped.push({
            institution: item.institutionName,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return jsonResult({
        investments: results,
        ...(skipped.length > 0 ? { skipped } : {}),
      });
    }
  );

  return server;
}
