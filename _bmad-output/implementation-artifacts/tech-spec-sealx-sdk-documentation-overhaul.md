---
title: 'SealX SDK 文档全量对齐'
slug: 'sealx-sdk-documentation-overhaul'
created: '2026-07-02 10:35'
status: 'completed'
stepsCompleted: [1, 2, 3, 4]

## Review Notes
- Adversarial review completed: 12 findings total
- 8 fixed (F1-F8: High + Medium, all classified "real")
- 4 skipped (F9-F12: Low severity, polish items — README 5min vs 6 steps, stateDiagram-v2 compat, CHANGELOG entry, migration guide)
- Resolution approach: auto-fix (High + Medium only)
tech_stack:
  - TypeScript (strict)
  - Chrome Extension APIs (chrome.runtime / chrome.tabs / chrome.storage / chrome.sidePanel)
  - Browser DOM (MutationObserver / window.postMessage / document.querySelectorAll)
  - rollup + @rollup/plugin-typescript + @rollup/plugin-commonjs
  - sealx-core ^1.0.13 (state management)
  - sealx-message ^1.0.20 (message transport protocol)
files_to_modify:
  - packages/sealx-sdk/readme.md (重写)
  - packages/sealx-sdk/docs/integration-guide.md (新建)
  - packages/sealx-sdk/docs/api-reference.md (新建)
  - docs/sdk-internal/architecture.md (新建)
  - docs/sdk-internal/message-protocol.md (新建)
  - docs/sdk-internal/session-and-hooks.md (新建)
  - packages/sealx-sdk/src/index.ts (补全 JSDoc 注释，不改逻辑)
code_patterns:
  - sealx-component boolean attribute → data-sealx-action="open" → MutationObserver → window.postMessage → content script event delegation → chrome.sidePanel.open()
  - MessagerManager.getMessager() factory → MessagerBase (send/sendStream/on/off/hooks) → WindowMessager (window.postMessage) / ContentMessager / BackgroundMessager / ExtensionMessager
  - SealxTopic (28 values, SDK uses 9: CONNECT/CHECK_INITIALIZED/BIND_PK/SIGN/BATCH_SIGN/SIGN_RESPONSE/CLOSE/LOCATE_ELEMENT/PANEL_CLOSE) + MessageChannel (9 values, SDK uses BACKGROUND/POPUP)
  - addBeforeSendHook (injects userId header) + addAfterSendHook (syncs session from response) as middleware chain
  - "sealx-signer-{channel}-{topic}" routing key for topic-based pub/sub
  - requestId correlation for request-response matching
  - AsyncGenerator for BATCH_SIGN stream (yields per-task, stops on end=true)
  - SealxProvider.register() → window.sealxSigner singleton (SealxSigner class with: id/installed/active/connected/session/account)
  - Session lifecycle: initialize → initializeSession → auto-clear timer → expire check → reconnect
  - Request cache (RequestCache) persists pending requests across page navigations (LocalStorage + in-memory fallback)
test_patterns: []
---

# Tech-Spec: SealX SDK 文档全量对齐

**Created:** 2026-07-02 10:35

## Overview

### Problem Statement

`packages/sealx-sdk/readme.md` 严重落后于当前代码实现，且仓库内完全没有面向内部维护者的架构/接口文档：

1. **对外 README 缺失新增 API**：`onPanelClose`、`registerLocatableKeys`、`onLocateElement`、`setupSealxActions`、`sendSignResponse`、`checkSealxActive`、`connectSealx` 均未在 README 中体现。
2. **Side Panel gesture relay 原理缺失**：只简单提了 `sealx-component` 属性，没有解释完整链路（`sealx-component` → `data-sealx-action="open"` → content script 事件委托 → `chrome.sidePanel.open()`），也没有说明为什么必须有 user gesture。
3. **Batch signing 未文档化**：`signBySealx(tasks[])` 返回 `AsyncGenerator<T>` 的流式用法、错误传播机制未说明。
4. **跨包架构完全空白**：`sealx-message`（传输层）、`sealx-core`（状态层）、`sealx-sdk`（对外 API + DOM 集成）三层的关系、职责边界、依赖方向没有任何文档。
5. **消息协议未文档化**：`SealxTopic` 枚举值（`CONNECT` / `BIND_PK` / `SIGN` / `BATCH_SIGN` / `SIGN_RESPONSE` / `CLOSE` / `CHECK_INITIALIZED` / `LOCATE_ELEMENT` / `PANEL_CLOSE`）的含义、流向、payload 结构均无文档。
6. **Session 同步机制未文档化**：`addAfterSendHook` 自动从 response 同步 session、`addBeforeSendHook` 自动注入 `userId` header 这些关键行为对维护者不透明。
7. **无任何端到端集成示例**：前端开发者没有"从 0 接入 SealX"的完整代码示例可参考。

