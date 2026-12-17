# Bind/Sign 修复与 Auth-Secret 实现计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 修复 bind 全链路身份断裂（`Connection lose`）、让 bind/sign 都经过登录会话与面板确认、消除面板启动时的 Home 闪烁，并用每次登录生成的 auth-secret 对敏感操作做 HMAC 验签。

**Architecture:** 三层改动叠加——(1) 身份与授权：统一 BIND_PK 契约、面板路由按请求方身份校验、后台 handler 校验 session、`addUser` 改为 upsert；(2) 启动路由：判定依据从「怎么打开」改为「缓存里有没有新鲜请求」；(3) 消息鉴权：secret 按 sessionId 存 `chrome.storage.session`（不落盘、TRUSTED_CONTEXTS），log in 回包下发，面板对敏感请求 HMAC 签名，后台入口验签 + requestId 防重放。

**Tech Stack:** TypeScript / React / Zustand / Vite / Chrome MV3 (sidePanel, storage.session) / Web Crypto API；测试用 Node 内置 `node --test`（沿用 `extension/test/*.test.mjs` 模式），E2E 用 Playwright + 已构建的 `dist_chrome`。

---

## 前置约定

- 所有命令在仓库根 `/Users/wang/workspace/sealx-signer` 执行，除非标注 `cd extension`。
- 纯逻辑放 `*.js`（可被 TS import、可被 node 测），编排放 `.ts/.tsx`。
- 提交信息沿用仓库风格（`fix(...)` / `feat(...)` / `security(...)`）。
- 最终验证需重新构建扩展：`cd extension && npm run build`，然后在 `chrome://extensions` 重新加载 `extension/dist_chrome`。
- 测试命令：`cd extension && npm test`（当前跑 `kdf-migration` + `pin-throttle`；每个任务追加自己的测试文件后，把文件名加进 `package.json` 的 `test` 脚本）。

---

### Task 1: 纯函数 `verifyAuth`（验签与防重放）

**Files:**
- Create: `extension/src/entries/background/utils/auth.js`
- Test: `extension/test/auth-verify.test.mjs`

**Step 1: 写失败测试**

```js
// extension/test/auth-verify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stableStringify, buildAuthBody, verifyAuthSignature } from '../src/entries/background/utils/auth.js';

const FIXED_NOW = 1_700_000_000_000;

test('stableStringify is order-independent', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
});

test('stableStringify keeps arrays and undefined-wrapped objects consistent', () => {
  assert.equal(stableStringify({ t: 'sign', p: [1, 2] }), stableStringify({ p: [1, 2], t: 'sign' }));
});

test('buildAuthBody covers topic/payload/requestId/issuedAt', () => {
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
  assert.deepEqual(body, { topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
});

test('verifyAuthSignature rejects missing/invalid fields', async () => {
  const secret = 'ab'.repeat(32);
  const good = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-1-2', issuedAt: FIXED_NOW });
  // no sig
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: {}, now: FIXED_NOW, seen: new Set() }), 'AUTH_INVALID');
  // stale timestamp
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: { sig: 'x'.repeat(64), issuedAt: FIXED_NOW, requestId: 'QN-1-2' }, now: FIXED_NOW + 61_000, seen: new Set() }), 'AUTH_INVALID');
  // replay
  const sig = await import('../src/entries/background/utils/auth.js').then(m => m.computeSignature(secret, good));
  const seen = new Set(['QN-1-2']);
  assert.equal(await verifyAuthSignature({ secret, body: good, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-1-2' }, now: FIXED_NOW, seen }), 'AUTH_INVALID');
});

test('verifyAuthSignature accepts a fresh, unique, correctly-signed body', async () => {
  const secret = 'cd'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-9-9', issuedAt: FIXED_NOW });
  const sig = await (await import('../src/entries/background/utils/auth.js')).computeSignature(secret, body);
  assert.equal(await verifyAuthSignature({ secret, body, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-9-9' }, now: FIXED_NOW, seen: new Set() }), null);
});

test('verifyAuthSignature rejects a tampered payload', async () => {
  const secret = 'ef'.repeat(32);
  const body = buildAuthBody({ topic: 'sign', payload: { x: 1 }, requestId: 'QN-3-3', issuedAt: FIXED_NOW });
  const sig = await (await import('../src/entries/background/utils/auth.js')).computeSignature(secret, body);
  const tampered = { ...body, payload: { x: 2 } };
  assert.equal(await verifyAuthSignature({ secret, body: tampered, auth: { sig, issuedAt: FIXED_NOW, requestId: 'QN-3-3' }, now: FIXED_NOW, seen: new Set() }), 'AUTH_INVALID');
});
```

**Step 2: 运行确认失败**

Run: `cd extension && node --test test/auth-verify.test.mjs`
Expected: FAIL（`Cannot find module '../src/entries/background/utils/auth.js'`）

**Step 3: 最小实现**

