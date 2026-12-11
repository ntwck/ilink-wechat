# ilink-wechat

微信消息转发服务，将微信消息接入 OpenClaw 或外部 AI 服务。

基线是 `@tencent-weixin/openclaw-weixin@2.4.10`，版本规则见 [VERSIONING.md](./VERSIONING.md)。
上游 3.0（beta）的差异、以及为什么不能直接合并进独立模式，见
[docs/upstream-3.0-migration.md](./docs/upstream-3.0-migration.md)。

> **版本说明。** 本文档描述的是 `main` 上的 `2.4.10-fork.1`。标记为「3.0 beta」的行为
> （发送者白名单、媒体路径白名单、回调强制鉴权与 loopback 绑定）尚未进入 `main`，它们先在
> 3.0 移植分支上落地，见该分支的 `docs/standalone-3.0.md`。

## 功能特性

- 🔄 支持 REST (HTTP) 和 WebSocket 两种外部服务连接模式
- 📷 支持图片、视频、文件、语音等多媒体消息的接收与发送
- 📤 异步回调模式支持单图/多图/多文件发送；同步模式一次请求只回一条
- 💬 转发引用消息：请求体携带结构化的 `quoted` 字段（消息 ID、原文、局部引用、媒体）
- ⚡ 支持同步和异步回调模式
- 🔐 支持多种认证方式（REST Header / WebSocket Query、消息体）
- 📊 支持调试模式查看全链路耗时

---

## 快速开始

### 安装

要求 Node.js ≥ 22.13.0（引用消息缓存使用内置 `node:sqlite`）。

> Node 版本还有一个更严的约束来自 OpenClaw 宿主：它拒绝内嵌 SQLite 存在 WAL-reset 缺陷的 Node 版本。Node 24.13.0 内嵌 SQLite 3.50.4，导入插件时直接报错退出。实际部署请使用 Node 22.22.3+、24.15.0+ 或 25.9.0+，或使用内嵌安全 SQLite 版本的系统 Node。

```bash
npm install
npm run build
```

### 登录

```bash
# 插件模式：扫码登录微信
openclaw channels login --channel openclaw-weixin
```

### 启动

```bash
openclaw gateway restart          # 重启网关，让插件加载新登录的账号
openclaw channels status          # 确认账号在线
```

### 独立服务器模式

不依赖 OpenClaw 网关时，使用仓库内置的独立进程。它仍然把 `openclaw` 作为运行期依赖
（SDK 只取类型和少量工具函数），需要通过 `npm install` 装好：

```bash
npm run login   # 扫码登录并保存凭证
npm run serve   # 启动长轮询与外部 Provider 转发
```

其他命令：

```bash
node dist/src/server/index.js help    # CLI 用法
node dist/src/server/index.js start   # 默认命令，等价于 npm run serve
```

独立模式的 `provider` 不能是 `"openclaw"`，必须是 `rest` 或 `ws`。多账号时每个账号各跑一个
长轮询 monitor，异步回调服务器全进程共用一个实例。

独立模式会长期保留。上游 3.0 重构了消息主流程，合并时要把独立模式从"靠
`channelRuntime` 缺席来分叉"改成"靠 `replyProvider` 存在来分叉"，但那属于内部实现，
`npm run login` / `npm run serve` / `ilink-wechat.json` 的用法不受影响。细节见
[docs/upstream-3.0-migration.md](./docs/upstream-3.0-migration.md)。

---

## 配置说明

两种模式读不同的文件：

| 模式 | 配置文件 |
|------|----------|
| 插件模式 | `~/.openclaw/openclaw.json` 的 `channels.openclaw-weixin` |
| 独立服务器模式 | 按优先级 `ILINK_CONFIG` → 当前目录 `ilink-wechat.json` → `<state>/openclaw.json` |

独立服务器模式也接受 `openclaw.json` 格式，但只读其中的 `channels.openclaw-weixin.provider`，
以及顶层 `accountId` / `accounts`。`quoteCache`、`errorNotices`、`mediaDownload` 这些通道级
配置在独立服务器模式下不生效：进程内没有网关配置对象，引用缓存固定按默认策略开启，
`errorNotices` 视为关闭（失败提示只在网关模式可配置）。

### 基础配置

```json
{
  "channels": {
    "openclaw-weixin": {
      "replyProgressMessages": true
    }
  }
}
```

### 引用消息缓存

插件把入站消息写进本地 SQLite，用于还原只有 `svr_id` 的引用：