### Solution

产出 **两份独立文档**，分别面向外部前端开发者（英文）和内部维护者（中文）：

| 类别 | 受众 | 语言 | 位置 | 文件 |
|---|---|---|---|---|
| 对外 SDK 对接指南 + API 参考 | 外部前端开发者 | 英文 | `packages/sealx-sdk/` | `README.md`（入口/Quick Start/API 速查）+ `docs/integration-guide.md`（对接流程/gesture relay/batch/element location/error handling/常见坑）+ `docs/api-reference.md`（每个 API 参数/返回/异常/代码示例）|
| 内部架构 & 接口文档 | 内部维护者 | 中文 | 仓库根 `docs/sdk-internal/` | `architecture.md`（三层架构/依赖图/Session 生命周期）+ `message-protocol.md`（SealxTopic × MessageChannel 矩阵/Mermaid 时序图/payload 速查）+ `session-and-hooks.md`（hooks 的 WHY/同步机制/cache TTL） |

**所有代码示例使用统一的虚构场景**："DocuSign-like" 文档签署应用（`sealx-demo-app`），从 `initSealx` 到 `onSign` 再到 `onPanelClose`，同一场景贯穿所有文档文件。读者不需要在不同文件间重建心智模型。

**API 签名自动生成**：`api-reference.md` 中的参数表 / 返回类型从源码 JSDoc 通过 TypeDoc 自动抽取，手写字部分只保留概念解释、运行时行为、完整代码示例。任务清单中包含"给公共 API 源码补齐 JSDoc 注释"。

### Scope

**In Scope:**

- ✅ 对外文档（README + `docs/integration-guide.md` + `docs/api-reference.md`），英文
- ✅ 对内文档（`docs/sdk-internal/architecture.md` + `docs/sdk-internal/message-protocol.md` + `docs/sdk-internal/session-and-hooks.md`），中文
- ✅ 跨包架构文档（`sealx-message` 传输层 / `sealx-core` 状态层 / `sealx-sdk` 对外 API + DOM 集成），每个描述引用源码位置
- ✅ 插件通信协议细节（`MessageChannel` × `SealxTopic` 矩阵表格 + Mermaid 时序图 + request/reply payload 结构）
- ✅ Session 生命周期独立章节（创建/恢复/过期/同步/缓存 TTL）
- ✅ 每个公共 API 的详细参考（入参/出参/异常类型/调用约束/代码示例），签名表从 JSDoc 自动抽取
- ✅ 端到端集成示例（用统一的 DocuSign-like 场景贯穿：init → bind → sign → listen / gesture relay / batch / element location / panel close）
- ✅ Error Handling + Common Pitfalls 独立节（对外 integration-guide 中）
- ✅ 公共 API 源码补齐 JSDoc（不改逻辑，只补注释以启用 TypeDoc）
- ✅ 对外文档只暴露 `SealxTopic` 字符串名（用于调试/日志），不暴露 payload 结构
- ✅ README 倒金字塔结构：Quick Start(5 min) → Core Concepts → Key API → Advanced(gesture/batch/locate) → Troubleshooting → Error Reference

**Out of Scope:**
- ❌ 改动 SDK 代码本身（纯文档工作）
- ❌ 扩展 UI（popup / side panel 页面）的内部实现文档
- ❌ 老版本 SDK 的迁移指南（除非发现已移除的旧 API 需要说明）

## Context for Development

### Codebase Patterns (from Investigation)

- **三层架构**：
  - `sealx-message` — 传输层。定义消息协议和传输抽象：`SealxTopic`（28 个枚举值）、`MessageChannel`（9 个枚举值）、`MessagerBase`（抽象基类，实现 `send`/`sendStream`/`on`/hooks / routing key `"sealx-signer-{channel}-{topic}"`）、5 种环境适配子类（`WindowMessager` 用 `window.postMessage`、`ContentMessager` 双通道、`ExtensionMessager`、`BackgroundMessager`、`Channel/ChannelManager` 基于 `chrome.runtime.Port` 的长连接）。
  - `sealx-core` — 状态层。定义 `SealxProvider.register()`（全局单例工厂）、`SealxSigner`（核心状态机：`installed`/`active`/`connected`/`session`/`account`）、`SealxSession`（8 字段含 `pk`/`pkKdf`/`capabilityId`/`expire`）、`SealxAccount`（6 字段含 `newPk` 换钥追踪）、`SealxSignTask`（7 字段含 `signContent`/`command`/`taskType`）、EIP-712 渲染管线、加密工具链。
  - `sealx-sdk` — 对外 API + DOM 集成。消费下面两层的公共导出，提供 16 个公共 API。

