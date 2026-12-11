/**
 * External-provider dispatch — the fork's standalone reply path.
 *
 * Upstream 3.0 is gateway-only from `routing.resolveAgentRoute` onward.  This
 * module owns everything the standalone server does instead of that: hand the
 * prepared inbound message to a REST / WebSocket provider, then deliver whatever
 * comes back (synchronously or through the async callback registry).
 *
 * Kept in its own file so `process-message.ts` stays close to upstream and the
 * fork's delta is one early-return call.
 */

import path from "node:path";

import { resolvePreferredOpenClawTmpDir } from "openclaw/plugin-sdk/temp-path";

import { sendTyping } from "../api/api.js";
import type { WeixinMessage } from "../api/types.js";
import { TypingStatus } from "../api/types.js";
import { downloadRemoteImageToTemp } from "../cdn/upload.js";
import { resolveAllowedLocalMediaPath } from "../media/media-path-guard.js";
import { logger } from "../util/logger.js";
import { generateId } from "../util/random.js";

import type { WeixinMsgContext } from "./inbound.js";
import { inlineQuoteBody } from "./inbound.js";
import { applyWeixinMessageSendingHook, emitWeixinMessageSent } from "./outbound-hooks.js";
import { StreamingMarkdownFilter } from "./markdown-filter.js";
import { sendWeixinMediaFile } from "./send-media.js";
import { sendMessageWeixin } from "./send.js";
import { callbackRegistry } from "../providers/callback-registry.js";
import type { ExternalReplyResponse, QuotedMessage } from "../providers/types.js";

const MEDIA_OUTBOUND_TEMP_DIR = path.join(
  resolvePreferredOpenClawTmpDir(),
  "weixin/media/outbound-temp",
);

export type ExternalDispatchDeps = {
  accountId: string;
  baseUrl: string;
  cdnBaseUrl: string;
  token?: string;
  typingTicket?: string;
  log: (msg: string) => void;
  errLog: (msg: string) => void;
  replyProvider: import("../providers/types.js").ReplyProvider;
};

/**
 * Normalise whatever shape the inbound context carries into the provider's
 * `quoted` field.
 *
 * `inline` means the message itself carried the quoted content, rather than the
 * plugin resolving it from the quote cache by ID. `inlineQuoteBody` is exactly
 * the test for that: it reads the reference embedded in this message and returns
 * undefined when there is nothing inline (so the body came from the cache).
 */
function buildQuotedMessage(
  full: WeixinMessage,
  ctx: WeixinMsgContext,
): QuotedMessage | undefined {
  const messageId = ctx.ReplyToId?.trim();
  if (!messageId) return undefined;

  const body = ctx.ReplyToQuoteText?.trim() || ctx.ReplyToBody?.trim() || undefined;
  // Media the quote still has on disk. The merged context keeps them in `media`
  // with the quoted message's id attached, so pick the first one that matches.
  const quotedMedia =
    ctx.media?.find((item) => item.messageId === messageId && item.path) ??
    (ctx.MediaPath ? { path: ctx.MediaPath, contentType: ctx.MediaType } : undefined);
  const inline = Boolean(findInlineQuoteBody(full));

  return {
    messageId,
    ...(body ? { body } : {}),
    ...(ctx.ReplyToQuoteText?.trim() ? { quoteText: ctx.ReplyToQuoteText.trim() } : {}),
    inline,
    ...(quotedMedia?.path ? { mediaPath: quotedMedia.path } : {}),
    ...(quotedMedia?.contentType ? { mediaType: quotedMedia.contentType } : {}),
    ...(quotedMedia && "fileName" in quotedMedia && quotedMedia.fileName
      ? { mediaName: quotedMedia.fileName }
      : {}),
  };
}

/** The quoted body carried inline by this message, or undefined for an ID-only quote. */
function findInlineQuoteBody(full: WeixinMessage): string | undefined {
  const item = full.item_list?.find((i) => i.ref_msg);
  return item ? inlineQuoteBody(item) : undefined;
}

