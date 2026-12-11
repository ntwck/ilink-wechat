export type ProviderConfig = {
  type: string;
  endpoint?: string;
  authToken?: string;
  authHeader?: string;
  timeoutMs?: number;
  fallbackMessage?: string;
  requestFormat?: string;
  mode?: string;
  callbackPort?: number;
  callbackHost?: string;
  callbackPath?: string;
  callbackAuthToken?: string;
};

export type AccountConfig = {
  accountId: string;
  provider?: ProviderConfig;
};

export type StandaloneConfig = {
  accountId?: string;
  accounts?: AccountConfig[];
  provider: ProviderConfig;
};

export type ResolvedAccount<A> = {
  accountId: string;
  account: A | null;
  provider: ProviderConfig;
};

export type ParseResult<T> = { ok: boolean; value?: T; error?: string };

export function parseAccounts(raw: unknown): ParseResult<AccountConfig[] | undefined> {
  if (!Array.isArray(raw)) return { ok: true, value: undefined };
  const accounts: AccountConfig[] = [];
  for (const entry of raw) {
    const account = entry as AccountConfig | null;
    if (
      !account ||
      typeof account !== "object" ||
      typeof account.accountId !== "string" ||
      !account.accountId.trim()
    ) {
      return { ok: false, error: "Invalid accounts config: each entry needs a non-empty accountId" };
    }
    accounts.push(account);
  }
  return { ok: true, value: accounts };
}

/**
 * Resolve the accounts a standalone server run should start.
 *
 * Accepts the registered account index and a credential loader so the
 * resolution logic can be exercised without touching the filesystem.
 */
export function resolveAccounts<A extends { token?: string }>(
  cfg: StandaloneConfig,
  deps: {
    allIds: string[];
    loadAccount: (accountId: string) => A | null;
    normalize: (accountId: string) => string;
  },
): ParseResult<ResolvedAccount<A>[]> {
  const { allIds, loadAccount, normalize } = deps;

  if (allIds.length === 0) {
    return { ok: false, error: "No WeChat accounts found. Run: npm run login" };
  }

  if (cfg.accounts && cfg.accounts.length > 0) {
    const resolved: ResolvedAccount<A>[] = [];
    for (const acc of cfg.accounts) {
      if (!acc.accountId) {
        return { ok: false, error: "Invalid accounts config: missing accountId" };
      }
      const normalizedId = normalize(acc.accountId);
      const account = loadAccount(normalizedId);
      if (!account?.token) {
        return {
          ok: false,
          error: `Account "${normalizedId}" not found or has no token. Run \`login\` first.`,
        };
      }
      resolved.push({
        accountId: normalizedId,
        account,
        provider: acc.provider ?? cfg.provider,
      });
    }
    return { ok: true, value: resolved };
  }

  if (cfg.accountId) {
    const normalized = normalize(cfg.accountId);
    const account = loadAccount(normalized);
    if (!account?.token) {
      return {
        ok: false,
        error: `Account "${normalized}" not found or has no token. Run \`login\` first.`,
      };
    }
    return { ok: true, value: [{ accountId: normalized, account, provider: cfg.provider }] };
  }

  if (allIds.length === 1) {
    const accountId = allIds[0];
    const account = loadAccount(accountId);
    if (!account?.token) {
      return { ok: false, error: `Account "${accountId}" has no token. Run \`login\` first.` };
    }
    return { ok: true, value: [{ accountId, account, provider: cfg.provider }] };
  }

  return {
    ok: false,
    error:
      `Multiple accounts registered (${allIds.join(", ")}).\n` +
      `Add "accounts" array or "accountId" to your config file.`,
  };
}

/** First resolved account whose provider runs in async callback mode. */
export function selectAsyncProvider<A>(
  resolved: ResolvedAccount<A>[],
): ProviderConfig | undefined {
  return resolved.find((account) => account.provider.mode === "async")?.provider;
}