- **全局单例模式**：`SealxProvider.register()` 在 SDK 加载时立即调用。`window.sealxSigner` 是唯一实例，所有 API 围绕它操作（`sealx-sdk/src/index.ts:51`）。

- **Topic-based pub/sub routing**：
  - 消息 key 格式：`"sealx-signer-{senderChannel}-{topic}"`（`MessagerBase` 内部，`messager.ts:xxx`）
  - requestId 关联请求和响应（`SealxHeader.requestId`）
  - 通配符支持：`SealxTopic.ALL`（`'*'`）、`MessageChannel.ALL`（`'*'`）

- **Message hook 机制（middleware chain）**：
  - `addBeforeSendHook`：SDK 注入 `userId` header（`sealx-sdk/src/index.ts:96-101`）
  - `addAfterSendHook`：SDK 从 response 同步 session + account 到 `window.sealxSigner`（`sealx-sdk/src/index.ts:75-90`）
  - `MessagerBase` 内置 `syncSessionFromResponse` 更新 `this.session`（`sealx-message` messager.ts）
  - Hook 按注册顺序串行执行

- **DOM gesture bridge 完整链路**：
  1. 用户在 `<button sealx-component>` 点击
  2. SDK 的 `MutationObserver` 在加载和动态渲染时给元素加 `data-sealx-action="open"` 和 `data-sealx-id`
  3. SDK 通过 `window.postMessage({ type: 'sealx-element-updated', 'data-sealx-id' })` 通知 content script
  4. Content script 用事件委托监听 click → 调用 `chrome.sidePanel.open()`
  - 关键约束：`sidePanel.open()` 浏览器要求必须由 user gesture 触发，纯 JS 调用被拒绝

- **异常体系**：
  - sealx-sdk 层：`SealxException` → `SealxUnavailableException` / `SealxUninitializedException` / `SessionException` / `PkException` / `SignException`
  - sealx-core 层：`PinError` / `DataCorruptedError`（加密层异常）

- **缓存和重试策略**：
  - `isSealxActive()`：5 秒 TTL 缓存（`sealx-sdk/src/index.ts:216`）
  - `checkSealx()`：3×100ms 重试（`sealx-sdk/src/index.ts:904`）
  - `sealxSigner.autoCheck()`：30 秒轮询（`sealx-core` sealx-signer.ts）
  - `RequestCache`：LocalStorage + 内存双缓存，跨页面导航持久化挂起请求（`sealx-message` request-cache）

- **环境自适应**：
  - `MessagerManager.getMessager()` 自动检测运行环境：扩展页（`chrome-extension://` 协议）→ `ExtensionMessager`；web 页中的 content script → `ContentMessager`；service worker → `BackgroundMessager`；纯 web 页 → `WindowMessager`
  - SDK 作为第三方集成，始终运行在 web 页面，使用 `WindowMessager`（`window.postMessage`）与 content script 通信

### Key Architectural Diagrams to Include in Internal Docs

1. **Dependency graph**: `sealx-sdk` → `sealx-core` + `sealx-message`（Mermaid flowchart）
2. **Message flow**: web page → (WindowMessager/postMessage) → content script → (ContentMessager/chrome.runtime) → background → (ExtensionMessager) → popup/side panel（Mermaid sequence）
3. **Session lifecycle state machine**: empty → initializing → active → expiring → auto-cleared → reconnecting（Mermaid state diagram）
4. **SealxTopic × MessageChannel usage matrix**: 只列 SDK 实际使用的 9 个 topic × 2 个 channel

### Files to Reference

