# 私钥存储 KDF 版本化与安全迁移（Step A）

> 目标：**老插件 100% 兼容可解锁**，同时**升级后自动把私钥存储加固到更强 KDF**，零密钥丢失风险。
> 不改变 SEALX_KEY/pepper（因此不改变 `hashPin` 材料、不改变记录 id），只升级 PBKDF2 工作因子。

## 背景

钱包私钥以「双层加密」记录存于 IndexedDB（`sealx` / `sealx-pk`）：

```
material M = hashPin(pin) = SHA256(pin + SEALX_KEY)   // popup 计算后传给 background
record.id  = SHA256(M)                                 // 与 KDF 版本无关
inner: salt=random; s1=SHA256(`${M},${salt},${nonce}`); s2=SHA256(`${M},${nonce},${salt}`)
L1: inner.pk  = AES-GCM(PBKDF2(s1,s2), privateKey)
outer: salt1=random; k=SHA256(M+salt1+address)
L2: record.encrypted = AES-GCM(PBKDF2(M, k), JSON(inner))
```

实际 KDF 已是 **PBKDF2-SHA256 → AES-GCM**（`sealx-core.deriveKeyFromPin`）。加固 = 提高 PBKDF2 迭代。

## 版本定义

| 版本 | KDF | 解密实现 | 现状 |
|------|-----|----------|------|
| v1（无 `kdfVersion`） | PBKDF2-SHA256 @ 100,000 | `sealx-core` | 历史记录，永久可解 |
| v2（`kdfVersion = 2`） | PBKDF2-SHA256 @ 600,000 | `utils/crypto.ts` 本地等价实现 | 当前写入默认 |

两版**线格式相同**（`{ iv, encrypted }` base64，AES-GCM 12 字节 IV），只是迭代次数不同 → v1 永远可解。

## 迁移（惰性 / 自动 / 可安全回退）

`getPrivateKey()` 成功解锁后：

1. 记录为 v1（`kdfVersion ?? 1 < 2`）→ `migratePrivateKeyRecord()`：
2. 用**同一 M 与 pin** 重新 `encodePrivateKey`（v2）→ 生成 `id` 不变的 v2 记录；
3. **先验证**：新记录用同一 pin 解出的私钥必须与已解私钥**逐字节一致**，否则放弃、保留 v1；
4. 通过后在 DB 写锁内 `clear()` + `setItem(id, v2)` **原子替换**；
5. 任何异常被吞掉（`console.warn`），**绝不影响解锁**。

保证：老用户不解锁也能继续以 v1 工作；替换前验证 → 坏记录不可能覆盖好记录；原子写 + id 不变 → 并发读者不会读到半写状态。

## 发布流程（不破坏现有流程）

代码**已自助兼容**：写入走 v2，读取按 `kdfVersion` 分派，v1 透明可解并自动迁移。**无需配置即可发布。**

可选「构建期强制 secret」（默认关闭，在 `extension/vite-config/base.ts`）：

```bash
SEALX_REQUIRE_SECRETS=1 \
VITE_SEALX_KEY=<ci secret> \
pnpm --dir extension build
```

开启后缺 secret 直接构建失败，保证源码中 `LEGACY_*` 回退值绝不进入生产；未开启则保持现状。

## 验证（已执行）

- 已入仓测试 `extension/test/kdf-migration.test.mjs`（`npm test`，Node 内置 runner，CI 每次运行，6/6 通过）：用**真实 sealx-core** 造旧记录，验证同一 PIN 迁移前后均可解锁、id 不变、错误 PIN 被拒、PIN 重置正常，以及 **Step B 换 pepper 后同一 PIN 仍可解锁**。
- 与**真实 `sealx-core`** 互通：`core.encryptPrivateKey` 产物可用新实现解密 → 线格式无漂移。
- `tsc` 0 error、ESLint 干净、`vite build` 成功，产物含 v2 与迁移代码。
- 已删除无调用方的 PIN-HMAC 死代码（`deriveHMACKeyFromPIN`/`signMessageWithPIN`/`verifyMessageWithPIN`）及其 `VITE_PBKDF2_SALT`/`LEGACY_PBKDF2_SALT`，因此构建严格守卫只需 `VITE_SEALX_KEY`。

## Step B — 轮换 SEALX_KEY（pepper）