```js
// extension/src/entries/background/utils/auth.js
// Pure HMAC verification for panel-originated sensitive requests.
// Kept plain JS so it can be imported by TS code and tested with node --test.
const MAX_SKEW_MS = 60_000;

const toHex = (bytes) => Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');

export const stableStringify = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
};

export const buildAuthBody = ({ topic, payload, requestId, issuedAt }) => ({ topic, payload, requestId, issuedAt });

// WebCrypto is available in the MV3 service worker and in Node >= 20 globalThis.crypto.
export const computeSignature = async (secretHex, body) => {
    const key = await crypto.subtle.importKey(
        'raw',
        new Uint8Array(secretHex.match(/.{1,2}/g).map(b => parseInt(b, 16))),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const buf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(stableStringify(body)));
    return toHex(buf);
};

const timingSafeEqual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
};

/**
 * Returns null when valid, else an error code.
 * @param {{secret: string, body: object, auth: {sig?: string, issuedAt?: number, requestId?: string}, now: number, seen: Set<string>}} p
 */
export const verifyAuthSignature = async ({ secret, body, auth, now, seen }) => {
    if (!auth?.sig || typeof auth.sig !== 'string') return 'AUTH_INVALID';
    if (!Number.isFinite(auth.issuedAt) || Math.abs(now - auth.issuedAt) > MAX_SKEW_MS) return 'AUTH_INVALID';
    if (!auth.requestId || seen.has(auth.requestId)) return 'AUTH_INVALID';
    const expected = await computeSignature(secret, body);
    return timingSafeEqual(expected, auth.sig) ? null : 'AUTH_INVALID';
};
```

**Step 4: 运行确认通过**

Run: `cd extension && node --test test/auth-verify.test.mjs`
Expected: PASS（6 tests）

**Step 5: 加入测试脚本并提交**

把 `test/auth-verify.test.mjs` 追加到 `extension/package.json` 的 `test` 脚本：
```json
"test": "node --test test/kdf-migration.test.mjs test/pin-throttle.test.mjs test/auth-verify.test.mjs"
```
Run: `cd extension && npm test`
Expected: 全部 PASS

```bash
git add extension/src/entries/background/utils/auth.js extension/test/auth-verify.test.mjs extension/package.json
git commit -m "feat(auth): add HMAC verifier for panel-originated sensitive requests"
```

---

### Task 2: 纯函数 `selectStartupRequest`（启动时该不该恢复请求）

**Files:**
- Create: `extension/src/providers/startup-request.js`
- Test: `extension/test/startup-request.test.mjs`

**Step 1: 写失败测试**

```js
// extension/test/startup-request.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectStartupRequest, BUSINESS_TOPICS } from '../src/providers/startup-request.js';

const NOW = 1_700_000_000_000;
const fresh = (over = {}) => ({
  topic: 'bind-pk',
  header: { requestId: 'QN-1-1', tabId: 7, receivedAt: NOW - 1000 },
  ...over,
});

test('BUSINESS_TOPICS covers bind and sign topics', () => {
  assert.ok(BUSINESS_TOPICS.has('bind-pk'));
  assert.ok(BUSINESS_TOPICS.has('sign'));
  assert.ok(BUSINESS_TOPICS.has('batch-sign'));
});

test('returns the request when fresh, business-topic, tab matches', () => {
  assert.equal(selectStartupRequest(fresh(), { now: NOW, activeTabId: 7 }), fresh());
});

test('rejects stale requests (older than maxAge)', () => {
  const req = fresh();
  req.header.receivedAt = NOW - 61_000;
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), null);
});

test('rejects non-business topics', () => {
  const req = fresh({ topic: 'check-initialized' });
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), null);
});

test('rejects when request belongs to another tab', () => {
  assert.equal(selectStartupRequest(fresh(), { now: NOW, activeTabId: 9 }), null);
});

test('accepts when activeTabId is unknown (null)', () => {
  assert.equal(selectStartupRequest(fresh(), { now: NOW, activeTabId: null }), fresh());
});

test('rejects null request', () => {
  assert.equal(selectStartupRequest(null, { now: NOW, activeTabId: 7 }), null);
});
```

**Step 2: 运行确认失败**

Run: `cd extension && node --test test/startup-request.test.mjs`
Expected: FAIL（module not found）

**Step 3: 最小实现**

```js
// extension/src/providers/startup-request.js
// Pure decision helper: should the panel restore a cached request on startup instead of
// rendering Home? Kept out of the React provider so it is unit-testable.
export const BUSINESS_TOPICS = new Set(['bind-pk', 'sign', 'batch-sign']);

export const STARTUP_REQUEST_MAX_AGE_MS = 60_000;

const topicName = (req) => {
    const t = req?.topic;
    return typeof t === 'string' ? t : '';
};

/**
 * @param {any} req cached SealxRequest (may be null)
 * @param {{now: number, activeTabId: number | null}} opts
 * @returns {any} the request if it should be restored, else null
 */
export const selectStartupRequest = (req, { now, activeTabId }) => {
    if (!req || !req.header) return null;
    if (!BUSINESS_TOPICS.has(topicName(req))) return null;
    const receivedAt = Number(req.header.receivedAt);
    if (!Number.isFinite(receivedAt) || now - receivedAt > STARTUP_REQUEST_MAX_AGE_MS) return null;
    const reqTab = req.header.tabId;
    if (activeTabId != null && reqTab != null && reqTab !== activeTabId) return null;
    return req;
};
```

> 注：`topic` 比较用字符串值（`SealxTopic.BIND_PK` 的枚举值就是 `'bind-pk'` 等）。若枚举值不同，先用 `node -e "console.log(require('./packages/sealx-message/src/enums').SealxTopic)"` 确认并同步本文件与测试。

**Step 4: 运行确认通过**

Run: `cd extension && node --test test/startup-request.test.mjs`
Expected: PASS（7 tests）

**Step 5: 加入脚本并提交**

