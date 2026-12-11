# 上游 3.0 变化与本仓库的升级影响

截至 2026-12-10，`Tencent/openclaw-weixin` 的 `main` 在 `3.0.0-beta-1`（npm `beta` 标签），
`latest` 稳定版仍是 `2.4.10` —— 也就是本仓库当前的基础版本。

本文记录 2.4.10 → 3.0.0-beta-1 的实际差异，以及这些差异对本 fork（独立服务器模式 +
外部 Provider）的直接影响。结论先放前面：

> **3.0 是一次向内重构，网关模式的能力大幅增强；独立服务器模式不会消失，但合并 3.0
> 时要把它从"靠 `channelRuntime` 缺席来分叉"改成"靠 `replyProvider` 存在来分叉"，
> 并给上游代码填一个只含 `commands` + `media` 的极小 runtime stub。**
> 迁移是代码层面的活，不是功能被砍 —— 见第二节末的"这只是要改代码"。

---

## 一、上游 3.0 改了什么

对比基准：`v2.4.10`（`c6643f6`）→ `main`（`ffc7ae1`），52 个提交，74 个文件，
约 +9800 / -1200 行。

### 1. 绑定流程：实名授权与 PIN

| 变化 | 说明 |
|---|---|
| `promptBindOwner`（默认 `false`） | 开启后登录先问"连本人的 Bot 还是他人的"。选他人要先扫码完成实名授权。 |
| `bot_spam_ticket` | 绑定他人 Bot 前先取实名凭证，再请求绑定二维码；本人绑定跳过。 |
| `acctwebBaseUrl` / `acctwebProxy` | 实名接口的源站与 HTTP 代理，账号级配置优先于渠道级。 |
| `verifyPin`（默认 `false`） | 强制 `get_bot_qrcode` 带 `bot_spam_business_data`，让安全侧要求手机 PIN。 |
| 新状态 `confirmed_but_need_verifycode` | 用 `status.includes("need_verifycode")` 匹配，宽于 2.4.10 的精确枚举匹配。 |
| 失败提示改为显式开启 | `errorNotices` 默认 `false`，且走 `sendDurableMessageBatch` 持久化队列 + 恢复。 |

**对未来的影响（最重要）**：官方文档明确写着"后续微信将要求绑定时输入 PIN 码"、
"实名流程入口当前默认关闭，**后续计划默认开启**"。也就是说 2.4.10 的登录流程在一段时间后
会被微信服务端拒绝。这是所有基于 2.4.10 的部署迟早要跟的变更。

我们的登录代码（`src/auth/login-qr.ts`）只对 `need_verifycode` 精确匹配，且没有
`confirmed_but_need_verifycode` 分支 —— 新状态会落进 `switch` 的 `default`（无操作），
表现为扫码后一直轮询到超时。目前服务端还没下发这个状态，但这是硬性的兼容缺口。

### 2. 入站处理：重构为"准备 → 合并 → 派发"

新增的核心模块：

| 新文件 | 作用 |
|---|---|
| `src/messaging/inbound-sources.ts` | 用 `WeakMap` 保存合并批次里的原始消息 |
| `src/messaging/prepare-inbound.ts` | 按原始顺序下载媒体、附加全部附件、还原引用 |
| `src/monitor/inbound-batcher.ts` | 连续图片 / 回复期间到达的消息合并为一轮 |
| `src/storage/inbound-journal.ts` | 游标 + 待处理消息原子落盘，重启恢复 |
| `src/cdn/download-timeout.ts` | 媒体下载的总时限 + 停滞时限 |
| `src/config/media-download.ts` / `error-notices.ts` | 新配置项解析 |

`process-message.ts` 从 ~600 行涨到 ~1000 行，主流程变成：
鉴权 → 准备多来源 → 合并 → 逐个写引用缓存 → 路由 → 派发。

### 3. 鉴权换规则：不再看 allowFrom / 配对

2.4.10 走 `resolveChannelMessageIngress`（OpenClaw 的配对管道，`dmPolicy: "pairing"`）。
3.0 直接删掉 `src/auth/pairing.ts`（`-62` 行），改为：

```ts
const ownerId = loadWeixinAccount(accountId)?.userId?.trim();
const senderAllowed = !ownerId || senderId === ownerId;
```

即"只放行扫码登录的那个微信用户"。没有 owner 时不拦消息，但斜杠指令一律不授权。

