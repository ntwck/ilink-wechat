/**
 * Standalone callback HTTP server.
 *
 * Listens for POST requests from the external server and forwards the reply to
 * the WeChat user via sendMessageWeixin.
 *
 * Expected request format (POST <callbackPath>):
 *   Content-Type: application/json
 *   Authorization: <callbackAuthToken>   (optional, when configured)
 *
 *   {
 *     "requestId": "<id returned in the original POST to the external server>",
 *     "text": "Reply text to send to the user",
 *     "mediaUrl": "optional — single media URL (backward compatible)",
 *     "mediaUrls": ["optional", "array of media URLs for multi-file support"]
 *   }
 *
 * Response:
 *   200 OK:   { "ok": true }
 *   400:      { "ok": false, "error": "..." }  — malformed body
 *   401:      { "ok": false, "error": "unauthorized" }
 *   404:      { "ok": false, "error": "unknown or expired requestId" }
 *   405:      { "ok": false, "error": "method not allowed" }
 *   500:      { "ok": false, "error": "..." }  — internal error
 */

import http from "node:http";
import path from "node:path";

import { resolvePreferredOpenClawTmpDir } from "openclaw/plugin-sdk/temp-path";

import { callbackRegistry } from "../providers/callback-registry.js";
import { sendMessageWeixin } from "../messaging/send.js";
import { sendWeixinMediaFile } from "../messaging/send-media.js";
import { downloadRemoteImageToTemp } from "../cdn/upload.js";
import { logger } from "../util/logger.js";
import { resolveAllowedLocalMediaPath } from "../media/media-path-guard.js";

const MEDIA_OUTBOUND_TEMP_DIR = path.join(resolvePreferredOpenClawTmpDir(), "weixin/media/outbound-temp");

function isLocalFilePath(mediaUrl: string): boolean {
  return !mediaUrl.includes("://") || mediaUrl.startsWith("file://");
}


export type CallbackServerConfig = {
  /** Port to listen on (default: 8765). */
  port?: number;
  /** Interface to bind (default: 127.0.0.1). Set "0.0.0.0" to accept remote callbacks. */
  host?: string;
  /** URL path to accept callbacks on (default: "/callback"). */
  path?: string;
  /**
   * When set, every request must include "Authorization: <callbackAuthToken>" header.
   * Requests without this header receive 401. Required in async mode: startup
   * throws when it is missing (the endpoint can forge replies if unauthenticated).
   */
  authToken?: string;
};

export type CallbackServerHandle = {
  close(): Promise<void>;
};

const DEFAULT_PORT = 8765;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PATH = "/callback";

/**
 * Start the callback HTTP server.  Returns a handle that can be used to shut it down.
 */
