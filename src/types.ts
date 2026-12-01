export type PlaidEnv = "sandbox" | "development" | "production";

export interface PlaidConfig {
  clientId: string;
  secret: string;
  env: PlaidEnv;
  products: string[];
  countryCodes: string[];
  redirectUri?: string;
}

export interface StoredItem {
  itemId: string;
  accessToken: string;
  institutionId?: string;
  institutionName: string;
  env: PlaidEnv;
  addedAt: string;
  syncCursor?: string;
  lastSyncedAt?: string;
}

/**
 * Runtime-agnostic storage interface.
 * Implement with local JSON file on Node (src/store.ts)
 * or Cloudflare KV / D1 / Durable Objects when deploying to Cloudflare Workers.
 */
export interface TokenStore {
  listItems(): Promise<StoredItem[]>;
  getItem(itemId: string): Promise<StoredItem | undefined>;
  saveItem(item: StoredItem): Promise<void>;
  removeItem(itemId: string): Promise<boolean>;
  updateCursor(itemId: string, cursor: string): Promise<void>;
}

export interface PlaidAccount {
  account_id: string;
  name: string;
  official_name: string | null;
  mask: string | null;
  type: string;
  subtype: string | null;
  balances: {
    available: number | null;
    current: number | null;
    limit: number | null;
    iso_currency_code: string | null;
    unofficial_currency_code: string | null;
  };
}

export interface PlaidTransaction {
  transaction_id: string;
  account_id: string;
  amount: number;
  iso_currency_code: string | null;
  date: string;
  authorized_date: string | null;
  name: string;
  merchant_name: string | null;
  pending: boolean;
  payment_channel: string;
  category: string[] | null;
  personal_finance_category?: {
    primary: string;
    detailed: string;
    confidence_level?: string | null;
  } | null;
  location?: {
    city: string | null;
    region: string | null;
    country: string | null;
  };
}

export interface PlaidRecurringStream {
  stream_id: string;
  account_id: string;
  description: string;
  merchant_name: string | null;
  first_date: string;
  last_date: string;
  predicted_next_date: string | null;
  frequency: string;
  average_amount: {
    amount: number;
    iso_currency_code: string | null;
  };
  last_amount: {
    amount: number;
    iso_currency_code: string | null;
  };
  is_active: boolean;
  status: string;
  personal_finance_category?: {
    primary: string;
    detailed: string;
  } | null;
}

export interface PlaidApiErrorBody {
  error_type: string;
  error_code: string;
  error_message: string;
  display_message: string | null;
  request_id?: string;
}