**影响**：本 fork 的独立模式用的是 `readFrameworkAllowFromList`，文件不存在时退回
`[ownerId]`，行为上与 3.0 的新规则接近；但 3.0 彻底删掉 pairing 文件读取，我们合并时
`src/auth/pairing.ts` 与本 fork 的引用会产生冲突，需要决定是保留文件读取还是改用 owner 比对。

### 4. 引用缓存：支持选存储位置

`quoteCache.mediaStorage.mode` 新增 `managed`（默认）/ `inbound` / `custom` + `directory`。
`quote-store.ts` 从 ~660 行涨到 ~1100 行，加了媒体租约（`createMediaLease`）、
按原消息分别缓存、GC 时保护处理中的文件。

### 5. 其它

- `SUPPORTED_HOST_MIN` 从 `2026.3.22` 提到 `2026.5.12`（与 peer 范围对齐）。
- `src/messaging/send.ts` 所有发送都透传 `abortSignal`。
- `getContextToken` 在内存未命中时从磁盘重载（修 `openclaw message send` / cron 路径丢 token）。
- `inferTargetChatType` 把 `@im.wechat` 目标识别为私聊。
- 工具进度发送加了熔断（连续 3 次失败后停止本 run 的后续进度消息）。
- 新增依赖 `undici@8.10.0`（`bot-spam-ticket` 的代理请求）。
- 新增 SDK subpath：`delivery-queue-runtime`、`channel-config-schema`、`channel-contract`、
  `plugin-entry`、`reply-runtime`。本地 openclaw 2026.8.1 已验证全部存在。

---

## 二、对本仓库的直接冲突

我们的 fork 增量集中在三处，恰好都落在上游重写的文件上：

| 文件 | 我们的改动 | 上游 3.0 的改动 | 冲突性质 |
|---|---|---|---|
| `src/messaging/process-message.ts` | 新增 `dispatchWithExternalProvider`、`buildQuotedMessage`、standalone 媒体保存 | 整个主流程重写，开头强制要求 `channelRuntime` | **结构性**，不是文本冲突 |
| `src/messaging/authorization.ts` | 保留 `allowFrom` 参数给独立模式用 | 删掉 `allowFrom` 与 ingress 调用 | 签名不兼容 |
| `src/auth/pairing.ts` | 独立模式读 allowFrom 文件 | 文件被删除 | 文件级删除 |
| `src/config/config-schema.ts` | 加 `provider` 字段 | 新增 5 个配置字段 | 可机械合并 |
| `src/channel.ts` | 加 `provider` schema 声明 | 新增 5 个配置声明 + 登录逻辑 | 可机械合并 |

关键在第一条。3.0 的 `processOneMessage` 第一行就是：

```ts
if (!deps?.channelRuntime) { ... skip ... return; }
```

而我们的独立模式靠 `channelRuntime` 缺席来判断走外部 Provider 分支。所以 **3.0 的
`process-message.ts` 无法直接用于独立模式** —— `prepare-inbound.ts` 也硬用
`deps.channelRuntime.media.saveMediaBuffer`。

### 这只是"要改代码"，不是"独立模式会消失"

把 3.0 的 `process-message.ts` 按用途切开，`channelRuntime` 的依赖分成两段：

| 阶段 | 用到的 `channelRuntime` 成员 | 独立模式是否真的需要 |
|---|---|---|
| 登录 / 鉴权 / 斜杠指令 / 下载媒体 / 合并 / 写引用缓存（第 88–260 行） | `commands.shouldComputeCommandAuthorized`、`media.saveMediaBuffer` | 两个都可以替换 |
| 路由 / 建会话 / 派发给 AI（第 263 行之后） | `routing`、`session`、`reply` 共 7 个方法 | **完全不需要，那是 OpenClaw AI 管道专属** |

也就是说，3.0 的入站前处理（合并批次、按原始顺序下载全部附件、引用缓存租约、落盘恢复）
全部位于第一段 —— 这些正是独立模式想要的部分，而且它们只依赖两个可替换的方法：

- `commands.shouldComputeCommandAuthorized` 是纯函数，`openclaw/plugin-sdk/command-auth`
  直接导出它，不需要网关。已实测：
  `await import("openclaw/plugin-sdk/command-auth")` 在不启动网关的情况下可用，
  `shouldComputeCommandAuthorized("/echo hi", undefined)` 返回 `true`。
- `media.saveMediaBuffer` 我们已经有一个同签名的 `standaloneMediaSave`。