| File | Purpose |
| ---- | ------- |
| `packages/sealx-sdk/src/index.ts` | SDK 主入口，全部 16 个公共 API + DOM bridge + hooks 注册 |
| `packages/sealx-sdk/src/components/bind/bind-button.ts` | `sealx-component` 绑钥按钮 |
| `packages/sealx-sdk/src/components/sign/sign-button.ts` | `sealx-component` 签名按钮 |
| `packages/sealx-sdk/src/exceptions/*.ts` | SDK 层 5 个异常类 |
| `packages/sealx-sdk/src/state/plugin-state.ts` | `sealxSigner` 状态模型 |
| `packages/sealx-sdk/src/state/session.ts` | Session 状态 |
| `packages/sealx-core/src/index.ts` | core 层 barrel exports |
| `packages/sealx-core/src/sealx/sealx-provider.ts` | `SealxProvider.register()` 单例工厂 |
| `packages/sealx-core/src/sealx/sealx-signer.ts` | `SealxSigner` 类（状态 + 生命周期方法） |
| `packages/sealx-core/src/sealx/sealx-interface.ts` | `SealxSession` / `SealxAccount` / `SealxSignTask` 类型定义 |
| `packages/sealx-core/src/eip712/eip712-struct.ts` | `SignContent` / `Eip712Struct` 类型 |
| `packages/sealx-message/src/index.ts` | message 层 barrel exports |
| `packages/sealx-message/src/enums/index.ts` | `SealxTopic` (28) + `MessageChannel` (9) 枚举 |
| `packages/sealx-message/src/contracts/request.ts` | `SealxRequest` / `ReplyFunc` |
| `packages/sealx-message/src/contracts/response.ts` | `SealxResponse`（含 session/error/end 字段） |
| `packages/sealx-message/src/contracts/messager.ts` | `MessageHandle` / `MessageSend` / `MessageSendStream` / `MessageBeforeSendHook` / `MessageAfterSendHook` |
| `packages/sealx-message/src/contracts/message.ts` | `SealxHeader` / `SignTask` / `SignResult` 等消息契约 |
| `packages/sealx-message/src/messager/messager-manager.ts` | `MessagerManager.getMessager()` 工厂 |
| `packages/sealx-message/src/messager/messager.ts` | `MessagerBase` 抽象基类（send/sendStream/on/hooks/routing） |
| `packages/sealx-message/src/messager/window-messager.ts` | `WindowMessager`（postMessage 传输，SDK 使用此实现） |
| `packages/sealx-message/src/messager/content-messager.ts` | `ContentMessager`（content script 侧实现） |
| `packages/sealx-message/src/request-cache/index.ts` | `RequestCache` 持久化当前请求 |
| `packages/sealx-sdk/readme.md` | 当前过时文档（将重写） |

### Technical Decisions

1. **文档分两套**：对外英文（README + docs/）+ 对内中文（仓库根 docs/sdk-internal/）。npm 消费者以英文为主，内部维护者用中文沟通更高效。

2. **文件数量：外 3 + 内 3 = 共 6 个**：
   - 对外：`README.md`（入口/Quick Start/API 速查）+ `docs/integration-guide.md`（对接流程/gesture relay/batch/element location/error handling/常见坑）+ `docs/api-reference.md`（API 详情/代码示例，签名表从 JSDoc 抽取）
   - 对内：`docs/sdk-internal/architecture.md`（三层架构/依赖图/Session 生命周期）+ `docs/sdk-internal/message-protocol.md`（SealxTopic × MessageChannel 矩阵/Mermaid 时序图）+ `docs/sdk-internal/session-and-hooks.md`（hooks 的 WHY/同步机制）
   - 原则：每个文件有明确的单一读者和唯一目的。不做信息碎片化。

3. **API Reference 混合方案**：参数表/返回类型从源码 JSDoc 通过 TypeDoc 自动生成（包内 `docs/api/` 作为生成产物）。手写 `api-reference.md` 只保留概念解释、运行时行为、完整代码示例。**不改源码逻辑，只补 JSDoc 注释**。

4. **统一虚构场景贯穿所有示例**："DocuSign-like" 文档签署应用，全部示例 TypeScript、自包含、可 copy-paste。读者跨文件阅读时不需要重复建立心智模型。

5. **外部文档倒金字塔结构**：`README.md` 独立完整（5 分钟跑通），`docs/integration-guide.md` 深入典型场景和常见坑，`docs/api-reference.md` 作为完整参考（不是教程）。

6. **内外文档边界原则**：需要读 sealx-core / sealx-message 源码才能理解 → 内部；只涉及调用公共 API → 外部。**SealxTopic 枚举值**处于边界：外部文档只提名字（方便写日志/调试），内部文档展示完整 payload 结构。