```json
"test": "node --test test/kdf-migration.test.mjs test/pin-throttle.test.mjs test/auth-verify.test.mjs test/startup-request.test.mjs"
```
```bash
git add extension/src/providers/startup-request.js extension/test/startup-request.test.mjs extension/package.json
git commit -m "feat(panel): add pure startup-request selection helper"
```

---

### Task 3: 请求缓存写入时间戳（为新鲜度判定提供依据）

**Files:**
- Modify: `extension/src/entries/background/index.ts:176-196`（onForward）
- Modify: `extension/src/entries/background/index.ts:100-174`（CONNECT 缓存写入，`:133`）

**Step 1: 写失败测试（纯缓存行为）**

在 `extension/test/startup-request.test.mjs` 追加：

```js
test('receivedAt is stamped on the header so freshness can be judged later', () => {
  // Contract test: onForward must set header.receivedAt = Date.now() before caching.
  // Verified structurally in integration; here we assert the selector consumes it.
  const req = fresh();
  req.header.receivedAt = Date.now();
  assert.equal(selectStartupRequest(req, { now: Date.now(), activeTabId: 7 }), req);
});
```

**Step 2: 运行** `cd extension && npm test` → 仍 PASS（该用例只确认契约字段）。

**Step 3: 实现**

在 `onForward` 里、`requestCache.set(request)` 之前：
```ts
request.header.receivedAt = Date.now()
```
CONNECT 的 `requestCache.set(request)`（`:133`）之前同样加：
```ts
request.header.receivedAt = Date.now()
```

**Step 4: 构建确认类型正确**

Run: `cd extension && npx tsc -p tsconfig.app.json --noEmit`
Expected: 无新增错误（若该命令在仓库中不适用于 popup，记录实际错误输出并改用 `npm run build` 验证）。

**Step 5: 提交**

```bash
git add extension/src/entries/background/index.ts
git commit -m "feat(panel): stamp receivedAt on cached requests"
```

---

### Task 4: SDK bindSealx 发送结构化身份

**Files:**
- Modify: `packages/sealx-sdk/src/index.ts:523-573`（bindSealx）
- Modify: `packages/sealx-sdk/src/index.ts:531-536`（account 合并）

**Step 1: 写失败测试（契约断言）**

Create: `packages/sealx-sdk/test/bind-contract.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('bindSealx sends a structured { userId, host } payload', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(src, /SealxTopic\.BIND_PK/, 'BIND_PK topic present');
  // payload must be an object with userId (not a bare userId expression)
  const sendBlock = src.slice(src.indexOf('const res = await messager.send('), src.indexOf('SealxTopic.BIND_PK'));
  assert.match(sendBlock, /userId/, 'payload includes userId');
  assert.match(sendBlock, /host/, 'payload includes host');
});

test('bindSealx merges account instead of replacing it', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /sealxSigner\.account = \{\s*userId(\s*,[^}]*)?\s*\}/, 'no full replacement');
  assert.match(src, /\.\.\.sealxSigner\.account/, 'merge spread present');
});
```

**Step 2: 运行确认失败**

Run: `cd packages/sealx-sdk && node --test test/bind-contract.test.mjs`
Expected: FAIL（当前 payload 是裸 `account.userId`；account 是整体替换）

**Step 3: 实现**

把 bindSealx 中：
```ts
if (userId && userId != sealxSigner.account?.userId) {
    sealxSigner.account = { userId };
}
```
改为：
```ts
if (userId && userId != sealxSigner.account?.userId) {
    sealxSigner.account = { ...(sealxSigner.account ?? {}), userId };
}
```
并把发送改为（host 取会话 host）：
```ts
const res = await messager.send(
    {
        userId: sealxSigner.account.userId,
        host: sealxSigner.session?.host ?? '',
    },
    SealxTopic.BIND_PK,
    CHANNEL_POPUP,
);
```
发送成功后持久化 account（替换 `closeSealx()` 之前）：
```ts
if (sealxSigner.account) await sealxSigner.initializeAccount(sealxSigner.account);
```

**Step 4: 运行确认通过**

Run: `cd packages/sealx-sdk && node --test test/bind-contract.test.mjs`
Expected: PASS

**Step 5: 提交**

```bash
git add packages/sealx-sdk/src/index.ts packages/sealx-sdk/test/bind-contract.test.mjs
git commit -m "feat(sdk): send structured userId/host in bindSealx"
```

---

### Task 5: `addUser` 改为 upsert（bind 的 pk 真正落库）

**Files:**
- Modify: `extension/src/entries/background/state/index.ts:770-796`
- Test: `extension/test/add-user-upsert.test.mjs`

**Step 1: 写失败测试（用内存 storage 桩）**

先确认 `addUser` 依赖的 `dbStorageWrapper` 能否注入桩；若不能，则本任务改为「抽取纯 upsert 合并函数 + 测试该函数」。Create: `extension/src/entries/background/utils/user-record.js` + `extension/test/user-record.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeUserRecord } from '../src/entries/background/utils/user-record.js';

test('creates a new record with pk', () => {
  const rec = mergeUserRecord(null, { userId: 'u1', host: 'a.com', pk: '0xabc' });
  assert.equal(rec.pk, '0xabc');
  assert.equal(rec.userId, 'u1');
  assert.equal(rec.host, 'a.com');
  assert.ok(rec.id);
});

test('updates pk on an existing record', () => {
  const existing = { id: 'k', userId: 'u1', host: 'a.com', pk: '', email: 'e' };
  const rec = mergeUserRecord(existing, { pk: '0xnew' });
  assert.equal(rec.pk, '0xnew');
  assert.equal(rec.email, 'e', 'other fields preserved');
});

test('does not clear pk when no pk provided', () => {
  const existing = { id: 'k', userId: 'u1', host: 'a.com', pk: '0xold' };
  const rec = mergeUserRecord(existing, {});
  assert.equal(rec.pk, '0xold');
});
```