export function startCallbackServer(cfg: CallbackServerConfig = {}): CallbackServerHandle {
  const port = cfg.port ?? DEFAULT_PORT;
  const host = cfg.host?.trim() || DEFAULT_HOST;
  const cbPath = cfg.path ?? DEFAULT_PATH;
  const authToken = cfg.authToken?.trim() || undefined;

  if (!authToken) {
    throw new Error(
      "[callback-server] refusing to start without callbackAuthToken: an unauthenticated " +
        "callback endpoint lets any network peer forge replies and deliver local files. " +
        "Set provider.callbackAuthToken.",
    );
  }

  callbackRegistry.startCleanup();

  const server = http.createServer((req, res) => {
    const respond = (status: number, body: unknown): void => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      });
      res.end(payload);
    };

    // Only accept POST on the configured path.
    if (req.method !== "POST") {
      respond(405, { ok: false, error: "method not allowed" });
      return;
    }
    if (req.url?.split("?")[0] !== cbPath) {
      respond(404, { ok: false, error: "not found" });
      return;
    }

    // Auth check.
    // authToken is guaranteed non-empty (startup refuses without it), so auth is
    // always enforced here — never skip the check.
    {
      const incoming = req.headers["authorization"]?.trim() ?? "";
      if (incoming !== authToken) {
        respond(401, { ok: false, error: "unauthorized" });
        return;
      }
      logger.debug(`[callback-server] auth OK`);
    }

    // Read body.
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Record<string, unknown>;
      } catch {
        respond(400, { ok: false, error: "invalid JSON body" });
        return;
      }
      logger.debug(`[callback-server] body parsed: keys=[${Object.keys(body).join(",")}]`);

      const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
      if (!requestId) {
        respond(400, { ok: false, error: "missing requestId" });
        return;
      }

      const replyText = typeof body.text === "string" ? body.text.trim() : "";
      const mediaUrl = typeof body.mediaUrl === "string" ? body.mediaUrl.trim() : "";
      const mediaUrlsRaw = Array.isArray(body.mediaUrls) ? body.mediaUrls : [];
      const mediaUrls = mediaUrlsRaw.filter((u: unknown): u is string => typeof u === "string" && u.trim() !== "");
      const allMediaUrls = mediaUrl ? [mediaUrl, ...mediaUrls] : mediaUrls;

      if (!replyText && allMediaUrls.length === 0) {
        respond(400, { ok: false, error: "text or mediaUrl(s) is required" });
        return;
      }

      logger.debug(
        `[callback-server] looking up requestId=${requestId} registry_size=${callbackRegistry.size()}`,
      );
      const ctx = callbackRegistry.get(requestId);
      if (!ctx) {
        logger.warn(`[callback-server] unknown or expired requestId=${requestId}`);
        respond(404, { ok: false, error: "unknown or expired requestId" });
        return;
      }

      logger.info(
        `[callback-server] delivering async reply: requestId=${requestId} to=${ctx.to} textLen=${replyText.length} mediaCount=${allMediaUrls.length}`,
      );

      // Fire-and-forget: send the reply to WeChat.
      Promise.resolve()
        .then(async () => {
          const sendOpts = {
            baseUrl: ctx.baseUrl,
            token: ctx.token,
            contextToken: ctx.contextToken,
          };

          if (allMediaUrls.length > 0) {
            let sentCount = 0;
            for (const url of allMediaUrls) {
              const caption = sentCount === 0 ? (replyText || "") : "";

              let filePath: string;
              if (isLocalFilePath(url)) {
                const local = resolveAllowedLocalMediaPath(url);
                if ("rejected" in local) {
                  // Arbitrary local paths are an exfiltration risk; only the
                  // plugin's own media roots may be read and uploaded.
                  logger.error(
                    `[callback-server] refusing local media outside allowed roots: ${local.rejected} requestId=${requestId}`,
                  );
                  continue;
                }
                filePath = local.path;
                logger.debug(`[callback-server] local media file=${filePath}`);
              } else if (url.startsWith("http://") || url.startsWith("https://")) {
                logger.debug(`[callback-server] downloading remote media=${url.slice(0, 80)}`);
                filePath = await downloadRemoteImageToTemp(url, MEDIA_OUTBOUND_TEMP_DIR);
                logger.debug(`[callback-server] remote media downloaded to=${filePath}`);
              } else {
                logger.warn(`[callback-server] unsupported mediaUrl scheme: ${url.slice(0, 80)}, skipping`);
                continue;
              }

              await sendWeixinMediaFile({
                filePath,
                to: ctx.to,
                text: caption,
                opts: sendOpts,
                cdnBaseUrl: ctx.cdnBaseUrl,
              });
              sentCount += 1;
              logger.info(`[callback-server] media[${sentCount}/${allMediaUrls.length}] sent OK to=${ctx.to} requestId=${requestId}`);
            }
          } else if (replyText) {
            await sendMessageWeixin({
              to: ctx.to,
              text: replyText,
              opts: sendOpts,
            });
            logger.info(`[callback-server] text sent OK to=${ctx.to} requestId=${requestId}`);
          }
        })
        .catch((err: unknown) => {
          logger.error(`[callback-server] failed to send reply to=${ctx.to}: ${String(err)}`);
        });

      respond(200, { ok: true });
    });

    req.on("error", (err: Error) => {
      logger.error(`[callback-server] request error: ${String(err)}`);
    });
  });

  server.on("error", (err) => {
    logger.error(`[callback-server] listen or runtime error: ${String(err)}`);
    process.stderr.write(`\n❌ callback server error on ${host}:${port}: ${String(err)}\n`);
  });

  server.listen(port, host, () => {
    logger.info(`[callback-server] listening on ${host}:${port} path=${cbPath}`);
    process.stdout.write(`   callback: http://${host}:${port}${cbPath}\n`);
  });

  return {
    close(): Promise<void> {
      callbackRegistry.stopCleanup();
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