7. **内部架构描述的"可验证性原则"**：每个架构描述必须至少引用一个源码位置（例如 `sealx-sdk/src/index.ts:96`）。读者可以跳转到对应源码自行验证。

8. **MessageChannel × SealxTopic 矩阵用 Markdown 表格 + Mermaid 时序图**（GitHub 原生渲染）。关键流：CONNECT 会话建立、SIGN 单次签名完整链路、BATCH_SIGN 流式交互、CHECK_INITIALIZED 双向用途。

9. **Session 生命周期独立成节**（内部 architecture.md 中）：创建(initSealx)、恢复(connectSealx)、过期(`expire < Date.now()`)、同步(afterSendHook)、缓存 TTL(isSealxActive 5s/checkSealx 3×100ms)。用一个 Mermaid 状态机图展示转换条件。

10. **Error Handling 不分散**：所有异常类型、触发条件、恢复动作、`instanceof` 判断模式集中写在 `integration-guide.md` 的 "Error Handling" 独立节，API reference 中交叉引用。

## Implementation Plan

### Tasks

**Phase 1: Source Code Foundation（基础 — 先补 JSDoc 再写文档）**

- [x] **Task 1: 补全 index.ts 公共 API 的 JSDoc 注释**
  - File: `packages/sealx-sdk/src/index.ts`
  - Action: 为以下 16 个 export 补齐完整 JSDoc（@param / @returns / @throws / @remarks / @example），不改任何逻辑代码：
    - `setupSealxActions`（L111）
    - `isSealxActive`（L238）
    - `initSealx`（L294）
    - `connectSealx`（L383）
    - `bindSealx`（L486）
    - `signBySealx`（L605）
    - `isSessionAvailable`（L695）
    - `sealxActive`（L703，@deprecated）
    - `sendSignResponse`（L736）
    - `onSign`（L817）
    - `closeSealx`（L875）
    - `checkSealx`（L903）
    - `checkSealxActive`（L953）
    - `registerLocatableKeys`（L1078）
    - `onLocateElement`（L1138）
    - `onPanelClose`（L1202）
  - Notes:
    - 现有部分函数已有 JSDoc（如 `isSealxActive`、`initSealx`），检查其准确性并补全缺失字段后保留
    - 异常类型用 `{@link SealxUnavailableException}` 等交叉引用
    - signBySealx 的 `@returns` 要覆盖单任务返回 `Promise<T>` 和批量返回 `AsyncGenerator<T>` 两种情况
    - `onSign` 的 JSDoc 要说明 `taskId` 参数可选时监听所有 sign-response
  - Verify: `npx tsc --noEmit` 通过

**Phase 2: Internal Architecture Documentation（对内中文文档）**

- [x] **Task 2: 创建内部架构文档**
  - File: `docs/sdk-internal/architecture.md`（新建）
  - Action:
    1. 三层架构概览（Mermaid flowchart 依赖图）：`sealx-sdk` → `sealx-core` + `sealx-message`
    2. 每层职责一句话 + 关键导出清单（引用源码路径）
    3. `SealxProvider.register()` → `window.sealxSigner` 单例模式（引用 `sealx-core/src/sealx/sealx-provider.ts`）
    4. `SealxSigner` 状态模型：列出 `id`/`installed`/`active`/`connected`/`session`/`account` 的含义和默认值（引用 `sealx-core/src/sealx/sealx-signer.ts`）
    5. `SealxSession` 和 `SealxAccount` 类型定义表（引用 `sealx-core/src/sealx/sealx-interface.ts`）
    6. Session 生命周期：Mermaid state diagram（empty → initializing → active → expiring → auto-cleared → reconnecting），标注每一步对应的 SDK API
    7. 环境自适应：MessagerManager 工厂的 5 种输出及其触发条件
  - Notes: 每个架构描述引用至少一个源码位置（文件 + 行号）

- [x] **Task 3: 创建消息协议文档**
  - File: `docs/sdk-internal/message-protocol.md`（新建）
  - Action:
    1. MessageChannel（9 个所有值）和 SealxTopic（列全部 28 个值）表格
    2. **SDK 使用的 Topic × Channel 矩阵**：9 个 SDK 使用的 topic × 2 个 channel（BACKGROUND / POPUP），标注谁发给谁
    3. SealxRequest / SealxResponse 结构（header / payload / reply / session / error / end 字段用途）
    4. 3 条核心流的 Mermaid 时序图：
       - CONNECT：web page → WindowMessager → ContentMessager → BackgroundMessager → 返回 session+account → SDK 同步
       - SIGN：web page → WindowMessager → ContentMessager → ExtensionMessager(popup) → 用户确认 → SIGN_RESPONSE 返回 → SDK sendSignResponse ack
       - BATCH_SIGN：同上但用 sendStream / AsyncGenerator，多轮 yield
    5. CHECK_INITIALIZED 双向用途表：主动 query vs 被动监听
    6. RequestCache 持久化机制：何时写入（请求发起前）、何时消费（新页面加载后读取）
  - Notes: 对外文档不暴露的 payload 结构（如 header 字段、session 同步细节）全部写在这里

