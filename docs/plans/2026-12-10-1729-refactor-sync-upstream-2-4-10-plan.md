---
title: Sync Upstream 2.4.10 - Plan
type: refactor
date: 2026-12-10
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Sync Upstream 2.4.10 - Plan

## Goal Capsule

- **Objective:** The fork runs on official 2.4.10 behavior while every existing standalone capability still works: single-account and multi-account serving, REST sync/async callbacks with media, and WebSocket auth modes. Gateway-mode external provider routing is adopted from upstream 2.4.10 and verified here.
- **Means:** Branch from `upstream/sync-2.4.10` and re-apply the fork's deltas as narrow patches rather than resolving the 20-file merge (KTD1, KTD2).
- **Authority:** Requirements in this Product Contract win on behavior; KTDs win on mechanism; upstream 2.4.10 source wins wherever the fork has no delta.
- **Execution profile:** One branch and one PR-equivalent delivery; units land as sequential commits. No separate PRs.
- **Stop conditions:** Stop and report if the upstream branch's commit `601cc21` no longer matches the verified tree, if a port forces a product-behavior change, or if a compile failure cannot be resolved without dropping a requirement.
- **Who finishes:** `ce-work` in this session, followed by `ce-code-review` and delivery of the diff summary.

---

## Product Contract

### Summary

Adopt the official 2.4.10 codebase through the upstream fork branch, then restore the fork's standalone, multi-account, async-callback-media, and WebSocket-auth features on top. The result is one codebase that tracks upstream 2.4.10 and keeps the fork's deployment modes.

### Problem Frame

The fork sits on the 2.4.6 sync. Official 2.4.7–2.4.10 fix plugin-SDK compatibility with OpenClaw 2026.8–2026.10, bind `dispatchReplyFromConfig` to the published model runtime, and add SQLite-backed quote reconstruction. A direct merge of `sync-2.4.10` into the fork conflicts in 20 files because both sides independently re-implemented standalone mode from the same base (`c04b107`). The upstream branch is already verified as official 2.4.10 plus a thin standalone scaffold, so using it as the base avoids repeating that work.

### Requirements

**Baseline**

- R1. Core protocol, channel, auth, media, quote-store, typing, and dispatch code match official 2.4.10, including the new SDK subpaths (`channel-message`, `temp-path`, `config-mutation`, `channel-ingress-runtime`, `channel-outbound`).
- R2. `src/runtime.ts` is removed; no remaining import references it.
- R3. The package reports version `2.4.10-fork.1`, keeps `ilink_appid: "bot"`, and declares Node `>=22.13.0`.

**Standalone behavior**

- R4. `login`, `start`, and `help` work with the existing config resolution order: `ILINK_CONFIG`, `./ilink-wechat.json`, then `<state>/openclaw.json`.
- R5. Multi-account mode accepts `accounts[]` with optional per-account `provider`, starts one monitor per account, and shares one async callback server across all accounts.
- R6. Single-account mode still works through `accountId` or automatic selection when exactly one account is registered.
- R7. The standalone server calls `notifyStart` per account at startup and `notifyStop` per account at shutdown, and handles `alreadyConnected` QR results without failing.
- R8. REST async callbacks preserve `text`, `mediaUrl`, and `mediaUrls[]` delivery, including `cdnBaseUrl` in the registry entry.
- R9. Callback registry behavior is preserved: 10-minute TTL, 30-second cleanup, multi-consume `get()` semantics, and explicit `remove()` on failed async ACKs.
- R10. WebSocket provider supports `authMode` `query`, `message`, and `both`, and the factory forwards it.

**Gateway behavior**

- R11. Gateway mode resolves `channels.openclaw-weixin.provider` and routes inbound replies to the external provider when configured; this behavior is adopted from upstream 2.4.10 and is new to the fork.
- R12. Outbound hooks degrade safely in standalone mode: absence of a gateway hook runner must not throw or block sending.

**Quality and handoff**

- R13. `npm run typecheck` and `npm run build` succeed, and focused tests cover the provider factory, WebSocket auth modes, callback registry, callback server, multi-account resolution, outbound hooks, and monitor provider resolution.
- R14. Documentation reflects 2.4.10, Node 22.13, quote-store, the new SDK import paths, and multi-account usage.

### Success Criteria

- Typecheck, focused tests, and build all exit zero on a clean `npm install`.
- A two-account standalone config starts two monitors and one callback listener, then shuts down cleanly.
- The plugin entry imports successfully and registers channel `openclaw-weixin`.
- No fork capability from R4–R12 is absent after the sync.