**Step 2: 运行确认失败** → module not found。

**Step 3: 实现**

```js
// extension/src/entries/background/utils/user-record.js
import CryptoJS from 'crypto-js';

export const mergeUserRecord = (existing, input) => {
    const userId = input.userId ?? existing?.userId ?? '';
    const host = input.host ?? existing?.host ?? '';
    const id = existing?.id ?? CryptoJS.MD5(`${host}:${userId}`).toString();
    const record = existing ?? { id, host, userId, email: '', userName: '', pk: '' };
    if (input.pk) record.pk = input.pk;
    return record;
};
```
然后 `addUser` 改为：
```ts
const existing = await db.getItem<SealxAccount>(key)
const record = mergeUserRecord(existing, { userId, host, ...(user ?? {}) })
if (!existing || (user && user.pk)) await db.setItem(key, record)
return record
```
（保留原有 `finally { db.close() }`。）

**Step 4: 运行** `cd extension && node --test test/user-record.test.mjs` → PASS；再 `npm test` 全绿。

**Step 5: 提交**

```bash
git add extension/src/entries/background/state/index.ts extension/src/entries/background/utils/user-record.js extension/test/user-record.test.mjs extension/package.json
git commit -m "fix(state): make addUser upsert pk for existing records"
```

---

### Task 6: 后台 BIND_PK 加 session 校验 + payload 新契约

**Files:**
- Modify: `extension/src/entries/background/index.ts:290-295`
- Modify: `extension/src/core/background/index.ts:188-190`（bindKey 调用方 payload 不变）
- Test: `extension/test/bind-handler-guard.test.mjs`

**Step 1: 写失败测试（抽取纯守卫）**

Create: `extension/src/entries/background/utils/bind-guard.js` + 测试：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBindSession } from '../src/entries/background/utils/bind-guard.js';

const NOW = 1_700_000_000_000;
const session = { host: 'a.com', userId: 'u1', expire: NOW + 60_000 };

test('allows matching, unexpired session', () => {
  assert.equal(checkBindSession(session, { host: 'a.com', userId: 'u1' }, NOW), null);
});
test('rejects missing session', () => {
  assert.equal(checkBindSession(null, { host: 'a.com', userId: 'u1' }, NOW), 'SESSION_EXPIRED');
});
test('rejects expired session', () => {
  assert.equal(checkBindSession({ ...session, expire: NOW - 1 }, { host: 'a.com', userId: 'u1' }, NOW), 'SESSION_EXPIRED');
});
test('rejects mismatched host or userId', () => {
  assert.equal(checkBindSession(session, { host: 'b.com', userId: 'u1' }, NOW), 'SESSION_MISMATCH');
  assert.equal(checkBindSession(session, { host: 'a.com', userId: 'u2' }, NOW), 'SESSION_MISMATCH');
});
test('rejects missing payload identity', () => {
  assert.equal(checkBindSession(session, {}, NOW), 'SESSION_MISMATCH');
});
```

**Step 2: 运行确认失败**

**Step 3: 实现**

```js
// extension/src/entries/background/utils/bind-guard.js
export const checkBindSession = (session, payload, now) => {
    if (!session || session.expire <= now) return 'SESSION_EXPIRED';
    if (!payload?.userId || !payload?.host) return 'SESSION_MISMATCH';
    if (session.host !== payload.host || session.userId !== payload.userId) return 'SESSION_MISMATCH';
    return null;
};
```

后台 handler：
```ts
messager.on(SealxTopic.BIND_PK, async (request: SealxRequest<{ pk: string, userId: string, host: string }>) => {
    const { userId, host, pk } = request.payload
    const err = checkBindSession(sessionStore.getState().session, request.payload, Date.now())
    if (err) return signingFailure(new SigningError(err, 'Session expired. Please unlock SealX again.'))
    return await addUser(userId, host, { pk })
}, MessageChannel.POPUP)
```
（`SigningErrorCode` 已含 `SESSION_MISMATCH`，无需改 signing-errors.ts。）

**Step 4: 运行** `cd extension && node --test test/bind-handler-guard.test.mjs` → PASS。

**Step 5: 提交**

```bash
git add extension/src/entries/background/index.ts extension/src/entries/background/utils/bind-guard.js extension/test/bind-handler-guard.test.mjs
git commit -m "fix(background): validate session before binding pk"
```

---

### Task 7: 面板路由按请求方身份校验 + login 为 BIND_PK 推断身份

**Files:**
- Modify: `extension/src/providers/RequestContextProvider.tsx:31-37, 232-282`（`isSessionValid` 语义）
- Modify: `extension/src/entries/popup/components/login/index.tsx:64-86`
- Test: `extension/test/panel-identity.test.mjs`

**Step 1: 写失败测试（纯函数）**

Create: `extension/src/providers/panel-identity.js` + 测试：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRequestIdentity, isSessionMatch } from '../src/providers/panel-identity.js';

test('resolves identity from payload first, then header', () => {
  const req = { payload: { userId: 'p', host: 'p.com' }, header: { userId: 'h', host: 'h.com' } };
  assert.deepEqual(resolveRequestIdentity(req), { userId: 'p', host: 'p.com' });
});
test('falls back to header identity when payload is a bare string', () => {
  const req = { payload: 'u1', header: { userId: 'u1', host: 'a.com' } };
  assert.deepEqual(resolveRequestIdentity(req), { userId: 'u1', host: 'a.com' });
});
test('isSessionMatch requires non-empty identity and exact host/userId', () => {
  const s = { host: 'a.com', userId: 'u1', expire: 9e15 };
  assert.equal(isSessionMatch(s, { host: 'a.com', userId: 'u1' }, 0), true);
  assert.equal(isSessionMatch(s, { host: 'a.com', userId: '' }, 0), false);
  assert.equal(isSessionMatch(s, { host: 'b.com', userId: 'u1' }, 0), false);
  assert.equal(isSessionMatch(null, { host: 'a.com', userId: 'u1' }, 0), false);
});
```