所以将来同步 3.0 的做法是：接受上游 `process-message.ts` 整文件，在第 263 行（路由调用）
之前插入 fork 的出口 —— 若有 `replyProvider`，就走 `dispatchWithExternalProvider` 并
`return`，永远不碰 `routing` / `session` / `reply`；`deps.channelRuntime` 只填
`commands` 和 `media` 两个成员（用一个 30 行左右的 stub 对象）。

换句话说：**独立模式会一直存在，只是在同步 3.0 时要把它从"靠 channelRuntime 缺席来分叉"
改成"靠 replyProvider 存在来分叉"，再加一个极小的 runtime stub。** 这是内部实现的调整，
`npm run login` / `npm run serve` / `ilink-wechat.json` 的用法都不变。

真正会消失的只有一件事：3.0 彻底删除了 OpenClaw 的 pairing / allowFrom 文件读取
（`src/auth/pairing.ts`）。独立模式目前用它来决定"放行谁"，迁移时要改成用
`loadWeixinAccount(accountId).userId` 比对（和 3.0 网关模式一致），或者自己保留一份文件读取。

### 合并路线

如果将来要跟 3.0（或之后更多版本的稳定版），有两条路：

1. **接受上游 `process-message.ts`，加一个最小 runtime stub 和一个 fork 出口**
   （即上面的做法）。上游代码可以整文件接收，我们只剩一个薄适配层。工作量中等，
   但下次同步几乎零成本。**推荐。**
2. **把 `processOneMessage` 拆成两条并行路径**：保留 2.4.10 的 fork 版本作为独立模式的
   实现，网关模式用 3.0 版本。代价是每次上游重写都要重新对齐一次。

目前推荐路线 1，但**没有动手** —— 3.0 仍是 beta，且稳定版 `latest` 还是 2.4.10，
现在跟 beta 没有收益。等 3.0 出正式版、且微信服务端开始强制 PIN / 实名时再切。

### 不跟 3.0 也能继续跑独立模式

只要不主动去合并 3.0，这个仓库就停在 2.4.10 的 fork 上，独立模式一切照旧 —— 唯一的
到期风险是微信服务端对旧版绑定/消息协议的不兼容（PIN、实名），那属于服务端行为，
到时同样可以用"只回移登录部分"的办法解决：3.0 的 `src/auth/login-qr.ts` 与
`bot-spam-ticket.ts` 不依赖 `process-message.ts` / `prepare-inbound.ts`（已确认零引用），
`accounts.ts` 的配置读取只依赖 `plugin-sdk/account-id`、`config-mutation`、`core`
三个静态可用的子路径。所以"只升登录、不动消息主流程"是一条可行的保守路线。

---

## 三、现在是否需要行动

按紧急程度：

| 事项 | 现在做？ | 理由 |
|---|---|---|
| 跟 3.0 代码 | 否 | 稳定版仍是 2.4.10，3.0 还在改；合并要加 runtime stub，不急 |
| 补 `confirmed_but_need_verifycode` 兼容 | **已在 3.0 分支完成** | 见下节；`main` 仍需这一改动 |
| `promptBindOwner` / `verifyPin` | 否 | 默认关闭，服务端也还没强制 |
| 引用缓存 `mediaStorage` | 否 | 现有默认策略在独立模式下够用 |
| 入站合并 / 落盘恢复 | 否 | 独立模式是同步转发，没有 OpenClaw 的会话概念 |

### PIN 状态兼容（两棵树状态不同）

**`main`（2.4.10-fork.1）**：`src/auth/login-qr.ts` 的 `switch` 只精确匹配
`case "need_verifycode"`，且没有 `default` 分支。服务端一旦下发
`confirmed_but_need_verifycode`，它会落进空分支，表现为扫码后一直轮询到超时。
修法是在 `switch` 之前统一判断：

```ts
if (statusResponse.status.includes("need_verifycode")) { ...输入 PIN... }
```

**3.0 分支**：上游 3.0 已经用 `statusNeedsVerifyCode(status) => status.includes("need_verifycode")`
实现，两棵树的 `login-qr.ts` 也已原样移植，所以**不需要再改代码**。轮询循环里的接线由
`src/auth/login-qr.verifycode.test.ts` 覆盖：它驱动真实的
`startWeixinLoginWithQr → waitForWeixinLogin`，断言 `confirmed_but_need_verifycode`
会进入 PIN 输入流程、且下一次轮询带上 `verify_code`。把该函数改回精确匹配会让这个测试
变红（已用突变验证）。