```json
{
  "channels": {
    "openclaw-weixin": {
      "quoteCache": {
        "enabled": true,
        "retentionDays": 30,
        "maxMessagesPerAccount": 10000,
        "mediaRetentionDays": 7,
        "maxMediaBytesPerAccount": 268435456,
        "maxSingleMediaBytes": 26214400
      }
    }
  }
}
```

数据库在 `<state>/openclaw-weixin/ref-messages.sqlite`，媒体在同一目录下的受管子目录。
`node:sqlite` 不可用时缓存自动关闭，不影响消息收发。独立服务器模式也会初始化这份缓存，
日志启动时打印 `quote cache: enabled|disabled`。

完整说明见上游的 [引用消息本地缓存开发说明](https://github.com/Tencent/openclaw-weixin/blob/main/docs/quote-cache_zh_CN.md)。

### 多账号支持（独立服务器模式）

`ilink-wechat.json` 用 `accounts` 数组同时运行多个账号，每个账号可覆盖顶层 `provider`：

```json
{
  "accounts": [
    { "accountId": "account-1-im-bot" },
    {
      "accountId": "account-2-im-bot",
      "provider": { "type": "rest", "endpoint": "http://localhost:8081/chat" }
    }
  ],
  "provider": {
    "type": "rest",
    "endpoint": "http://localhost:8080/chat",
    "mode": "async",
    "callbackPort": 8765,
    "callbackHost": "127.0.0.1",
    "callbackPath": "/callback",
    "callbackAuthToken": "callback-secret"
  }
}
```

每个账号启动自己的长轮询 monitor；异步回调服务器由所有账号共享。只登录一个账号且未配置 `accountId` 时，服务器会自动选择该账号。

完整示例见 `ilink-wechat.multi-account.example.json`。

### 独立模式的发送者白名单

> **3.0 beta 分支起生效。** `main`（2.4.10-fork.1）仍是上游的 `userId` 判定，`userId` 为空时放行所有人。

独立模式会把放行的每条消息转发给外部服务，所以发送者必须通过白名单：

1. 存在 `allowFrom` 文件（`<state>/credentials/openclaw-weixin-<accountId>-allowFrom.json`）时，
   只放行文件里的用户 ID；
2. 否则只放行扫码登录时的 `userId`；
3. 两者都没有时**拒绝所有发送者**，启动日志打印一条 error 级告警。

遇到第 3 种情况，运行 `npm run login` 补上 `userId`，或写一个 `allowFrom` 文件。网关模式的
鉴权不受影响。

### 外部服务 Provider 配置

#### REST 同步模式

外部服务接收请求后直接返回回复内容。

> **一次请求只能返回一条回复。** 同步模式的回复写在 HTTP 响应体里，一条连接只能承载一份响应；外部服务在应答之后再产生的回复（多段输出、转链失败连发提示、工具调用进度等）无法投递。需要多次回复的场景请改用异步模式 —— 异步模式把每条回复作为独立回调发出，同一个 `requestId` 在 10 分钟内可重复投递。

```json
{
  "channels": {
    "openclaw-weixin": {
      "provider": {
        "type": "rest",
        "endpoint": "http://localhost:3000/api/chat",
        "authHeader": "Authorization",
        "authToken": "your-api-key",
        "timeoutMs": 30000,
        "fallbackMessage": "服务暂时不可用，请稍后再试",
        "requestFormat": "simple",
        "mode": "sync"
      }
    }
  }
}
```

#### REST 异步模式

外部服务收到请求后立即返回，处理完成后通过回调接口返回结果。

> **`mode: "async"` 只在独立服务器模式下可用。** 回调 HTTP 服务器由 `src/server/` 启动；
> 网关插件模式不会监听 `callbackPort`，在 `openclaw.json` 里写 `mode: "async"` 只会把
> `requestId` 注册进内存然后永远等不到回调。网关模式请用同步模式或 OpenClaw 原生的 AI 管道。
>
> 独立服务器模式下 `callbackAuthToken` **必填**，缺省时进程拒绝启动；回调服务器默认只监听
> `127.0.0.1`，外部服务从另一台主机回调时才需要设置 `callbackHost: "0.0.0.0"`（两项均为
> 3.0 beta 分支起的行为）。

```json
{
  "channels": {
    "openclaw-weixin": {
      "provider": {
        "type": "rest",
        "endpoint": "http://localhost:3000/api/chat",
        "mode": "async",
        "callbackPort": 8765,
        "callbackHost": "127.0.0.1",
        "callbackPath": "/callback",
        "callbackAuthToken": "your-callback-secret"
      }
    }
  }
}
```

#### WebSocket 模式

通过 WebSocket 长连接与外部服务通信。

```json
{
  "channels": {
    "openclaw-weixin": {
      "provider": {
        "type": "ws",
        "endpoint": "ws://localhost:8080/ws",
        "authToken": "your-secret-token",
        "authMode": "query",
        "timeoutMs": 30000,
        "fallbackMessage": "服务暂时不可用"
      }
    }
  }
}
```

---

## Provider 配置参数

### 通用参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `type` | string | `"openclaw"` | Provider 类型：`"rest"` / `"ws"` / `"openclaw"` |
| `endpoint` | string | - | 外部服务地址（必填） |
| `authToken` | string | - | 认证 Token |
| `timeoutMs` | number | `30000` | 请求超时时间（毫秒） |
| `fallbackMessage` | string | `"❌ 服务暂时不可用，请稍后再试～"` | 失败时的提示消息 |

### REST 模式专属参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `authHeader` | string | `"Authorization"` | 认证 Header 名称 |
| `requestFormat` | string | `"simple"` | 请求格式：`"simple"` / `"openai"` |
| `mode` | string | `"sync"` | 模式：`"sync"` / `"async"` |
| `callbackPort` | number | `8765` | 异步回调监听端口（仅独立服务器模式） |
| `callbackHost` | string | `"127.0.0.1"` | 回调服务器绑定地址（3.0 beta 分支起生效）；只有外部服务从另一台主机回调时才设为 `"0.0.0.0"`。`main` 上固定绑所有网卡 |
| `callbackPath` | string | `"/callback"` | 异步回调路径 |
| `callbackAuthToken` | string | - | 回调认证 Token，请求头原样比对，不加 `Bearer`；3.0 beta 分支起**必填**，缺省时拒绝启动 |

### WebSocket 模式专属参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `authMode` | string | `"query"` | 认证方式：`"query"` / `"message"` / `"both"` |

#### authMode 说明

| 值 | 说明 |
|----|------|
| `"query"` | Token 拼接到 URL：`ws://host/ws?token=xxx` |
| `"message"` | Token 放在消息体：`{ "authToken": "xxx", ... }` |
| `"both"` | 两者都发送 |

---

## 消息格式

### REST 同步模式

**请求：**

```json
POST /api/chat
Content-Type: application/json
Authorization: your-api-key

{
  "from": "user@im.wechat",
  "body": "你好",
  "contextToken": "xxx",
  "accountId": "bot-id",
  "mediaPath": "/tmp/media/image.jpg",
  "mediaType": "image/*",
  "quoted": {
    "messageId": "7536791126174248840",
    "body": "【标题】xxx 券后价 10.5 元",
    "inline": false
  }
}
```

`body` 只包含文本 item 的内容；纯媒体消息的 `body` 是空字符串，媒体信息在
`mediaPath` / `mediaType` 里。`quoted` 只在用户引用了某条消息时出现，字段说明见
[引用消息](#引用消息)。

**响应：**

```json
{
  "text": "你好！有什么可以帮助你的？",
  "mediaUrl": "https://example.com/response.png"
}
```

支持的响应字段：`text` / `reply` / `content` + `mediaUrl`

`text` 字段存在但为空字符串（`{"text": ""}`）表示外部服务**主动不回复**，不会触发
`fallbackMessage`；只有请求失败（超时、非 2xx、响应体无法解析）才会回退到兜底文案。

### REST 异步模式

**请求：**

```json
POST /api/chat
{
  "from": "user@im.wechat",
  "body": "帮我画张图",
  "requestId": "cb-123456"
}
```

**响应（立即返回）：**

```json
{
  "ok": true
}
```

**回调：**

```json
POST http://127.0.0.1:8765/callback
Authorization: your-callback-secret

{
  "requestId": "cb-123456",
  "text": "这是你要的图片",
  "mediaUrl": "https://example.com/image.png"
}
```

**多文件回调：**

```json
{
  "requestId": "cb-123456",
  "text": "这些是你要的图片",
  "mediaUrls": [
    "https://example.com/img1.png",
    "https://example.com/img2.png",
    "https://example.com/img3.png"
  ]
}
```

### WebSocket 模式

**发送：**

```json
{
  "type": "message",
  "from": "user@im.wechat",
  "body": "你好",
  "contextToken": "xxx",
  "accountId": "bot-id",
  "authToken": "your-token"
}
```

**接收：**

```json
{
  "text": "你好！有什么可以帮助你的？"
}
```

WS 模式只支持纯文本回复：响应帧里的 `text` / `reply` / `content` 或纯文本帧。要回媒体、
要多次回复，用 REST 异步模式。

---

## 引用消息

用户引用某条消息再发内容时，外部服务会在请求体里收到 `quoted` 对象。

| 字段 | 类型 | 说明 |
|------|------|------|
| `messageId` | string | 被引用消息的服务端 ID，必定存在 |
| `body` | string | 被引用的原文；引用的是媒体时是 `[图片]` / `[视频]` / `[文件]` / `[语音]` |
| `quoteText` | string | 用户只选中了原文的一部分时，这里是选中片段 |
| `inline` | boolean | `true` 表示引用原文由微信直接带在这条消息里；`false` 表示原文是从本地引用缓存按 ID 还原的 |
| `mediaPath` / `mediaType` / `mediaName` | string | 被引用的媒体还在磁盘上时给出的本地路径、MIME 和原文件名 |

新版微信客户端常常只给一个 `svr_id`，不带原文。这种情况下插件会去本地 SQLite 引用缓存里
还原；缓存里没有时 `body` 是 `[引用消息内容未缓存]`。引用缓存默认开启，见
[引用消息缓存](#引用消息缓存)。

---

## 多媒体支持

### 接收的消息类型

插件**不生成 CQ 码**。入站消息按媒体类型下载、解密后写成 `mediaPath`，同时在 `body` 里
放一个媒体标签（仅当消息里没有文本 item 时）：

| 类型 | `body` 中的标签 | 常见格式 |
|------|-----------------|----------|
| 图片 | `[图片]` | jpg/png/gif 等 |
| 视频 | `[视频]` | mp4 等 |
| 文件 | `[文件]` | 任意文件 |
| 语音 | `[语音]` | wav/silk，有微信语音转文字时直接用文字 |

消息同时带文本和媒体时，`body` 是文本内容，媒体只出现在 `mediaPath` / `mediaType` 里。
一条消息有多个媒体时只取第一个（优先级 图片 > 视频 > 文件 > 语音）。

### 发送媒体

同步模式（REST sync / WS）一次只能回一条消息，携带一个 `mediaUrl`：

```json
{
  "text": "这是一张图片",
  "mediaUrl": "https://example.com/image.png"
}
```

本地路径与 `file://` 都支持，但**只允许插件自己的媒体目录**：

```json
{ "text": "本地文件", "mediaUrl": "/path/to/file.pdf" }
```

```json
{ "text": "file 协议", "mediaUrl": "file:///path/to/file.pdf" }
```

> **本地路径白名单（3.0 beta 分支起生效）。** 外部服务传来的本地路径会被解析（含 symlink）
> 后检查是否位于 `os.tmpdir()` 或 `<state>/media` 之内，越界的路径会被拒绝并记录 error
> 日志，文本部分照常发送。这是为了防止被诱导读取任意本地文件（账号凭证、SSH 私钥等）并
> 上传到微信。远程 `http(s)` URL 不受此限制。生产环境的商品图走的是远程 URL，不受影响。
> `main`（2.4.10-fork.1）不做这个检查。

要一次发多张图，用 REST 异步模式的回调，`mediaUrls` 是数组：

```json
{
  "requestId": "cb-123456",
  "text": "这些是图片",
  "mediaUrls": [
    "https://example.com/img1.png",
    "https://example.com/img2.png"
  ]
}
```

回调里的每个 URL 都会单独发一条微信消息，`text` 只挂在前一条上。

---

## 回调注册表

异步模式下，回调注册表存储待处理的请求。

| 参数 | 默认值 | 说明 |
|------|--------|------|
| 过期时间 | 10 分钟 | 超时后自动清理 |
| 清理间隔 | 30 秒 | 定期清理过期条目 |

同一个 `requestId` 支持多次回调（多条回复场景）。

---

## 环境变量

| 变量 | 说明 |
|------|------|
| `OPENCLAW_STATE_DIR` | 凭证与状态目录（默认 `~/.openclaw`） |
| `CLAWDBOT_STATE_DIR` | `OPENCLAW_STATE_DIR` 未设置时的兼容回退 |
| `OPENCLAW_LOG_LEVEL` | 日志级别：`TRACE` / `DEBUG` / `INFO` / `WARN` / `ERROR` / `FATAL` |
| `ILINK_CONFIG` | 独立服务器模式配置文件路径 |
| `OPENCLAW_CONFIG` | 读取 `routeTag` / `acctwebProxy` / `promptBindOwner` / `verifyPin` 等通道配置时用的 openclaw.json 路径 |
| `OPENCLAW_OAUTH_DIR` | 覆盖 allowFrom 与凭证目录（默认 `<state>/credentials`） |

独立服务器模式的回调端口和路径不通过环境变量配置，写在 `provider` 里。

---

## 斜杠指令

微信里直接发送，插件在转发给外部服务之前拦截：

| 指令 | 说明 |
|------|------|
| `/echo <text>` | 原样回显，并附一条通道耗时统计 |
| `/toggle-debug` | 开关调试模式，按账号生效 |

其他以 `/` 开头的消息照常转发。

---

## 调试模式

在微信中发送 `/toggle-debug` 开启后，每条外部服务回复前会额外发一条全链路耗时信息：

```
⏱ Debug 全链路
── 收消息 ──
│ seq=xxx msgId=xxx from=xxx
│ body="你好" (len=2) itemTypes=[1]
── 鉴权 & 路由 ──
│ auth: cmdAuthorized=true senderAllowed=true
── 耗时 ──
├ 平台→插件: 150ms
├ 总耗时: 1850ms
└ provider: rest
```

`itemTypes` 是协议里的数字枚举：`1` 文本、`2` 图片、`3` 语音、`4` 文件、`5` 视频。
外部服务路径没有 OpenClaw 的路由与 AI 段，所以不打印 `route` / `AI生成` 两行。

---

## 目录结构

```
ilink-wechat/
├── src/
│   ├── api/              # 微信后端接口
│   ├── auth/             # 扫码登录、账号凭证、allowFrom
│   ├── cdn/              # 媒体加解密与 CDN 上传
│   ├── config/           # 配置 schema
│   ├── media/            # 媒体下载与语音转码
│   ├── messaging/        # 消息处理核心、引用缓存、发送
│   ├── monitor/          # 网关模式长轮询
│   ├── providers/        # 外部服务 Provider（fork 新增）
│   ├── server/           # 独立服务器 CLI / monitor / 回调（fork 新增）
│   ├── storage/          # 同步游标与状态目录
│   └── util/             # 日志、随机数等
├── index.ts              # 插件注册入口
├── VERSIONING.md         # 版本与上游同步规则
├── ROADMAP.md            # 开发路线图
└── package.json
```

---

## 故障排查

### 异步回调 404

```json
{ "ok": false, "error": "unknown or expired requestId" }
```

**原因**：`requestId` 不在内存注册表里，或已超过 10 分钟 TTL。进程重启也会清空注册表。

**解决**：
- 检查 `requestId` 回调时是否原样带回
- 确保外部服务在 10 分钟内回调
- 不要把同步模式的回复再走回调接口 —— 同步模式的请求没有注册 `requestId`

### 回调 401

```json
{ "ok": false, "error": "unauthorized" }
```

回调服务器**始终校验** `callbackAuthToken`，请求必须带
`Authorization: <callbackAuthToken>`（**不加** `Bearer` 前缀）。3.0 beta 分支起没有配置这个
Token 时进程根本不会启动回调服务器 —— 换掉样例配置里的占位串再启动。

### 回调连不上 / 连接被拒

3.0 beta 分支起回调服务器默认只监听 `127.0.0.1`（`main` 上绑所有网卡）。如果外部服务运行在
另一台主机上，它连不上回调地址；此时需要显式设置 `callbackHost: "0.0.0.0"`（或具体的网卡
地址），并确保防火墙放行 `callbackPort`。

### 外部服务 401

REST 模式的 `authToken` 原样放进 `authHeader`（默认 `Authorization`），这里**不会**自动加
`Bearer`。需要 Bearer 前缀就把整个 `Bearer xxx` 写进 `authToken`。

### 回复变成兜底文案

兜底文案末尾的 `[FB-n]` 指出失败点：

| 标签 | 含义 |
|------|------|
| `[FB-1]` `[FB-2]` | 异步模式 ACK 失败（非 2xx / 网络错误） |
| `[FB-3]` | REST 同步模式返回非 2xx |
| `[FB-4]` | REST 同步模式超时或网络错误 |
| `[FB-5]` | REST 响应体为空 |
| `[FB-6]` `[FB-7]` | `requestFormat: "openai"` / `"simple"` 响应里没有回复字段 |
| `[FB-8]` | 响应体不是 JSON，且当作文本处理后为空 |
| `[FB-9]` | 当前 Node 没有全局 `WebSocket` |
| `[FB-10]` | WS 服务端返回空内容 |
| `[FB-11]` | WS 连接或交换过程出错 |

`{"text": ""}` 不会产生兜底文案，那是外部服务主动不回复。

### WebSocket 连接失败

**检查**：
- Node.js 版本 >= 22（需要原生 WebSocket）
- `endpoint` 地址是否正确
- `authMode` 配置是否与服务端匹配

---

## License

MIT
