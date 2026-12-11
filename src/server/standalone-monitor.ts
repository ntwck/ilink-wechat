/**
 * Standalone WeChat long-poll monitor — runs without the OpenClaw gateway.
 *
 * Mirrors `monitorWeixinProvider` from `src/monitor/monitor.ts` (upstream 3.0)
 * but takes an external reply provider instead of a gateway-injected
 * `channelRuntime`.  Inbound messages still go through the upstream pipeline —
 * journal, media preparation, quote cache — and fork out to the provider right
 * before the gateway-only routing call.
 *
 * Differences from the gateway monitor:
 *   - `replyProvider` is required; the OpenClaw AI pipeline is unavailable.
 *   - A minimal `channelRuntime` stub supplies only `commands` and `media`.
 *   - Error notices are off (there is no gateway delivery queue to persist into).
 *   - Inbound batching is off (there is no OpenClaw session model to merge into).
 */

import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

import { getUpdates, classifyFetchError } from "../api/api.js";
import { WeixinConfigManager } from "../api/config-cache.js";
import { STALE_TOKEN_ERRCODE, pauseSession, getRemainingPauseMs } from "../api/session-guard.js";
import type { WeixinMessage } from "../api/types.js";
import { processOneMessage } from "../messaging/process-message.js";
import type { ReplyProvider } from "../providers/types.js";
import { getSyncBufFilePath } from "../storage/sync-buf.js";
import { loadWeixinAccount } from "../auth/accounts.js";
import { InboundJournal, InboundJournalError } from "../storage/inbound-journal.js";
import { getInboundSources } from "../messaging/inbound-sources.js";
import { logger } from "../util/logger.js";
import { redactBody } from "../util/redact.js";

import { createStandaloneChannelRuntime } from "./standalone-runtime.js";
import { readStandaloneAllowFrom, resolveSenderAllow } from "./standalone-allowlist.js";

const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const BACKOFF_DELAY_MS = 30_000;
const RETRY_DELAY_MS = 2_000;

export type StandaloneMonitorOpts = {
  baseUrl: string;
  cdnBaseUrl: string;
  token: string;
  /** Normalized account ID (e.g. "abc123-im-bot"). */
  accountId: string;
  /** External reply provider; must be a REST or WebSocket provider. */
  replyProvider: ReplyProvider;
  /**
   * Config passed through to the inbound pipeline. Standalone mode has no
   * channel section, so pass an empty object: media-download and quote-cache
   * policies then resolve to their defaults.
   */
  config: OpenClawConfig;
  abortSignal?: AbortSignal;
  longPollTimeoutMs?: number;
  log?: (msg: string) => void;
  errLog?: (msg: string) => void;
};

/**
 * Run the standalone long-poll monitor until aborted. Never throws for transient
 * failures; a persistence error stops the account so no cursor advances.
 */