**Step 2: 运行确认失败**

**Step 3: 实现**

```js
// extension/src/providers/panel-identity.js
export const resolveRequestIdentity = (req) => {
    const p = req?.payload;
    const fromPayload = (p && typeof p === 'object') ? { userId: p.userId, host: p.host } : {};
    const header = req?.header ?? {};
    return {
        userId: fromPayload.userId || header.userId || '',
        host: fromPayload.host || header.host || '',
    };
};

export const isSessionMatch = (session, identity, now) => {
    if (!session || session.expire <= now) return false;
    if (!identity?.userId || !identity?.host) return false;
    return session.host === identity.host && session.userId === identity.userId;
};
```
Provider 中：
```ts
const identity = resolveRequestIdentity(req);
const sessionValid = isSessionMatch(currentSession, identity, Date.now());
```
并将 `updateHostAndUserId` 的非 CONNECT 分支改为优先用 `resolveRequestIdentity`。

Login 中把 topic 判断改为：
```ts
if (
  request.topic === SealxTopic.LOGIN ||
  request.topic === SealxTopic.CONNECT ||
  request.topic === SealxTopic.BIND_PK ||
  request.topic === SealxTopic.SIGN ||
  request.topic === SealxTopic.BATCH_SIGN
) { /* 用 payload/header 推断 userId/host */ }
```
推断结果为空时不 `setUserId('')`，保留现有值。

**Step 4: 构建 + 手动验证**

Run: `cd extension && npm run build`
Expected: 构建成功。
手动（见 Task 14 的 E2E 清单）。

**Step 5: 提交**

```bash
git add extension/src/providers/RequestContextProvider.tsx extension/src/providers/panel-identity.js extension/src/entries/popup/components/login/index.tsx extension/test/panel-identity.test.mjs
git commit -m "fix(panel): validate session against request identity for bind/sign"
```

---

### Task 8: 启动数据驱动（消除 Home 闪烁）

**Files:**
- Modify: `extension/src/providers/RequestContextProvider.tsx:477-549`

**Step 1: 写失败测试**
Task 2 的 `selectStartupRequest` 已覆盖判定逻辑。追加测试：

```js
test('stale request is not restored even if business topic', () => {
  const req = fresh(); req.header.receivedAt = NOW - 61_000;
  assert.equal(selectStartupRequest(req, { now: NOW, activeTabId: 7 }), null);
});
```

**Step 2: 运行** `cd extension && node --test test/startup-request.test.mjs` → PASS（已有逻辑）。

**Step 3: 实现**（替换 `:477-549` 的非 button 分支）

```ts
// Non-gesture opens (icon click, reload) must still honor a pending business request
// instead of clearing the cache and flashing Home.
let cachedRequest = await requestCache.get(); // peek, do not consume
const activeHost = await getActiveTabHost();
const activeTabId = activeHost
  ? ((await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id ?? null)
  : null;
const restored = selectStartupRequest(cachedRequest, { now: Date.now(), activeTabId });
if (!restored) {
  if (activeHost) setHost(activeHost);
  await requestCache.clear();
  useRequestStore.getState().clearRequest();
  if (REQUEST_ONLY_ROUTES.has(currentPath)) navigate('/', { replace: true });
} else {
  await requestCache.consume();
  const restoredRequest = restored;
  if (restoredRequest.once) {
    restoredRequest.reply = (res, end?: boolean) => messager.reply(res, restoredRequest, end);
  }
  updateHostAndUserId(restoredRequest);
  setRequest(restoredRequest);
  setInitializing(false);
  initializedRef.current = true;
  const currentSession = useSessionStore.getState().session;
  const identity = resolveRequestIdentity(restoredRequest);
  if (!isSessionMatch(currentSession, identity, Date.now())) {
    navigate('/login', { replace: true });
  } else {
    const targetRoute = getTargetRoute(restoredRequest, currentSession);
    if (targetRoute && targetRoute !== currentPath) navigate(targetRoute, { replace: true });
  }
  return;
}
// …fall through to existing session-check tail (552+)
```
并把原 `openedByButton` 分支的「轮询等待」逻辑保留给手势路径；非手势路径不再清空未消费的缓存。`updateHostAndUserId` 加入 `initializeApplication` 的依赖数组（`:595`）。

> 注意：原代码 `:488` 的 `navigate('/', …)` 只在**没有**可恢复请求时执行；有请求时继续走恢复分支，不再先渲染 Home。

**Step 4: 构建确认**

Run: `cd extension && npm run build` → 成功。

**Step 5: 提交**

```bash
git add extension/src/providers/RequestContextProvider.tsx
git commit -m "fix(panel): restore pending requests on non-gesture opens (no home flash)"
```

---

