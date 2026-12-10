# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A fork of Tencent's `@tencent-weixin/openclaw-weixin` (version `2.4.10-fork.1`) that supports two deployment modes from one codebase:

1. **OpenClaw channel plugin** — registered by the `openclaw` gateway via `index.ts`; the gateway supplies a `channelRuntime` used for AI dispatch.
2. **Standalone server** — `src/server/index.ts` runs a plain Node.js long-poll process with no OpenClaw gateway, forwarding messages to an external REST/WebSocket service (`replyProvider`).

Both modes share the same protocol client, media pipeline, and `processOneMessage` core.

## Commands

```bash
npm install
npm run build        # clean + tsc -> dist/
npm run typecheck    # tsc --noEmit
npm run clean
npm test             # vitest run --coverage
```

## Versioning

See `VERSIONING.md` for the full rules. In short: the version is `<upstream-version>-fork.<n>`, the counter resets to `1` on every upstream sync, and it must match in `package.json`, `openclaw.plugin.json`, and `ilink-wechat.json`. Fork-only deltas are listed there so the next sync can find them without re-deriving the diff.

There are focused Vitest files for the provider factory, callback registry, callback server, outbound hooks, and monitor provider resolution. Run one with `npx vitest run path/to/file.test.ts`.

Standalone mode:

```bash
npm run login        # build + QR login, saves credentials
npm run serve        # build + start long-poll server (equivalent to `start`)
node dist/src/server/index.js help   # CLI usage
```

Plugin mode (requires the `openclaw` CLI):

```bash
openclaw channels login --channel openclaw-weixin
openclaw gateway restart
```

## Architecture

### Entry points

- `index.ts` — OpenClaw plugin entry. Calls `assertHostCompatibility()` first, then `api.registerChannel({ plugin: weixinPlugin })`.
- `src/channel.ts` — the `ChannelPlugin` definition: account config/auth (`config`, `auth`, `gateway.startAccount`), outbound text/media sending, status. `startAccount` lazy-imports `src/monitor/monitor.ts` deliberately (see constraints).
- `src/server/index.ts` — standalone CLI (`login` / `start` / `help`), config loading, account resolution, per-account provider creation, shared callback server, parallel monitors.

### Message flow

Both monitors run the same loop:

`getUpdates` long-poll (`src/api/api.ts`) → save sync cursor (`src/storage/sync-buf.ts`) → `processOneMessage()` (`src/messaging/process-message.ts`) → authorization → media download/decrypt → dispatch → send.

Upstream 2.4.10 splits authorization into `src/messaging/authorization.ts` and dispatch options into `src/messaging/dispatch-options.ts`, and restores quoted messages through the SQLite-backed `src/messaging/quote-store.ts`.

`processOneMessage` branches on `deps.replyProvider`:

- **External provider set** → `dispatchWithExternalProvider()` (REST/WS reply, or async callback registration).
- **No provider** → OpenClaw path: `channelRuntime.routing.resolveAgentRoute` → `recordInboundSession` → `dispatchReplyFromConfig`, with typing indicators, reply-progress messages, and markdown filtering.

The two monitors differ only in their environment:

- `src/monitor/monitor.ts` (`monitorWeixinProvider`) — gateway mode; requires `channelRuntime`; uses OpenClaw command/pairing authorization.
- `src/server/standalone-monitor.ts` (`runStandaloneMonitor`) — no `channelRuntime`; requires a `replyProvider`; uses a file-based allowFrom list; saves media to `os.tmpdir()/ilink-wechat/media/`.

### Reply providers

`src/providers/`:

- `types.ts` — `ReplyProvider`, `ExternalReplyRequest`, `ExternalReplyResponse` (`pendingCallbackId` signals async mode).
- `index.ts` — `createReplyProvider(cfg)` returns `undefined` for missing/`"openclaw"` (use OpenClaw dispatch), else `RestReplyProvider` or `WsReplyProvider`. Invalid config throws.
- `external-api-provider.ts` — REST `sync`/`async` (`requestFormat`: `simple` | `openai`) and WebSocket (Node ≥22 global `WebSocket`, `authMode`: `query` | `message` | `both`). Failure replies are tagged `[FB-n]`.
- `callback-registry.ts` — in-memory map `requestId → send context`; 10-minute TTL, 30s cleanup. `get()` intentionally does **not** consume, so one `requestId` supports multiple callbacks (multi-turn/multi-message replies).
- `../server/callback-server.ts` — HTTP endpoint for async replies; accepts `text`, `mediaUrl`, and `mediaUrls[]`; shares one registry and one server across all standalone accounts.

### Media pipeline