export async function runStandaloneMonitor(opts: StandaloneMonitorOpts): Promise<void> {
  const { baseUrl, cdnBaseUrl, token, accountId, replyProvider, config } = opts;

  const lifetime = new AbortController();
  const abortSignal = opts.abortSignal
    ? AbortSignal.any([opts.abortSignal, lifetime.signal])
    : lifetime.signal;

  const log = opts.log ?? ((msg: string) => process.stdout.write(`${msg}\n`));
  const errLog = opts.errLog ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const aLog = logger.withAccount(accountId);

  const channelRuntime = createStandaloneChannelRuntime();

  log(
    `[ilink-wechat] standalone monitor started — account=${accountId} provider=${replyProvider.type}`,
  );
  aLog.info(
    `standalone monitor started: baseUrl=${baseUrl} provider=${replyProvider.type} timeoutMs=${opts.longPollTimeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS}`,
  );

  const syncFilePath = getSyncBufFilePath(accountId);
  const journal = new InboundJournal(syncFilePath);
  let getUpdatesBuf = journal.cursor;

  if (journal.interruptedCount) {
    errLog(
      `[ilink-wechat] ${journal.interruptedCount} interrupted inbound message(s) retained; automatic replay disabled`,
    );
  }
  if (getUpdatesBuf) {
    aLog.debug(`resuming from previous sync buf (${getUpdatesBuf.length} bytes)`);
  } else {
    aLog.info(`no previous get_updates_buf, starting fresh`);
  }

  const configManager = new WeixinConfigManager({ baseUrl, token, abortSignal }, log);

  let nextTimeoutMs = opts.longPollTimeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS;
  let consecutiveFailures = 0;

  let fatalError: InboundJournalError | undefined;
  const stopForPersistenceError = (error: InboundJournalError): void => {
    fatalError ??= error;
    errLog(`[ilink-wechat] ${error.message}`);
    lifetime.abort(error);
  };

  const processInbound = async (full: WeixinMessage): Promise<void> => {
    let sources = [...getInboundSources(full)];
    let admitted = false;
    try {
      abortSignal.throwIfAborted();
      const cachedConfig = await configManager.getForUser(
        full.from_user_id ?? "",
        full.context_token,
      );
      abortSignal.throwIfAborted();
      await processOneMessage(full, {
        accountId,
        config,
        channelRuntime,
        baseUrl,
        cdnBaseUrl,
        token,
        typingTicket: cachedConfig.typingTicket,
        log,
        errLog,
        abortSignal,
        replyProvider,
        standaloneAllow: standaloneAllowFor(accountId),
        onPreparationFailure: (source) => {
          try {
            journal.finish([source]);
            sources = sources.filter((message) => message !== source);
          } catch (error) {
            if (error instanceof InboundJournalError) stopForPersistenceError(error);
            throw error;
          }
        },
        beforeExecute: () => {
          abortSignal.throwIfAborted();
          // No irreversible agent run to protect in standalone mode, but the
          // journal still needs the admission marker before any reply goes out.
          if (!admitted) {
            try {
              journal.start(sources);
              admitted = true;
            } catch (error) {
              if (error instanceof InboundJournalError) stopForPersistenceError(error);
              throw error;
            }
          }
        },
      });
      if (abortSignal.aborted) {
        if (admitted) journal.interrupt(sources);
      } else if (sources.length) {
        journal.finish(sources);
      }
    } catch (error) {
      if (error instanceof InboundJournalError) {
        stopForPersistenceError(error);
      } else {
        try {
          if (abortSignal.aborted) {
            if (admitted) journal.interrupt(sources);
          } else if (sources.length) {
            journal.finish(sources);
          }
        } catch (persistError) {
          if (persistError instanceof InboundJournalError) {
            stopForPersistenceError(persistError);
          } else {
            throw persistError;
          }
        }
      }
      throw error;
    }
  };

  const deliver = async (list: WeixinMessage[]): Promise<void> => {
    for (const full of list) {
      if (abortSignal.aborted) break;
      const now = Date.now();
      aLog.info(
        `inbound: from=${full.from_user_id ?? ""} types=${full.item_list?.map((i) => i.type).join(",") ?? "none"} ts=${now}`,
      );
      try {
        await processInbound(full);
      } catch (error) {
        if (!abortSignal.aborted) {
          errLog(`[ilink-wechat] inbound processing failed: ${String(error)}`);
        }
      }
    }
  };

  try {
    await deliver(journal.pending());
    while (!abortSignal.aborted) {
      try {
        aLog.debug(
          `getUpdates: buf=${getUpdatesBuf.substring(0, 50)}..., timeoutMs=${nextTimeoutMs}`,
        );
        const resp = await getUpdates({
          baseUrl,
          token,
          get_updates_buf: getUpdatesBuf,
          timeoutMs: nextTimeoutMs,
          abortSignal,
        });
        if (abortSignal.aborted) break;

        aLog.debug(
          `getUpdates response: ret=${resp.ret}, msgs=${resp.msgs?.length ?? 0}, buf_len=${resp.get_updates_buf?.length ?? 0}`,
        );

        if (resp.longpolling_timeout_ms != null && resp.longpolling_timeout_ms > 0) {
          nextTimeoutMs = resp.longpolling_timeout_ms;
        }

        const isApiError =
          (resp.ret !== undefined && resp.ret !== 0) ||
          (resp.errcode !== undefined && resp.errcode !== 0);

        if (isApiError) {
          const isStaleToken =
            resp.errcode === STALE_TOKEN_ERRCODE || resp.ret === STALE_TOKEN_ERRCODE;

          if (isStaleToken) {
            pauseSession(accountId);
            const pauseMs = getRemainingPauseMs(accountId);
            errLog(
              `[ilink-wechat] bot token is stale (errcode ${STALE_TOKEN_ERRCODE}), pausing ${Math.ceil(pauseMs / 60_000)} min`,
            );
            aLog.error(`standalone: token stale, pausing ${Math.ceil(pauseMs / 60_000)} min`);
            consecutiveFailures = 0;
            await sleep(pauseMs, abortSignal);
            continue;
          }

          consecutiveFailures += 1;
          errLog(
            `[ilink-wechat] getUpdates failed: ret=${resp.ret} errcode=${resp.errcode} errmsg=${resp.errmsg ?? ""} (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES})`,
          );
          aLog.error(`standalone getUpdates failed: ${redactBody(JSON.stringify(resp))}`);
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            errLog(`[ilink-wechat] backing off 30s after ${MAX_CONSECUTIVE_FAILURES} failures`);
            consecutiveFailures = 0;
            await sleep(BACKOFF_DELAY_MS, abortSignal);
          } else {
            await sleep(RETRY_DELAY_MS, abortSignal);
          }
          continue;
        }

        consecutiveFailures = 0;
        const list = journal.accept(resp.msgs ?? [], resp.get_updates_buf);
        getUpdatesBuf = journal.cursor;
        await deliver(list);
      } catch (err) {
        if (abortSignal.aborted) {
          aLog.info(`standalone monitor stopped (aborted)`);
          break;
        }
        if (err instanceof InboundJournalError) {
          stopForPersistenceError(err);
          break;
        }
        consecutiveFailures += 1;
        const classified = classifyFetchError(err);
        errLog(
          `[ilink-wechat] error (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}): ${String(err)} type=${classified.type} description=${classified.description}${classified.code ? ` code=${classified.code}` : ""}`,
        );
        aLog.error(
          `standalone loop error: ${String(err)}, type=${classified.type} code=${classified.code ?? "none"}`,
        );
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          consecutiveFailures = 0;
          await sleep(BACKOFF_DELAY_MS, abortSignal);
        } else {
          await sleep(RETRY_DELAY_MS, abortSignal);
        }
      }
    }
  } catch (error) {
    if (!abortSignal.aborted) throw error;
  } finally {
    lifetime.abort();
  }

  if (fatalError) throw fatalError;
  aLog.info(`standalone monitor ended`);
  log(`[ilink-wechat] monitor stopped`);
}

/**
 * Build the per-account allow check, and fail loudly at start when neither an
 * allowFrom file nor a scanned owner exists — otherwise every sender would be
 * silently refused (or, without this guard, silently admitted).
 */
function standaloneAllowFor(accountId: string): (senderId: string) => boolean {
  const allowFrom = readStandaloneAllowFrom(accountId);
  const ownerId = loadWeixinAccount(accountId)?.userId?.trim();
  if (allowFrom.length === 0 && !ownerId) {
    logger
      .withAccount(accountId)
      .error(
        `standalone auth: no allowFrom file and no saved userId for account=${accountId}; ` +
          `all senders will be refused. Re-run login, or write an allowFrom file.`,
      );
  }
  return (senderId: string) => resolveSenderAllow({ senderId, ownerId, allowFrom }).allowed;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