/** Everything the provider needs to know about this turn, derived from the prepared context. */
function buildRequest(full: WeixinMessage, ctx: WeixinMsgContext, deps: ExternalDispatchDeps) {
  const mediaPaths = ctx.MediaPaths ?? (ctx.MediaPath ? [ctx.MediaPath] : []);
  const mediaTypes = ctx.MediaTypes ?? (ctx.MediaPath ? [ctx.MediaType] : []);
  const quoted = buildQuotedMessage(full, ctx);

  return {
    from: full.from_user_id ?? "",
    body: ctx.Body ?? "",
    contextToken: ctx.context_token,
    ...(mediaPaths[0] ? { mediaPath: mediaPaths[0] } : {}),
    ...(mediaPaths[0] ? { mediaType: mediaTypes[0] ?? "application/octet-stream" } : {}),
    accountId: deps.accountId,
    ...(quoted ? { quoted } : {}),
  };
}

/**
 * Deliver one provider reply to WeChat.
 *
 * A reply may carry text, a media URL, or both. Media always becomes its own
 * message (the protocol's `item_list` carries exactly one item), so text+image
 * arrives as two WeChat messages — the same split the gateway path produces.
 */
async function deliverReply(
  response: ExternalReplyResponse,
  request: ReturnType<typeof buildRequest>,
  ctx: WeixinMsgContext,
  deps: ExternalDispatchDeps,
): Promise<void> {
  const replyText = response.text?.trim() ?? "";
  const replyMediaUrl = response.mediaUrl?.trim() ?? "";

  if (!replyText && !replyMediaUrl) {
    logger.info(`[external-provider] provider returned empty reply, nothing to send`);
    return;
  }

  const runId = generateId("run");
  const sendingResult = await applyWeixinMessageSendingHook({
    to: ctx.To,
    text: replyText,
    accountId: deps.accountId,
    mediaUrl: replyMediaUrl || undefined,
    runId,
  });
  if (sendingResult.cancelled) {
    logger.info(`[external-provider] outbound cancelled by message_sending hook to=${ctx.To}`);
    return;
  }

  const filter = new StreamingMarkdownFilter();
  const text = filter.feed(sendingResult.text) + filter.flush();

  const sendOpts = {
    baseUrl: deps.baseUrl,
    token: deps.token,
    contextToken: request.contextToken,
    accountId: deps.accountId,
    runId,
  };

  if (!replyMediaUrl) {
    await sendMessageWeixin({ to: ctx.To, text, opts: sendOpts });
    emitWeixinMessageSent({ to: ctx.To, content: text, success: true, accountId: deps.accountId, runId });
    logger.info(`[external-provider] text sent OK to=${ctx.To}`);
    return;
  }

  const local = resolveAllowedLocalMediaPath(replyMediaUrl);
  if ("rejected" in local) {
    if (replyMediaUrl.includes("://") && !replyMediaUrl.startsWith("file://")) {
      if (/^https?:\/\//.test(replyMediaUrl)) {
        logger.debug(`[external-provider] downloading remote mediaUrl=${replyMediaUrl.slice(0, 80)}`);
        const filePath = await downloadRemoteImageToTemp(replyMediaUrl, MEDIA_OUTBOUND_TEMP_DIR);
        await sendWeixinMediaFile({
          filePath,
          to: ctx.To,
          text,
          opts: sendOpts,
          cdnBaseUrl: deps.cdnBaseUrl,
        });
      } else {
        logger.warn(`[external-provider] unrecognised mediaUrl scheme, sending text only`);
        await sendMessageWeixin({ to: ctx.To, text, opts: sendOpts });
      }
    } else {
      // A local path the provider named but that sits outside the plugin's media
      // roots is an exfiltration attempt (or a bug). Refuse the media and tell the
      // user the text still arrived, rather than reading an arbitrary file.
      logger.error(
        `[external-provider] refusing local media outside allowed roots: ${local.rejected} to=${ctx.To}`,
      );
      await sendMessageWeixin({ to: ctx.To, text, opts: sendOpts });
    }
  } else {
    await sendWeixinMediaFile({
      filePath: local.path,
      to: ctx.To,
      text,
      opts: sendOpts,
      cdnBaseUrl: deps.cdnBaseUrl,
    });
  }

  emitWeixinMessageSent({ to: ctx.To, content: text, success: true, accountId: deps.accountId, runId });
  logger.info(`[external-provider] media sent OK to=${ctx.To}`);
}