记录 id = `SHA256(hashPin(pin))`，而 `hashPin = SHA256(pin + pepper)`，所以换 pepper 会改变 id。迁移在**有原始 PIN 的 popup 侧**发起（background 只拿得到哈希材料）：

1. popup 在每个带 PIN 的操作前调用 `migrateSessionKey(pin)`，发送 `KEY_MIGRATE { pin: hashPin(pin), oldPin: hashPinLegacy(pin) }`。
2. background `migratePrivateKey(newM, oldM)`：先按新 id 查（已是新 pepper → 跳过）；否则按旧 id 取出旧记录 → 用**旧材料解密** → 用**新 pepper/KDF 重新加密**（id 变为新 id）→ **先写新记录并验证可解，再删除旧记录**（原子、先存后删，失败绝不丢失可解锁副本）。
3. `getSealxPkRecord` 在 `SEALX_KEY_VERSION >= 2` 时对旧 id 做回退查找，保证迁移前也能解锁。
4. 记录与 `base-info` 标记 `pepperVersion` 便于观测/回滚。

### 启用步骤
1. 生成新 pepper，设置仓库 secret `VITE_SEALX_KEY` = 新值。
2. 设置仓库 variable `VITE_SEALX_KEY_VERSION = 2`（`publish.yml` 会注入）。
3. （可选）把旧 pepper 也放进 secret `VITE_LEGACY_SEALX_KEY`：旧 pepper 是**公开历史值**，必须随包发布才能迁移老记录，所以它无法真正"隐藏"；但设为 env 可让 `LEGACY_SEALX_KEY` 字面量不再进入源码/包。不设置时走源码里的公开兜底（依然安全，且避免漏配导致锁死老用户）。
4. 发布。首启后用户的下一次登录/解锁即自动迁移；未迁移期间旧 PIN 仍可用（回退查找 + popup 迁移）。

> **为什么旧 key 不能"删掉只放 env"**：轮换后，老用户记录由旧 pepper 派生，扩展**必须持有旧 pepper 才能在解锁时迁移**；删掉兜底且某次漏配 env 会导致 `hashPinLegacy(undefined)` → 老用户无法定位/迁移 → **钱包锁死**。因此采用「env 优先 + 公开值兜底」。

### 构建时强校验（`extension/vite-config/base.ts`，防止老用户无法迁移）

构建会硬失败（throw）的情况：
- **发布构建缺 `VITE_SEALX_KEY`**（`SEALX_REQUIRE_SECRETS=1`）→ 所有用户锁死。（仅 CI 硬失败；为避免新克隆本地构建受阻，本地走已跟踪的 `.env`）
- **轮换开启（`VITE_SEALX_KEY_VERSION>=2`）但 `VITE_LEGACY_SEALX_KEY == VITE_SEALX_KEY`** → 旧记录按错误 id 查找，迁移永远失败 → 锁死。（**dev 也失败**）
- **`VITE_SEALX_KEY_VERSION` 非正整数** → 行为不可控。

非致命提示（warn）：轮换开启但未提供旧 pepper（用公开兜底，迁移仍可用）；发布构建未设 VERSION（按 1 处理）。
运行期兜底：`hashPinLegacy()` 在旧 pepper 缺失时直接抛错，绝不对 `undefined` 静默派生。

### 已知限制
轮换前导出的加密私钥包（`ecSession`，`encodeSession` 客户端加密）不在本次迁移范围，轮换后如需导入需重新导出。`SEALX_KEY_VERSION=1`（默认）时旧 pepper 即当前值，迁移为空操作，行为完全向后兼容。

### 决策记录（2026-12-01）

- 先做 **Step A + Step B 机制**并在默认 `VERSION=1` 下保持零影响；真正"翻转" pepper 仅需设置 secret + `VITE_SEALX_KEY_VERSION=2`（可随时回滚到 1）。
- 旧导出包（ecSession）：暂不随轮换处理；导入/导出密钥由连接串派生，与 KDF 无关。
- `LEGACY_PBKDF2_SALT` 已随无调用方的 PIN-HMAC 死代码一并删除；`VITE_PBKDF2_SALT` 不再需要。旧 pepper `LEGACY_SEALX_KEY` 采用 env 优先 + 公开兜底（见上）。