### Task 9: Auth-secret 生成与下发（sessionId 隔离）

**Files:**
- Create: `extension/src/entries/background/utils/auth-store.js`
- Modify: `extension/src/entries/background/state/index.ts:709-743`（generateSession）
- Modify: `extension/src/entries/background/index.ts:372-388`（LOGIN）、`:100-174`（CONNECT 回包）
- Test: `extension/test/auth-store.test.mjs`

**Step 1: 写失败测试（纯 storage 桩）**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuthStore, AUTH_SECRET_PREFIX } from '../src/entries/background/utils/auth-store.js';

const makeStorage = () => {
  const m = new Map();
  const area = {
    get: async (k) => (m.has(k) ? { [k]: m.get(k) } : {}),
    set: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, v); },
    remove: async (k) => { for (const key of [].concat(k)) m.delete(key); },
  };
  return { area, m };
};

test('issues and returns a 32-byte hex secret per sessionId', async () => {
  const { area } = makeStorage();
  const store = createAuthStore(area);
  const s1 = await store.issue('sess-1');
  const s2 = await store.issue('sess-1');
  assert.match(s1, /^[0-9a-f]{64}$/);
  assert.equal(s1, s2, 'idempotent for same sessionId');
  assert.equal(await store.get('sess-1'), s1);
});
test('secrets are isolated by sessionId', async () => {
  const { area } = makeStorage();
  const store = createAuthStore(area);
  const a = await store.issue('sess-a');
  const b = await store.issue('sess-b');
  assert.notEqual(a, b);
  assert.equal(await store.get('sess-a'), a);
});
test('revoke removes the secret', async () => {
  const { area } = makeStorage();
  const store = createAuthStore(area);
  await store.issue('s');
  await store.revoke('s');
  assert.equal(await store.get('s'), null);
});
```

**Step 2: 运行确认失败**

**Step 3: 实现**

```js
// extension/src/entries/background/utils/auth-store.js
export const AUTH_SECRET_PREFIX = 'sealx-auth-secret:';
const toHex = (b) => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');

export const createAuthStore = (storageArea) => {
    const key = (sessionId) => `${AUTH_SECRET_PREFIX}${sessionId}`;
    return {
        issue: async (sessionId) => {
            const existing = (await storageArea.get(key(sessionId)))?.[key(sessionId)];
            if (existing) return existing;
            const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
            await storageArea.set({ [key(sessionId)]: secret });
            return secret;
        },
        get: async (sessionId) => (await storageArea.get(key(sessionId)))?.[key(sessionId)] ?? null,
        revoke: async (sessionId) => { await storageArea.remove(key(sessionId)); },
    };
};
```
在 `generateSession` 的 `setSession(session)` 之后、`return session` 之前：
```ts
const authSecret = await createAuthStore(chrome.storage.session).issue(sessionId)
```
并在返回的 session 对象上**不改类型**，改由调用方（LOGIN/CONNECT handler）另附 `authSecret`：

```ts
// background/index.ts LOGIN handler
const session = await generateSession(request.payload.pin, request.payload.host ?? '', request.payload.userId ?? '')
const authSecret = await createAuthStore(chrome.storage.session).issue(session.sessionId)
return { ...session, authSecret }
```
CONNECT 的「已有效会话」回包（`:130`）与「面板登录后回包」都补齐 `authSecret`（若 session 存在）。
会话过期清理（`checkSessionExpire`、`clearSessionFor`）调用 `createAuthStore(chrome.storage.session).revoke(session.sessionId)`。

**Step 4: 运行** `cd extension && node --test test/auth-store.test.mjs` → PASS。

**Step 5: 提交**

```bash
git add extension/src/entries/background/utils/auth-store.js extension/src/entries/background/state/index.ts extension/src/entries/background/index.ts extension/test/auth-store.test.mjs
git commit -m "feat(auth): issue sessionId-scoped auth secret at login"
```

---

### Task 10: 面板发起敏感操作时附加签名

**Files:**
- Modify: `extension/src/core/background/index.ts:188-213`（`bindKey`、`sign`）
- Modify: `extension/src/entries/popup/state/`（新增内存版 auth-secret 持有者）
- Create: `extension/src/entries/popup/state/auth-secret.ts`

**Step 1: 写失败测试**

Create: `extension/src/providers/request-auth.js` + 测试（纯函数，复用 Task 1 的 `stableStringify/buildAuthBody`）：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAuthedRequest } from '../src/providers/request-auth.js';

test('attaches _auth with sig issuedAt requestId and sessionId', async () => {
  const secret = 'ab'.repeat(32);
  const out = await buildAuthedRequest(
    { topic: 'sign', payload: { x: 1 }, header: { requestId: 'QN-1-1' } },
    { secret, sessionId: 'sess-1', now: 123 },
  );
  assert.equal(out._auth.sessionId, 'sess-1');
  assert.equal(out._auth.issuedAt, 123);
  assert.equal(out._auth.requestId, 'QN-1-1');
  assert.match(out._auth.sig, /^[0-9a-f]{64}$/);
});
```

**Step 2: 运行确认失败**

**Step 3: 实现**

```js
// extension/src/providers/request-auth.js
import { buildAuthBody, computeSignature } from '../entries/background/utils/auth.js';
export const buildAuthedRequest = async (request, { secret, sessionId, now }) => {
    const body = buildAuthBody({
        topic: request.topic,
        payload: request.payload,
        requestId: request.header?.requestId,
        issuedAt: now,
    });
    const sig = await computeSignature(secret, body);
    return { ...request, _auth: { sessionId, issuedAt: now, requestId: request.header?.requestId, sig } };
};
```