/**
 * Set the typing indicator around one provider request.  Both calls are
 * fire-and-forget: a typing failure must never block the actual reply.
 */
function withTyping(
  to: string,
  deps: ExternalDispatchDeps,
  run: () => Promise<void>,
): Promise<void> {
  if (!deps.typingTicket) return run();
  const typing = (status: typeof TypingStatus.TYPING | typeof TypingStatus.CANCEL) =>
    sendTyping({
      baseUrl: deps.baseUrl,
      token: deps.token,
      body: {
        ilink_user_id: to,
        typing_ticket: deps.typingTicket!,
        status,
      },
    }).catch((err: unknown) => deps.log(`[weixin] typing error: ${String(err)}`));

  return typing(TypingStatus.TYPING)
    .then(run)
    .finally(() => void typing(TypingStatus.CANCEL));
}

/**
 * Hand a prepared inbound message to the external provider and deliver the reply.
 * Async providers answer through the callback registry instead of returning text.
 */
export async function dispatchToExternalProvider(
  full: WeixinMessage,
  ctx: WeixinMsgContext,
  deps: ExternalDispatchDeps,
): Promise<void> {
  const request = buildRequest(full, ctx, deps);

  logger.info(
    `[external-provider] dispatch: provider=${deps.replyProvider.type} to=${request.from} ` +
      `bodyLen=${request.body.length} media=${request.mediaPath ? "present" : "none"} ` +
      `quoted=${request.quoted ? "present" : "none"}`,
  );

  let response: ExternalReplyResponse = {};
  let preRegisteredRequestId: string | undefined;
  let asyncContextPreRegistered = false;

  await withTyping(request.from, deps, async () => {
    try {
      response = await deps.replyProvider.generateReply({
        ...request,
        // Pre-register the callback context before the POST goes out so an external
        // server that calls back before (or concurrently with) the ACK still matches.
        onAsyncRequestId: (requestId) => {
          asyncContextPreRegistered = true;
          preRegisteredRequestId = requestId;
          callbackRegistry.register(requestId, {
            to: request.from,
            baseUrl: deps.baseUrl,
            token: deps.token ?? "",
            contextToken: request.contextToken,
            accountId: deps.accountId,
            cdnBaseUrl: deps.cdnBaseUrl,
          });
          logger.info(
            `[external-provider] async: pre-registered callback context requestId=${requestId}`,
          );
        },
      });
    } catch (err) {
      logger.error(`[external-provider] generateReply threw: ${String(err)}`);
      response = { text: "⚠️ 消息处理失败，请稍后再试。" };
    }
  });

  if (asyncContextPreRegistered && !response.pendingCallbackId && preRegisteredRequestId) {
    // The provider pre-registered a context but then failed; drop the orphan so a
    // late callback cannot deliver a reply the user was already told about.
    callbackRegistry.remove(preRegisteredRequestId);
    logger.info(
      `[external-provider] async: removed pre-registered context after error requestId=${preRegisteredRequestId}`,
    );
  }

  if (response.pendingCallbackId) {
    if (!asyncContextPreRegistered) {
      callbackRegistry.register(response.pendingCallbackId, {
        to: request.from,
        baseUrl: deps.baseUrl,
        token: deps.token ?? "",
        contextToken: request.contextToken,
        accountId: deps.accountId,
        cdnBaseUrl: deps.cdnBaseUrl,
      });
    }
    logger.info(
      `[external-provider] async: registered pending callback requestId=${response.pendingCallbackId} to=${request.from}`,
    );
    return;
  }

  try {
    await deliverReply(response, request, ctx, deps);
  } catch (err) {
    emitWeixinMessageSent({
      to: ctx.To,
      content: response.text ?? "",
      success: false,
      error: String(err),
      accountId: deps.accountId,
    });
    logger.error(`[external-provider] send FAILED to=${ctx.To} err=${String(err)}`);
    throw err;
  }
}

/** Re-exported so the monitor can log the provider identity without importing providers/. */
export function externalProvidertypeLabel(provider: { type: string }): string {
  return provider.type;
}