- Inbound: `src/media/media-download.ts` + `src/cdn/pic-decrypt.ts` download and decrypt CDN media (AES-128-ECB), then `src/media/silk-transcode.ts` converts voice silk → WAV. Saved via `channelRuntime.media.saveMediaBuffer` (gateway) or `standaloneMediaSave` (standalone).
- Outbound: `src/messaging/send-media.ts` routes by MIME: image/video/file → `src/cdn/upload.ts` (`getUploadUrl` → AES encrypt → CDN upload) → `src/messaging/send.ts` builds the `sendmessage` item. Remote `mediaUrl`s are downloaded to temp first.

### State and accounts

State root: `OPENCLAW_STATE_DIR` / `CLAWDBOT_STATE_DIR` / `~/.openclaw` (`src/storage/state-dir.ts`). Under `<state>/openclaw-weixin/`:

- `accounts.json` — index of registered account IDs.
- `accounts/<accountId>.json` — `{ token, baseUrl, userId }` (mode 0600).
- `accounts/<accountId>.sync.json` — `get_updates_buf` cursor.
- `accounts/<accountId>.context-tokens.json` — per-user context tokens (required on outbound sends).

AllowFrom lists live at `<state>/credentials/openclaw-weixin-<accountId>-allowFrom.json` (`src/auth/pairing.ts`).

Account IDs are normalized (`normalizeAccountId`, e.g. `hex@im.bot` → `hex-im-bot`) for filesystem safety; `deriveRawAccountId()` provides a legacy filename fallback. `clearStaleAccountsForUserId()` removes older accounts bound to the same WeChat user after re-login.

`src/api/session-guard.ts`: server errcode `-14` (stale token) pauses all API calls for that account for one hour; `assertSessionActive()` guards outbound sends.

### Configuration

- Plugin mode: `~/.openclaw/openclaw.json` → `channels.openclaw-weixin` (schema in `src/config/config-schema.ts`; provider section is parsed separately by `createReplyProvider`).
- Standalone mode, in priority order: `ILINK_CONFIG`, `./ilink-wechat.json`, then `<state>/openclaw.json`. From `openclaw.json` it reads `channels.openclaw-weixin.provider` plus top-level `accountId`/`accounts`. Standalone format: `{ provider, accountId?, accounts?: [{ accountId, provider? }] }`. In multi-account mode each account gets its own monitor/provider; the async callback server is shared.

Runtime env vars: `OPENCLAW_STATE_DIR`, `OPENCLAW_LOG_LEVEL` (`TRACE|DEBUG|INFO|WARN|ERROR`, default INFO), `ILINK_CONFIG`, `OPENCLAW_CONFIG`, `OPENCLAW_OAUTH_DIR`.

### Logging

`src/util/logger.ts` writes JSON lines to `<tmp>/openclaw-YYYY-MM-DD.log` (same file/format as other OpenClaw channels); `logger.withAccount(id)` prefixes `[accountId]`. `logger.getLogFilePath()` is surfaced at startup.

## Constraints and gotchas

- **Node ≥22.13.0** required (global `fetch`/`WebSocket`, plus `node:sqlite` for the quote store). Quote caching degrades gracefully when `node:sqlite` is unavailable.
- ESM project (`"type": "module"`, NodeNext): all relative imports use `.js` extensions; TypeScript `strict` is **off**.
- Upstream 2.4.10 uses the newer Plugin SDK subpaths (`channel-message`, `temp-path`, `config-mutation`, `channel-ingress-runtime`, `channel-outbound`); do not reintroduce `channel-runtime` or `infra-runtime` in new code.
- **Do not eagerly import the monitor chain at plugin registration.** `channel.ts` lazy-imports `monitor/monitor.js` inside `startAccount`; `process-message.ts` lazy-imports command-auth helpers. Eager imports cause plugin/provider registry re-entrance on gateway startup (see CHANGELOG 2.1.7).
- `assertHostCompatibility()` rejects hosts older than `2026.3.22`, while `package.json` declares peer `openclaw >=2026.5.12` — the stricter runtime contract is the package peer range.
- `src/runtime.ts` no longer exists; the gateway injects `channelRuntime` through `ChannelGatewayContext`.
- Standalone mode rejects `provider.type === "openclaw"`; it needs `rest` or `ws`.
- Sends warn but proceed without a `contextToken`; routing quality depends on the token being cached from inbound messages.
- Slash commands are intercepted before the AI/provider path: `/echo <text>` and `/toggle-debug` (`src/messaging/slash-commands.ts`).
- Async callbacks are in-memory only; a process restart drops pending `requestId`s (accepted trade-off per ROADMAP).
- `src/compat.ts`, `src/api/api.ts` read the package's own `package.json` (`ilink_appid`, `version`) to build protocol headers — keep those fields intact.