### Scope Boundaries

- **Out of scope:** 3.0.0-beta features (real-name auth, inbound journal/batcher, `undici`), publishing to npm, rewriting `feature/standalone-multi-account` history, new protocol endpoints, and a gateway end-to-end run against a live OpenClaw host.
- **Deferred to follow-up work:** A full integration test against a real WeChat account and live external provider.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Use `upstream/sync-2.4.10` at commit `601cc21` as the base** instead of rebuilding a base from the npm tarball. (session-settled: user-directed — chosen over re-deriving official 2.4.10 plus standalone from scratch: the branch is byte-verified as official 2.4.10 plus three small adaptation files and the `server`/`providers` directories.)
- KTD2. **Take upstream files wholesale for core code and re-apply fork deltas as targeted patches.** The fork deltas are confined to `src/providers/*`, `src/server/callback-server.ts`, two `cdnBaseUrl` lines in `process-message.ts`, the multi-account logic in `src/server/index.ts`, and the standalone-safe hook loader.
- KTD3. **Keep the fork's dynamic hook loader** in `src/messaging/outbound-hooks.ts`. Official 2.4.10 imports `getGlobalHookRunner()` statically; the fork version loads hook modules defensively so standalone mode has no gateway runtime dependency.
- KTD4. **Keep upstream's `process-message.ts` structure** (authorization, dispatch options, quote-store, typing factory) and add only the `cdnBaseUrl` registry fields. Do not reintroduce the older 2.1.8-shaped provider block.
- KTD5. **Keep upstream's `channel.ts`, `monitor.ts`, and `reply-progress-sender.ts`** because they already contain outbound hooks, `notifyStart`/`notifyStop`, provider resolution, and `accountId` propagation. The fork has no unique delta in these files.
- KTD6. **Add focused Vitest files** for the provider factory, WebSocket auth modes, callback registry, callback server, multi-account resolution, outbound hooks, and monitor provider resolution. This is the only new test harness; no broad coverage expansion.

### High-Level Technical Design

```mermaid
flowchart LR
  BASE["c04b107<br/>common base"]
  UP["upstream/sync-2.4.10<br/>601cc21<br/>official 2.4.10 + standalone"]
  FORK["HEAD<br/>2.4.6 + fork features"]
  NEW["feature/sync-2.4.10-fork<br/>target"]

  BASE --> UP
  BASE --> FORK
  UP --> NEW
  FORK -. "narrow deltas only" .-> NEW
```

| Area | Source of truth | Action |
|---|---|---|
| `src/api`, `src/auth`, `src/cdn`, `src/media`, `src/messaging` core | Upstream | Take wholesale |
| `src/messaging/process-message.ts` | Upstream + fork | Take upstream, add `cdnBaseUrl` to two registry calls |
| `src/messaging/outbound-hooks.ts` | Fork | Keep dynamic loader, verify against upstream API |
| `src/monitor/monitor.ts`, `src/channel.ts`, `reply-progress-sender.ts` | Upstream | Take wholesale |
| `src/providers/*` | Fork | Apply `c04b107..HEAD` diff (upstream left these unchanged) |
| `src/server/callback-server.ts` | Fork | Apply `c04b107..HEAD` diff |
| `src/server/index.ts` | Both | Start from upstream 2.4.10, re-apply multi-account logic |
| `src/server/standalone-monitor.ts` | Upstream | Take wholesale (already has abort, stale-token, classification) |
| `package.json`, docs | Both | New version, upstream scripts, updated docs |

### Assumptions

- The upstream branch stays at `601cc21`; if it moves, re-run the byte-level comparison before porting.
- The fork's existing branch is preserved; the sync lands on a new branch, so no history rewrite is required.
- Minimal focused tests are acceptable even though the repository currently has none.
- A live WeChat/OpenClaw end-to-end run is out of scope; compile, unit, and process-start smoke checks are the accepted proof.

### Risks & Dependencies

