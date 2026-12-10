# Versioning and Upstream Sync Rules

This repository is a fork of Tencent's [`@tencent-weixin/openclaw-weixin`](https://github.com/Tencent/openclaw-weixin). The version number encodes which upstream release the fork is based on, so anyone can tell at a glance how far behind upstream the running code is.

## Version format

```
<upstream-version>-fork.<fork-revision>
```

Examples: `2.4.10-fork.1`, `2.4.10-fork.2`, `2.5.0-fork.1`.

| Segment | Meaning | Changes when |
|---|---|---|
| `upstream-version` | The official npm release this tree is based on (`npm view @tencent-weixin/openclaw-weixin version`) | An upstream sync lands |
| `fork-revision` | A counter for this fork's own changes **on top of** that upstream version, starting at `1` | A fork-only change ships |

### Rules

- **Syncing a new upstream release resets the counter to `1`.** `2.4.10-fork.1` → `2.5.0-fork.1`. The counter does not carry over, because the codebase under it changed.
- **Fork-only changes increment the counter.** `2.4.10-fork.1` → `2.4.10-fork.2`. A bug fix, a new provider field, and a documentation-only release all count; the point is that the number tells an operator whether the deployed build predates a fix.
- **Never renumber an already-published version.** If `2.4.10-fork.2` shipped and needs another fix, publish `2.4.10-fork.3`. Two different trees must never share a version.
- **A version is published when it is pushed to `main`.** Feature branches carry the version they were cut from until they merge; do not bump the version inside a feature branch unless that branch is the release branch.
- The upstream segment always matches a real published upstream release. Do not invent `2.4.11` because the fork has extra work — that work belongs in the fork counter.

### Where the version appears

Keep these in sync; a mismatch is a release defect:

| File | Field |
|---|---|
| `package.json` | `version` |
| `openclaw.plugin.json` | `version` |
| `ilink-wechat.json` | `version` (sample config; may lag, but never lead) |

`src/api/api.ts` reads `version` from `package.json` at runtime to build the `iLink-App-ClientVersion` request header, so an unbumped `package.json` shows up in upstream request logs, not just in the release notes.

## Upstream sync rules

### Before syncing

1. Note the current version: `grep '"version"' package.json`.
2. Resolve the target upstream release and read its changelog:
   ```bash
   npm view @tencent-weixin/openclaw-weixin version
   npm pack @tencent-weixin/openclaw-weixin@<version>
   ```
   The published tarball carries the full `src/` TypeScript, not just `dist/`.
3. Diff the tarball against the tree to see what upstream actually changed, rather than trusting release notes alone.

### How to sync

- **Sync on a dedicated branch** named `feature/sync-<upstream-version>`. Keep the merge into `main` as a merge commit (`--no-ff`); do not rebase away the record of what came from upstream.
- **Take upstream files wholesale where the fork has no delta.** The fork's additions live in `src/server/` (standalone CLI, monitor, callback server), `src/providers/` (external REST/WS reply providers), and a small set of targeted patches elsewhere. Everything else should match upstream byte for byte so the next sync is cheap.
- **Record every fork-only delta** in the commit message that introduces it, so the next sync can find them. Current deltas:
  - `src/server/**` and `src/providers/**` — entirely fork-owned.
  - `src/messaging/process-message.ts` — `quoted` forwarding, `cdnBaseUrl` on callback registration, standalone media save.
  - `src/messaging/outbound-hooks.ts` — defensive hook-module loading so standalone mode has no gateway dependency.
  - `src/config/config-schema.ts`, `src/channel.ts` — `provider` declared in the config schema so the gateway parser does not strip it.
  - `src/server/index.ts` — standalone quote-cache initialisation.
- **Never resolve a conflict by taking one side wholesale.** Upstream and fork deltas frequently touch the same file. Read both hunks. A blind `-X ours` / `-X theirs` has already produced duplicated function definitions in this repository's history.
- **Regenerate `package-lock.json`; do not hand-merge it.** Delete it and run `npm install` after the source merge settles.

### After syncing

1. Set `<upstream-version>-fork.1` in the three files listed above.
2. Add a changelog entry under `## [Unreleased]` → `### Fork sync notes` describing what upstream brought in and what the fork retained.
3. Run the full gate:
   ```bash
   npm run typecheck
   npx vitest run
   npm run build
   ```
4. Smoke-test the standalone server with a two-account config: both accounts must log their provider and endpoint, exactly one callback listener must start, and shutdown must stop both.
5. Update `CLAUDE.md` if the sync changed the Node baseline, the Plugin SDK import paths, or any documented constraint.

## Node runtime

Upstream 2.4.9+ requires Node **≥ 22.13.0** for `node:sqlite`, and the OpenClaw host dependency additionally rejects Node versions whose embedded SQLite has the WAL-reset bug (Node 24.13.0 embeds SQLite 3.50.4 and is refused at import time). Production runs on the system Node; `nvm` is reserved for pinned-version testing.

Verify a candidate runtime before deploying:

```bash
node -v
node -e "console.log(process.versions.sqlite)"
```