- [x] **Task 4: 创建 Session & Hooks 内部文档**
  - File: `docs/sdk-internal/session-and-hooks.md`（新建）
  - Action:
    1. `addBeforeSendHook`：注入 `userId` header（`sealx-sdk/src/index.ts:96-101`），Why 存在（避免每个 API 手动传 userId）
    2. `addAfterSendHook`：`syncSignerSessionFromResponse`（`sealx-sdk/src/index.ts:75-90`），Why 存在（自动同步 session，避免过期后 stale），和 MessagerBase 内置 sync 的关系
    3. `MessagerBase.syncSessionFromResponse` 与 SDK 层 hook 的区别（base 只更新 `messager.session`，SDK 额外更新 `sealxSigner`）
    4. 缓存和重试全景：`isSealxActive()` 5s TTL（`sealx-sdk/src/index.ts:216`）、`checkSealx()` 3×100ms（`sealx-sdk/src/index.ts:904`）、`sealxSigner.autoCheck()` 30s（`sealx-core` sealx-signer.ts）、RequestCache（`sealx-message` request-cache）
    5. Session 过期 → 自动清除 → 重连的完整时间线（用数字示例：expire 值、timer 触发时机）
    6. Hook 注册顺序的影响：为什么 beforeSend 在 afterSend 之前注册
    7. `messager.session = sealxSigner.session` 赋值时机（initSealx / connectSealx 末尾），以及为什么不每次自动赋值
  - Notes: 所有缓存值/超时值精确到源码数字

**Phase 3: External API Reference（对外英文，依赖 Phase 1 JSDoc）**

- [x] **Task 5: 创建 API Reference 文档**
  - File: `packages/sealx-sdk/docs/api-reference.md`（新建）
  - Action:
    1. 按功能分组列出全部 16 个公共 API：
       - Lifecycle: `isSealxActive`, `initSealx`, `connectSealx`, `closeSealx`, `checkSealx`, `checkSealxActive`, `isSessionAvailable`, `sealxActive` (@deprecated)
       - Signing: `bindSealx`, `signBySealx`, `sendSignResponse`, `onSign`
       - DOM Integration: `setupSealxActions`, `registerLocatableKeys`, `onLocateElement`
       - Events: `onPanelClose`
    2. 每个 API 包含：签名（TS 类型）、Parameters 表、Returns 表、Throws 表（异常类型 + 触发条件）、Runtime Behavior（关键实现细节，如 `sendSignResponse` 自动发 CLOSE 的 500ms delay）、Code Example（基于 sealx-demo-app 场景）
    3. `signBySealx` 写两个例子：单任务 Promise + 批量 AsyncGenerator for-await-of
    4. 异常类型速查：`SealxUnavailableException` / `SealxUninitializedException` / `SessionException` / `PkException` / `SignException` 各自含义和恢复动作
  - Notes: 签名表描述每个字段的含义（如 `SealxSignTask.command` 取值 `"signPersonal"` / `"signTypedData"`）

**Phase 4: External Integration Guide（对外英文，依赖 Phase 1 JSDoc）**

