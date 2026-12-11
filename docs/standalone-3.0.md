# 3.0 独立服务器模式（beta）

本分支把本仓库的**独立服务器模式**移植到上游 `@tencent-weixin/openclaw-weixin@3.0.0-beta-1`
基线上。用法与 2.4.10 的 fork 完全一致：`npm run login` / `npm run serve`，
`ilink-wechat.json` 格式不变。

## 与 2.4.10 fork 的结构差异

2.4.10 的 fork 靠「`channelRuntime` 缺席」来判断走外部 Provider。3.0 把
`processOneMessage` 重写成硬依赖 `channelRuntime`，所以本分支改成**靠 `replyProvider`
存在来分叉**，并给上游代码填一个最小的 runtime stub。

```
processOneMessage (upstream 3.0, 几乎原样)
  ├─ 鉴权 / 斜杠指令
  ├─ prepareInboundMessage ×N   ← 上游：按原始顺序下载全部附件
  ├─ mergeInboundMessages       ← 上游：合并批次
  ├─ 写引用缓存                  ← 上游：逐条原始消息落库
  ├─ ── fork seam ──
  │    if (deps.replyProvider)  → dispatchToExternalProvider() → return
  └─ routing / session / reply  ← 网关专属，独立模式永不执行
```

新增的三个文件：

| 文件 | 作用 |
|---|---|
| `src/server/standalone-runtime.ts` | 最小 `channelRuntime` stub，只实现 `commands` 和 `media`；其余成员是抛错的 Proxy，上游若把新逻辑挪到分叉点之前会立刻失败而不是静默跳过 |
| `src/media/standalone-media-save.ts` | 替代 `channelRuntime.media.saveMediaBuffer`，返回同样的 `SavedMedia` 形状，文件落到 `os.tmpdir()/ilink-wechat/media/` |
| `src/messaging/external-provider-dispatch.ts` | REST/WS 回复派发：引用消息结构化、media 单独成条、sync/async 两种模式、message_sending hook |

`process-message.ts` 的改动只有两处：`ProcessMessageDeps` 加一个可选 `replyProvider`，
以及上面那个分叉点（含独立模式的 debug 时序输出）。其余全部是上游原样。

## 认证行为的变化（重要）

上游 3.0 删除了 `src/auth/pairing.ts`，把入站鉴权改成「只放行扫码时的 `userId`」：

```ts
const ownerId = loadWeixinAccount(accountId)?.userId?.trim();
const senderAllowed = !ownerId || senderId === ownerId;
```

本分支在上游这个行为之上**加了一层独立模式专用的发送者白名单**，因为独立模式会把放行的
每条消息转发给运营者自己的 REST/WS 后端，静默放行所有人不可接受。

判定顺序（`src/server/standalone-allowlist.ts`）：

1. allowFrom 文件非空 → 只放行文件里的 ID（`<state>/credentials/openclaw-weixin-<accountId>-allowFrom.json`）。
2. 否则只放行扫码登录时的 `userId`（账号凭证里的 `userId`）。
3. 两者都没有 → **拒绝所有人**，并在启动时打印一条 error 级告警。

网关模式不受影响，仍是上游的 `userId` 判定。升级到本分支后如果账号文件没有 `userId`、
也没有 allowFrom 文件，机器人会拒收所有消息——运行 `npm run login` 补上 `userId`，或写一个
allowFrom 文件。

## 媒体路径边界

外部 provider 的 `mediaUrl` 与回调的 `mediaUrl`/`mediaUrls` 都可以是本地路径。为避免被诱导
读取任意本地文件（例如账号凭证、SSH 私钥）并上传到微信，只有位于以下根目录内的本地路径
会被读取：

- 系统的临时目录（`os.tmpdir()`），provider 下载的远程媒体也落在这里；
- `<state>/media`（引用缓存媒体）。

越界的本地路径会被拒绝并记 error 日志，文本部分照常发送（回调则跳过该媒体）。远程
`http(s)` URL 不受影响。

## 回调接口

- `callbackAuthToken` **必填**：缺省时回调服务器拒绝启动（未鉴权的回调接口可被网络对端伪造回复）。
- `callbackHost` 默认 `127.0.0.1`，只监听本机。只有外部服务从另一台主机回调时才设为 `0.0.0.0`。

## 不包含的上游 3.0 能力

- **入站合并（batching）**：依赖 OpenClaw 的会话模型，独立模式关闭。
- **失败提示（errorNotices）**：依赖网关的持久化投递队列，独立模式视为关闭。
- **引用缓存 `mediaStorage` 配置**：独立模式没有通道配置段，按默认策略（`managed`）运行。

## 验证

```bash
npm run typecheck
npx vitest run
npm run build
```

独立模式端到端：准备一份 `ilink-wechat.json` 指向本地假 provider，启动
`node dist/src/server/index.js start`，确认启动日志打印 `quote cache: enabled` 和
`standalone monitor started`，再给机器人发一条微信消息，provider 应收到
`{from, body, contextToken, accountId}`。

注意：与生产环境不要共用同一个账号 token，两条长轮询会互相抢消息。

## 版本

`3.0.0-beta.1-fork.1`。上游从 beta 转正后按 `VERSIONING.md` 重置为
`<upstream-version>-fork.1`。