> 运行期接入点：面板在登录回包拿到 `authSecret` 后存入 `auth-secret.ts`（模块内存，不写 storage）。`core/background/index.ts` 的 `sendMessage` 在发送 SIGN/BIND_PK 前调用 `buildAuthedRequest` 并把 `_auth` 放进消息体。注意 `messager.send` 的第五个参数是 header，`_auth` 需作为 payload 外层字段传递——为此**改为把 `_auth` 放进 `sendMessage` 构造的消息对象**，并在后台 handler 从 `request._auth` 读取（见 Task 11）。若通道不方便承载自定义字段，退化为放在 `header._auth`。

**Step 4: 运行** `cd extension && node --test test/request-auth.test.mjs` → PASS。

**Step 5: 提交**

```bash
git add extension/src/providers/request-auth.js extension/src/entries/popup/state/auth-secret.ts extension/src/core/background/index.ts extension/test/request-auth.test.mjs
git commit -m "feat(panel): sign sensitive requests with session auth secret"
```

---

### Task 11: 后台 SIGN/BIND_PK 入口验签 + 防重放

**Files:**
- Modify: `extension/src/entries/background/index.ts:542-580`（SIGN）、`:290-295`（BIND_PK）
- Create: `extension/src/entries/background/utils/verify-request-auth.js`

**Step 1: 写失败测试**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyRequestAuth } from '../src/entries/background/utils/verify-request-auth.js';

const makeDeps = (secret, seen = new Set(), now = 1000) => ({
  getSecret: async (sid) => (sid === 'sess-1' ? secret : null),
  now: () => now,
  seen,
});

test('returns null for valid auth', async () => {
  const secret = 'ab'.repeat(32);
  const { buildAuthedRequest } = await import('../src/providers/request-auth.js');
  const req = await buildAuthedRequest({ topic: 'sign', payload: { x: 1 }, header: { requestId: 'QN-1-1' } }, { secret, sessionId: 'sess-1', now: 1000 });
  assert.equal(await verifyRequestAuth(req, makeDeps(secret)), null);
});
test('rejects unknown session', async () => {
  const req = { _auth: { sessionId: 'nope', sig: 'x'.repeat(64), issuedAt: 1000, requestId: 'r' }, topic: 'sign', payload: {} };
  assert.equal(await verifyRequestAuth(req, makeDeps('cd'.repeat(32))), 'AUTH_INVALID');
});
test('records requestId in seen set for replay defense', async () => {
  const secret = 'ab'.repeat(32);
  const seen = new Set();
  const { buildAuthedRequest } = await import('../src/providers/request-auth.js');
  const req = await buildAuthedRequest({ topic: 'sign', payload: { x: 1 }, header: { requestId: 'QN-2-2' } }, { secret, sessionId: 'sess-1', now: 1000 });
  await verifyRequestAuth(req, makeDeps(secret, seen));
  assert.ok(seen.has('QN-2-2'));
});
```

**Step 2: 运行确认失败**

**Step 3: 实现**

```js
// extension/src/entries/background/utils/verify-request-auth.js
import { verifyAuthSignature, buildAuthBody } from './auth.js';
export const verifyRequestAuth = async (request, { getSecret, now, seen }) => {
    const auth = request?._auth;
    if (!auth?.sessionId) return 'AUTH_INVALID';
    const secret = await getSecret(auth.sessionId);
    if (!secret) return 'AUTH_INVALID';
    const body = buildAuthBody({
        topic: request.topic,
        payload: request.payload,
        requestId: auth.requestId,
        issuedAt: auth.issuedAt,
    });
    const code = await verifyAuthSignature({ secret, body, auth, now: now(), seen });
    if (!code) seen.add(auth.requestId);
    return code;
};
```
后台 SIGN / BIND_PK handler 顶部加：
```ts
const authErr = await verifyRequestAuth(request, {
  getSecret: (sid) => createAuthStore(chrome.storage.session).get(sid),
  now: () => Date.now(),
  seen: authNonceSet, // 模块级 Set，并从 chrome.storage.session 读取历史以跨 SW 重启
})
if (authErr) return signingFailure(new SigningError('AUTH_INVALID', ...))
```
`SigningErrorCode` 需加入 `'AUTH_INVALID'`（改 `signing-errors.ts` 联合类型）。

**Step 4: 运行** `cd extension && npm test` → 全绿。

**Step 5: 提交**

```bash
git add extension/src/entries/background/index.ts extension/src/entries/background/utils/verify-request-auth.js extension/src/entries/background/signing-errors.ts extension/test/verify-request-auth.test.mjs
git commit -m "security(auth): verify HMAC on background SIGN/BIND_PK handlers"
```

---

### Task 12: SIGN 先校验后写身份槽

**Files:**
- Modify: `extension/src/entries/background/index.ts:542-580`

**Step 1: 写失败测试（纯守卫）**

复用 Task 6 模式：`checkSignSession(session, payload, now)` 与 `checkBindSession` 同构，先测试：
```js
test('checkSignSession does not mutate store semantics (pure)', () => {
  const s = { host: 'a.com', userId: 'u1', expire: 9e15 };
  assert.equal(checkSignSession(s, { host: 'a.com', userId: 'u1' }, 0), null);
  assert.equal(checkSignSession(s, { host: 'b.com', userId: 'u1' }, 0), 'SESSION_MISMATCH');
});
```

**Step 2: 运行确认失败**

**Step 3: 实现**

把 `:544-545` 的 `state.setHost(...)` / `state.setUserId(...)` 移到校验通过之后；校验改用局部 `payload`：
```ts
const requestHost = request.payload.host ?? ''
const requestUserId = request.payload.userId ?? ''
const session = sessionStore.getState().session
const guardErr = checkSignSession(session, request.payload, Date.now())
if (guardErr) { /* clearSessionFor + signingFailure */ }
// 仅在通过后才同步显示用身份
state.setHost(requestHost)
state.setUserId(requestUserId)
```

**Step 4: 运行** `cd extension && npm test` → 全绿。

**Step 5: 提交**

```bash
git add extension/src/entries/background/index.ts extension/src/entries/background/utils/bind-guard.js
git commit -m "fix(background): validate SIGN identity before mutating session state"
```

---

### Task 13: bind 页身份来源与回包生命周期

**Files:**
- Modify: `extension/src/entries/popup/components/bind-pubkey/index.tsx:44-66, 82`

**Step 1: 写失败测试（纯解析）**
复用 Task 7 的 `resolveRequestIdentity`，追加：
```js
test('bind page identity: payload beats header beats session', async () => {
  const { resolveBindIdentity } = await import('../src/providers/panel-identity.js');
  assert.deepEqual(
    resolveBindIdentity({ payload: { userId: 'p', host: 'p.com' }, header: { userId: 'h', host: 'h.com' } }, { userId: 's', host: 's.com' }),
    { userId: 'p', host: 'p.com' },
  );
});
```
在 `panel-identity.js` 增加：
```js
export const resolveBindIdentity = (req, session) => {
    const id = resolveRequestIdentity(req);
    return { userId: id.userId || session?.userId || '', host: id.host || session?.host || '' };
};
```

**Step 2: 运行确认失败**

**Step 3: 实现**

- `onSubmit` 用 `resolveBindIdentity(request, session)`；
- 身份缺失时 `messager.replyError(new Error('Account identity missing'), request)` 并 `setSigning(false)`，不抛裸错误；
- 删除 `reply.current?.(address)`（保留 `messager.reply(address, request)`）；
- `bindKey` 失败时 `messager.replyError(e, request)`；
- Cancel 改为：`messager.replyError(new Error('cancelled'), request)` 后 `closeWindow()`。

**Step 4: 构建** `cd extension && npm run build` → 成功。

**Step 5: 提交**

```bash
git add extension/src/entries/popup/components/bind-pubkey/index.tsx extension/src/providers/panel-identity.js extension/test/panel-identity.test.mjs
git commit -m "fix(bind): use request identity, reject on cancel, single reply"
```

---

### Task 14: E2E 验证与发布准备

**Files:**
- Create: `extension/test/e2e/bind-sign.spec.ts`（Playwright）
- Modify: `extension/package.json`（`test:e2e` 脚本）

**Step 1: 写 E2E 骨架**

```ts
// extension/test/e2e/bind-sign.spec.ts
import { test, expect, chromium } from '@playwright/test';
import path from 'node:path';