- **SDK import drift:** Official 2.4.10 renamed several SDK subpaths. Taking upstream files wholesale mitigates this; any fork-only file that still imports `infra-runtime` or `channel-runtime` must be updated.
- **Multi-account port regression:** Starting from upstream's single-account server could silently drop `accounts[]` or per-account providers. U3 carries an explicit checklist and a two-account smoke.
- **Node runtime:** `quote-store` uses `node:sqlite`; the build machine has Node 24.23.0, which satisfies `>=22.13.0`.
- **Lockfile churn:** `package-lock.json` must be regenerated from the upstream dependency set, not merged.
- **Upstream branch status:** `sync-2.4.10` is a branch (PR #7), not merged into upstream `main`. Pinning the commit keeps the work reproducible.
- **Base verification reproducibility:** the pinned base is `https://github.com/ntwck/ilink-wechat.git` at `601cc21`. If that base is ever questioned, re-fetch the branch and compare it against the `@tencent-weixin/openclaw-weixin@2.4.10` npm tarball; the only expected deltas are the three adaptation files and the `server`/`providers` directories.

---

## Implementation Units

### U1. Create the sync branch and adopt the upstream baseline

- **Goal:** Establish `feature/sync-2.4.10-fork` from `upstream/sync-2.4.10` and make the tree buildable before any fork deltas.
- **Requirements:** R1, R2, R3
- **Dependencies:** None
- **Files:** `package.json`, `package-lock.json`, `tsconfig.json`
- **Approach:**
  - Create a new branch from the pinned upstream commit; do not rewrite the existing branch.
  - Set the version to `2.4.10-fork.1` and keep the upstream description plus a fork note.
  - Regenerate the lockfile from the upstream dependency set.
  - Confirm `src/runtime.ts` is absent on the upstream base (R2 is already satisfied) and that no imports reference it.
  - Run typecheck before adding fork code so baseline failures are separated from port failures.
- **Patterns to follow:** Upstream `package.json` scripts (`test:unit`, `ci`, `clean`) and `engines.node`.
- **Test scenarios:**
  - A fresh install resolves all dependencies and produces a lockfile without conflict markers.
  - Typecheck passes on the untouched upstream baseline.
  - Searching the tree for `runtime.js` or `runtime.ts` returns no live imports.
- **Verification:** The baseline branch typechecks and builds before any fork patch is applied.

### U2. Port provider and callback features

- **Goal:** Restore async-callback media, registry cleanup semantics, and WebSocket auth modes on top of upstream's process-message structure.
- **Requirements:** R8, R9, R10
- **Dependencies:** U1
- **Files:** `src/providers/callback-registry.ts`, `src/providers/external-api-provider.ts`, `src/providers/index.ts`, `src/server/callback-server.ts`, `src/messaging/process-message.ts`
- **Approach:**
  - Apply the fork diff from the common base for `src/providers/*` and `callback-server.ts`; upstream did not modify these files, so the patch should be narrow.
  - In upstream's `process-message.ts`, add `cdnBaseUrl: deps.cdnBaseUrl` to both `callbackRegistry.register()` calls. Keep upstream's authorization, quote-store, typing, and dispatch code intact.
  - Confirm `createReplyProvider` forwards `authMode` to `WsReplyProvider`.
- **Patterns to follow:** Existing `RestReplyProvider` async pre-registration and `callbackRegistry.get()` non-consuming lookup.
- **Test scenarios:**
  - Registry stores and returns a context containing `cdnBaseUrl`; a second `get()` with the same ID still returns it before TTL expiry.
  - An expired entry is evicted on `get()` and during `cleanup()`.
  - `createReplyProvider({ type: "ws", authMode: "message", ... })` returns a provider that sends the token in the message payload.
  - Callback server accepts `mediaUrls` and sends each media item with a caption only on the first.
- **Verification:** Focused tests pass; `process-message.ts` still compiles against the upstream dispatch API.

### U3. Port multi-account standalone serving

- **Goal:** Restore `accounts[]` multi-account operation while retaining upstream 2.4.10's standalone improvements.
- **Requirements:** R4, R5, R6, R7
- **Dependencies:** U1
- **Files:** `src/server/index.ts`, `ilink-wechat.multi-account.example.json`
- **Approach:**
  - Start from upstream's `server/index.ts`, which already handles `notifyStart`/`notifyStop`, abort-driven shutdown, and `alreadyConnected`.
  - Re-apply the fork's `accounts[]` resolution: normalize IDs, load per-account credentials, apply per-account provider overrides, and fall back to the top-level provider.
  - Start one monitor per resolved account in parallel; share one callback server when any provider is async.
  - Issue `notifyStart` per account and `notifyStop` per account during shutdown.
  - Log one startup line per account with its resolved provider type and endpoint, and log each `notifyStart`/`notifyStop` outcome, so the smoke can assert per-account routing.
  - Keep the existing single-account and auto-select paths.
- **Patterns to follow:** Fork commit `7968668` multi-account resolution; upstream `resolveAccountId` and shutdown handling.
- **Test scenarios:**
  - A config with two accounts and one per-account provider resolves both accounts and assigns the override to the second.
  - A config with multiple registered accounts but no `accounts[]` or `accountId` exits with a message listing the available IDs.
  - A config with exactly one registered account and no `accountId` selects it automatically.
  - Two async accounts start one callback listener, not two.
  - `notifyStart` is called once per account; shutdown calls `notifyStop` for each.
- **Verification:** A temporary state directory with two fake account files starts two monitors, logs both account IDs, and shuts down on SIGINT.

### U4. Reconcile hooks, monitor wiring, and SDK imports

- **Goal:** Keep standalone-safe outbound hooks and upstream provider wiring without leaving stale SDK imports.
- **Requirements:** R11, R12
- **Dependencies:** U1, U2
- **Files:** `src/messaging/outbound-hooks.ts`, `src/monitor/monitor.ts`, `src/messaging/reply-progress-sender.ts`, `src/channel.ts`
- **Approach:**
  - Take upstream `monitor.ts`, `reply-progress-sender.ts`, and `channel.ts`.
  - Extract the provider resolution from `monitorWeixinProvider` into a small exported helper so it can be tested without running the long-poll loop.
  - Restore the fork's `outbound-hooks.ts` dynamic loader; confirm it exposes the same functions the upstream callers expect.
  - Wrap `emitWeixinMessageSent` so it can never reject; hook failures are logged, not surfaced as unhandled promise rejections.
  - Search for stale imports of `openclaw/plugin-sdk/infra-runtime` and `channel-runtime` in fork-only files; switch to upstream subpaths where needed.
- **Patterns to follow:** Fork `loadHookRuntime()` defensive import; upstream `createTypingCallbacks` import from `channel-message`.
- **Test scenarios:**
  - `applyWeixinMessageSendingHook` returns the original text when no hook runtime is available.
  - A hook that cancels returns `cancelled: true` and the caller skips sending.
  - Monitor creates a provider from `channels.openclaw-weixin.provider` and passes it to `processOneMessage`.
- **Verification:** Typecheck passes with no stale subpath imports; hook unit behavior is covered.

### U5. Update metadata, docs, and examples

- **Goal:** Make the synced state legible to the next operator.
- **Requirements:** R3, R14
- **Dependencies:** U1–U4
- **Files:** `CLAUDE.md`, `README.md`, `CHANGELOG.md`, `CHANGELOG.zh_CN.md`, `ROADMAP.md`, `ilink-wechat.multi-account.example.json`
- **Approach:**
  - Update `CLAUDE.md` to 2.4.10: Node `>=22.13.0`, quote-store, new SDK paths, deleted `runtime.ts`, multi-account example.
  - Merge upstream 2.4.10 changes into `README.md` while retaining the fork's provider, WebSocket `authMode`, and callback-registry sections; rewrite its multi-account section to document `accounts[]` and per-account `provider` overrides.
  - Re-add the fork-only `ROADMAP.md` (upstream does not carry it).
  - Add a fork-sync note to the changelogs covering 2.4.7–2.4.10 and retained standalone features.
  - Keep the multi-account example aligned with the final config shape.
- **Test expectation:** none — documentation and example config only.
- **Verification:** Docs mention every changed runtime requirement and no longer describe 2.4.6-only behavior.

### U6. Add focused tests and run full verification

- **Goal:** Prove the ported provider and callback behavior and confirm the whole tree builds and starts.
- **Requirements:** R13
- **Dependencies:** U2, U3, U4
- **Files:** `src/providers/callback-registry.test.ts`, `src/providers/index.test.ts`, `src/providers/external-api-provider.test.ts`, `src/server/callback-server.test.ts`, `src/server/account-config.test.ts`, `src/messaging/outbound-hooks.test.ts`, `src/monitor/monitor.test.ts`
- **Approach:**
  - Test registry TTL, multi-consume, `cdnBaseUrl`, and `remove()`.
  - Test provider factory type routing, and assert WS `authMode` places the token in the URL, the payload, or both.
  - Test multi-account resolution: per-account overrides, default fallback, missing tokens, and the shared async provider selection.
  - Test callback-server `mediaUrls` ordering, caption-on-first behavior, and the remote-media download branch.
  - Test outbound-hook no-runtime, cancellation, and error-recovery behavior.
  - Test the monitor provider-resolution helper against a raw config section.
  - Run typecheck, tests, build, CLI help, plugin import, and the two-account smoke from U3.
- **Execution note:** Prefer the smoke checks after the unit tests; they catch import-path and process-start regressions that unit tests miss.
- **Test scenarios:**
  - Registry entry survives two `get()` calls and expires after the TTL.
  - `remove()` drops an entry immediately.
  - Factory returns `undefined` for `openclaw`, a REST provider for `rest`, and a WS provider for `ws`.
  - Factory throws for an unknown provider type and for a missing endpoint.
  - Callback server sends each `mediaUrls` entry and attaches the caption only to the first.
  - Outbound hook returns original text when no runtime is available; a cancelling hook reports cancellation; a throwing hook is logged and sending proceeds.
  - Monitor provider helper returns the configured provider for a raw `channels.openclaw-weixin.provider` section.
- **Verification:** All commands exit zero; the two-account smoke logs both accounts, each account's provider type/endpoint, and one callback listener.

---

## Verification Contract

| Check | Command | Applies to | Pass signal |
|---|---|---|---|
| Install | `npm install` | U1 | Lockfile regenerated, no conflict markers |
| Typecheck | `npm run typecheck` | All units | Exit 0 |
| Unit tests | `npx vitest run` | U2, U3, U4, U6 | All five focused test files pass |
| Build | `npm run build` | All units | `dist/` emitted, exit 0 |
| CLI smoke | `node dist/src/server/index.js help` | U3 | Help text prints, exit 0 |
| Plugin import | `node -e "import('./dist/index.js').then(m => console.log(m.default.id))"` | U4 | Prints `openclaw-weixin` |
| Two-account smoke | Temporary `OPENCLAW_STATE_DIR` + `ILINK_CONFIG`, run `start`, interrupt after startup | U3 | Logs two account IDs, each account's provider type/endpoint, one callback listener, and clean shutdown |

The two-account smoke uses fake account JSON files with unreachable provider endpoints; it asserts startup and shutdown, including per-account provider lines, not message delivery.

## Definition of Done

- The sync branch contains sequential commits for U1–U6 with no merge-conflict markers.
- `npm run typecheck`, `npx vitest run`, and `npm run build` all pass.
- `src/runtime.ts` is gone and no live import references it.
- Multi-account, async callback media, callback cleanup, and WS auth modes are present and covered by focused tests or smoke.
- `CLAUDE.md`, `README.md`, `ROADMAP.md`, changelogs, and the multi-account example describe the 2.4.10 state.
- Abandoned experimental code from the port is removed, not left in the diff.

---

## Deferred / Open Questions

These are review findings left for the author. They do not block implementation; the plan preserves existing behavior unless the author decides to change it.

### From 2026-12-10 review

- **Callback local media path confinement** — U2 - Port provider and callback features (P1, security-lens, confidence 100)

  The callback endpoint accepts local paths and uploads them, so a malicious or unauthenticated caller can read any file the process can access. Change: confine local paths to the outbound temp directory and reject others. Not applied because it would narrow the documented local-file delivery capability in R8; the author decides whether to trade that capability for the hardening.

- **Callback endpoint authentication is optional** — U2 - Port provider and callback features (P2, security-lens, confidence 75)

  The listener checks `Authorization` only when `callbackAuthToken` is set and otherwise binds on all interfaces. Change: require `callbackAuthToken` whenever async mode is enabled and update the example config. Not applied because the current contract documents the token as optional and the deployment topology is unknown.

- **Callback body read has no size limit** — U2 - Port provider and callback features (P3, security-lens, confidence 75)

  The handler buffers the whole request body, so an unauthenticated caller can exhaust memory with one large POST. Change: enforce a maximum body size and return 413. Not applied because it adds a guard outside the sync's preservation scope.

- **Gateway config shape for provider resolution** — U4 - Reconcile hooks, monitor wiring, and SDK imports (P2, adversarial, confidence 75)

  The gateway may pass a schema-parsed channel section that strips `provider`, which would silently disable gateway provider routing. Change: confirm the gateway passes the raw section, or read the provider from the raw config source. Not applied because it depends on host behavior this repository cannot verify.

- **Remote callback mediaUrl is fetched without an allowlist** — U2 - Port provider and callback features (P3, security-lens, confidence 50)

  The provider can make the bot fetch arbitrary http(s) URLs, including internal hosts. The fetched body is uploaded to WeChat rather than returned to the caller, which limits but does not eliminate the exposure. No change proposed in this sync.

- **WebSocket authMode defaults to query** — U2 - Port provider and callback features (P3, security-lens, confidence 50)

  The default places the token in the URL, where proxies and access logs can capture it. No change proposed; operators can select `message` mode.