- 上游 3.0（beta）的发布差异：见 `feature/standalone-3.0-beta` 分支上的
  `docs/standalone-3.0.md`（该文件只存在于该分支，`main` 上没有）
- 本仓库 3.0 移植分支：`feature/standalone-3.0-beta`（PR #9）

---

## 四、切换检查清单（3.0 转正时执行）

上游 `latest` 从 `2.4.10` 变为 `3.0.x` 之后再做切换。切换本身只是把 PR #9 合入，但生产
环境有几处行为变化，必须逐项确认。

### 切换触发条件

满足任一即可切换，不必等所有条件：

- 上游 `latest` 已是 3.0.x；
- 微信服务端开始强制 PIN 或实名，2.4.10 登录失败；
- 2.4.10 出现消息处理故障（3.0 修了重启丢消息、引用附件顺序等）；
- 需要 3.0 分支上的安全边界（本地路径白名单、回调鉴权、发送者白名单）。

如果**生产环境的回调端口暴露在不可信网络**，或 `provider` 不是完全可信的，那 2.4.10 存在
可利用的缺陷（任意本地文件上传、未鉴权回调），应当提前切换，不必等正式版。

### 行为变化与对应动作

| 变化 | 动作 |
|---|---|
| **回调默认只绑 `127.0.0.1`**（原为所有网卡） | 确认傻妞后台的 `callback_url`。`localhost` / `127.0.0.1` 无需改动；若写的是具体 IP 或从其他主机回调，必须在 `provider` 里设 `callbackHost: "0.0.0.0"`，并确保防火墙放行 `callbackPort` |
| **`callbackAuthToken` 变为必填** | 生产配置已有 token；切换前确认它不是样例里的占位串。缺省时进程直接拒绝启动（这是刻意的 fail-fast） |
| **发送者白名单**：allowFrom 文件 → `userId` → 全拒 | 两个生产账号都有 `userId`，功能正常。若曾依赖「多个微信号共用一个 bot」，切换后非 owner 会被拒绝。切换后先验证一条消息能通 |
| **本地 mediaUrl 白名单**：仅 `os.tmpdir()` 与 `<state>/media` | 生产图片走远程 URL，不受影响。若有 provider 返回插件目录外的本地路径，那些媒体会降级为纯文本并记 error |
| **`quoted.inline` 语义** | 从「缓存还原也算 inline」改为「只有消息自带原文才是 inline」。下游若按 `inline` 分支处理引用，需要核对 |
| **纯媒体消息的 `body`** | 由 `""` 变为 `[图片]` 之类的媒体标签。下游 provider 若判断空 body 表示纯媒体，需改用 `mediaPath` |

### 切换步骤

1. 把 PR #9 合入 `main`（分支基于 `upstream-3.0-beta-1`，与 `main` 无共同祖先，按 PR 的
   base 合并后需要单独把 `main` 的历史接上）。
2. 按 `VERSIONING.md` 把版本重置为 `3.0.0-fork.1`（fork 计数归 1），三处文件同步。
3. 部署后在 `pagermaid` 用户下重启，确认启动日志出现：
   - `quote cache: enabled`
   - `standalone monitor started`
   - `callback: http://127.0.0.1:8765/callback`
4. 发一条真实微信消息，确认 provider 收到请求、回复送达；再发一条图片引用，确认
   `quoted` 字段和媒体路径正常。
5. 若第 3 步的回调地址不是 `127.0.0.1`，回到「行为变化」第一条检查 `callbackHost`。

### 保守替代方案：只升登录

如果只是担心 PIN / 实名登录失效，不必切整个 3.0。上游 3.0 的 `src/auth/login-qr.ts` 与
`bot-spam-ticket.ts` 不依赖 `process-message.ts` / `prepare-inbound.ts`（已确认零引用），
`accounts.ts` 的配置读取只依赖 `plugin-sdk/account-id`、`config-mutation`、`core` 三个静态
可用的子路径。可以只回移登录部分到 `main`，保留 2.4.10 的消息主流程。

---

## 五、参考资料

- 上游 3.0 发布说明（中文）：`docs/release-notes-bot-realname-auth_zh_CN.md`
  （https://github.com/Tencent/openclaw-weixin/blob/main/docs/release-notes-bot-realname-auth_zh_CN.md）
- 上游 CHANGELOG：`CHANGELOG.md` → `[3.0.0-beta-1]` / `[3.0.0-beta-0]` / `[3.0.0-dev-001]`
- 版本约定：`VERSIONING.md`