- [x] **Task 6: 创建端到端对接指南**
  - File: `packages/sealx-sdk/docs/integration-guide.md`（新建）
  - Action:
    1. **Overview**：sealx-demo-app 场景介绍，"读完本文档你能做什么"
    2. **Quick Start（5min）**：5 步最小化接入 — install → check active → init → bind → sign → listen response（全部用 demo-app 的代码示例）
    3. **Side Panel Gesture Relay**（扩充前 README 内容）：
       - 完整链路图（Mermaid sequence）
       - `sealx-component` attribute 用法
       - 为什么需要 user gesture（Chrome sidePanel.open 限制）
       - MutationObserver 自动扫描机制
       - `window.postMessage` 通知 content script
       - React/Vue 框架集成注意事项（动态渲染时仍需 MutationObserver 覆盖）
    4. **Batch Signing**：`signBySealx(tasks[])` → `AsyncGenerator` 的完整流式处理、错误传播、for-await-of 用法
    5. **Element Location**：`registerLocatableKeys` + `onLocateElement` 的用法，`data-key` 属性约定
    6. **Panel Close Events**：`onPanelClose` 用法，React useEffect cleanup pattern
    7. **Error Handling（独立节）**：异常类型树、instanceof 判断模式、每种异常的意思 + 恢复动作 + 示例
    8. **Common Pitfalls**：
       - 误用 `sealx-component` 赋值（写了 `sealx-component="true"` 反而混淆）
       - 在非 user gesture 下调用 signBySealx 浏览器拒绝 sidePanel
       - 忘记 await `initSealx` 直接调 `bindSealx`
       - `signBySealx` 返回 AsyncGenerator 时错误处理方式不同于 Promise
       - `onSign` 没传 taskId 会收到所有 task 的回调
  - Notes: 所有例子用 sealx-demo-app 上下文，完整自包含

**Phase 5: README Rewrite（对外英文入口，依赖 Phase 4+5 完成）**

- [x] **Task 7: 重写包内 README**
  - File: `packages/sealx-sdk/readme.md`（重写）
  - Action:
    1. 保留现有的 Installation 节（npm install sealx-sdk）
    2. **Quick Start**（5min 最小化接入）：5 步代码示例
    3. **Core Concepts**（3-4 段话解释三层关键概念）：
       - Extension availability check
       - Session lifecycle（create once, reuse via auto-sync）
       - User gesture requirement for side panel
       - `sealx-component` gesture bridge
    4. **API Overview**（分组速查表，每 API 一行 + 一句话）：不展开细节，链接到 api-reference.md
    5. **Advanced Topics**（3 个核心高级场景，每场景一段代码 + 链接到 integration-guide.md）：
       - Side Panel Gesture Relay
       - Batch Signing with AsyncGenerator
       - Element Location & Panel Close Events
    6. **Error Reference**（异常类型速查表 + instanceof 示例，链接到 integration-guide.md 的 Error Handling 节）
    7. **Links**：指向 `docs/api-reference.md`、`docs/integration-guide.md`
  - Notes: README 的长度控制在当前 README 的 1.5 倍以内（约 250-350 行），太长的内容用链接引出

### Acceptance Criteria

- [ ] **AC-HappyPath-1**: Given 一个 npm 安装 sealx-sdk 的项目，When 开发者按 README Quick Start 5 步操作（install→isSealxActive→initSealx→bindSealx→signBySealx），Then 能在 5 分钟内跑通首次签名（代码可 copy-paste 不报错）
- [ ] **AC-HappyPath-2**: Given 相同的项目，When 开发者阅读 integration-guide.md 的 Batch Signing 节，Then 能写出一个 for-await-of 批量签名循环，按文档示例处理每个 task 的结果
- [ ] **AC-HappyPath-3**: Given 相同的项目，When 开发者在 React 组件中添加 `onPanelClose` 监听，Then 按 integration-guide.md 示例能在 panel 关闭时触发 setState
- [ ] **AC-HappyPath-4**: Given 内部维护者首次阅读 SDK 源码，When 按 architecture.md → message-protocol.md → session-and-hooks.md 顺序读完，Then 能画出完整的消息流图，不需要额外问问题
- [ ] **AC-HappyPath-5**: Given 内部维护者需要新增一个 SealxTopic，When 按 message-protocol.md 的矩阵查哪个 channel，Then 能直接找到哪个 channel 该用，不需要 grep 源码

- [ ] **AC-ErrorHandling-1**: Given 开发者未安装 SealX 扩展，When 调用 `initSealx('user')`，Then 抛出 `SealxUnavailableException`，且按文档示例用 `instanceof` 可正确捕获
- [ ] **AC-ErrorHandling-2**: Given 开发者未调 `initSealx` 直接调 `bindSealx()`，Then 抛出 `SealxUninitializedException`，且按文档的 Error Handling 节能找到正确恢复动作（先调 initSealx）
- [ ] **AC-ErrorHandling-3**: Given 开发者在非 user gesture 下调用 `signBySealx`，Then 浏览器拒绝 sidePanel.open，且按 Common Pitfalls 节能找到原因和解决方案（必须用 sealx-component button 触发）