const EXT = path.resolve(__dirname, '../../dist_chrome');

test('bind from page shows no home flash and completes', async () => {
  const ctx = await chromium.launchPersistentContext('', {
    headless: false,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  // 断言点：面板打开后首帧不是 Home（检查 panelTriggerSource 消费后的路由），
  // 打开 test/ 页面点 Link → 输 PIN → 完成绑定。
  // 具体选择器以 test/App.js 为准。
  await ctx.close();
});
```

**Step 2: 运行骨架** → 预期跳过/占位 PASS（先建立脚手架）。

**Step 3: 完善三条路径的断言**
1. 手势打开 → 无 Home，直接 bind/login；
2. 图标打开且缓存有待处理请求 → 无 Home；
3. 携带伪造 `sender:'popup'` 的 `postMessage` → 后台拒绝（返回 `AUTH_INVALID`），无签名发生。

**Step 4: 全量验证清单**

- `cd extension && npm test`（单元）→ 全绿
- `cd extension && npm run build` → 成功
- `chrome://extensions` 重新加载 `dist_chrome`
- 手动：三个入口打开面板均无 Home 闪烁；跨身份 bind 返回 `SESSION_MISMATCH`；Cancel 后 SDK 立即收到拒绝；伪造 postMessage 不产生签名。

**Step 5: 提交**

```bash
git add extension/test/e2e extension/package.json
git commit -m "test(e2e): cover bind/sign routing, home-flash, and forged-auth rejection"
```

---

## 风险与回滚

- **Task 8（启动路由）** 是唯一会改变首屏行为的改动；若恢复逻辑误触发，回滚该 commit 即可，其他任务独立。
- **Task 9-11（auth-secret）** 改动面最大：先合 Task 1（纯函数）与 Task 9（生成/下发），确认登录回包带 `authSecret`、面板能拿到，再合 Task 11（强制验签）。强制验签前保留一行开关（`const ENFORCE_AUTH = true`）便于灰度。
- **Task 4（SDK 契约）** 会改变 BIND_PK payload 形状：后台 handler 在 Task 6 已按新契约解析；若需要兼容旧版 SDK 客户端，后台对字符串 payload 保留「裸 userId + header.host」的兼容读取路径，但**仅作为兜底**并在下一个大版本移除。
- 所有新测试都是 node 内置运行器，不引入新依赖；E2E 用已有 Playwright devDependency。