- [ ] **AC-Consistency-1**: Given `docs/api-reference.md` 中的 API 签名，When maintainer 抽样核对任意 3 个 API 的 `@param`/`@returns`/`@throws` 与 `index.ts` 源码一致，Then 全部匹配
- [ ] **AC-Consistency-2**: Given `docs/sdk-internal/architecture.md` 中的架构描述，When maintainer 抽查 5 个源码引用，Then 每个引用指向的行号对应的代码确实描述被引用内容
- [ ] **AC-Consistency-3**: Given sealx-demo-app 作为统一场景，When 跨越 README → integration-guide → api-reference 任意一篇文档，Then 所有示例代码中的变量名、函数名、流程一致（不出现场景断裂）

- [ ] **AC-Edge-1**: Given `signBySealx(tasks[])` 批量签名中某任务返回 error，Then `integration-guide.md` 的批量示例有 try-catch 包裹并展示用 `SignException` 捕获的场景
- [ ] **AC-Edge-2**: Given `isSealxActive()` 缓存期内（5 秒内连续调用 3 次），Then `api-reference.md` 的 Runtime Behavior 注明"cached for 5s, repeated calls within TTL return cached result"
- [ ] **AC-Edge-3**: Given `sendSignResponse` 被调用，Then 文档明确说明它会自动发送 CLOSE 消息（500ms delay），调用方无需手动 closeSealx

- [ ] **AC-JSDoc-1**: Given `npx tsc --noEmit`，When JSDoc 注解已补全，Then 编译通过无新增错误
- [ ] **AC-JSDoc-2**: Given 补全后的 JSDoc，When 运行 TypeDoc 生成文档，Then 输出至少包含 16 个公共 API 的参数/返回/异常字段

## Additional Context

### Dependencies

- 依赖 `sealx-core`、`sealx-message` 包的最新源码（已安装，版本见 `packages/sealx-sdk/package.json`：`sealx-core@^1.0.13`、`sealx-message@^1.0.20`）
- 无需修改任何 package 的依赖

### Testing Strategy

文档类产出无自动化测试。验收方式：
- 对外文档：每篇由 maintainer 抽样核对 3 个 API 签名与实际 `index.ts` 一致
- 内部文档：按"可验证性原则"抽查架构描述是否引用了正确源码位置
- JSDoc 补全不影响编译产物：`npx tsc --noEmit` 必须通过

### Doc Sync Checklist

任何改动 `packages/sealx-sdk/src/index.ts` 公共 API 的 PR，必须：
1. 更新对应 JSDoc 注释（签名变更时自动触发 TypeDoc 重生成）
2. 检查 README.md Quick Start / API 概览表是否仍正确
3. 检查 `docs/api-reference.md` 中该 API 的概念描述是否仍准确
4. 如果新增 API，在 `docs/integration-guide.md` 添加对应章节
5. 如果变更涉及消息协议，同步更新内部 `docs/sdk-internal/message-protocol.md`

### Notes

- README 中现有的"Side Panel Gesture Relay"小节内容将移入 `integration-guide.md`，README 只保留概要 + 链接。扩充内容包括：完整链路图（`sealx-component` → `data-sealx-action` → MutationObserver → window.postMessage → content script 事件委托 → `chrome.sidePanel.open()`）、为什么需要 user gesture、框架集成指南（React/Vue）。
- README 中现有的"Message Channels"小节内容将移入内部 `message-protocol.md`，内部展示 `SealxTopic` × `MessageChannel` 的完整矩阵（Markdown 表格）+ CONNECT / SIGN / BATCH_SIGN 三条核心流 Mermaid 时序图。
- `SealxTopic.CHECK_INITIALIZED` 的双重用途（主动 query → `checkSealx()` / 被动监听 → `checkSealxActive()` 的 `setInterval` + 全局 listener）要在内部文档中明确区分。
- `sendSignResponse` 内部有 500ms 延迟发 `CLOSE` 的逻辑，对外文档要说明"调用方无需手动关闭 popup / side panel"。
- `addBeforeSendHook` / `addAfterSendHook` 是内部机制（`sealx-sdk/src/index.ts:84-101`），对外文档完全不暴露，内部 `session-and-hooks.md` 详写 WHY + 改动影响。
- 统一场景 `sealx-demo-app` 细节：一个 React + TypeScript 的文档签署 SPA，包含文档列表、签署按钮（带 `sealx-component`）、签名页（展示 `data-key` 可定位字段）。
- 不改动现有 `docs/project-overview.md`、`docs/feature清单.md`、`docs/signing-session-security-optimization.md`。
