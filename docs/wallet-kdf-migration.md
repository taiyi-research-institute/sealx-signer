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

## Step B — pepper 轮换（已改为「每安装随机 pepper」）

> 更新（2026-12-16）：原计划的「构建期 env 三件套轮换」已被**每安装随机 pepper**取代——不再有
> `VITE_SEALX_KEY` / `VITE_SEALX_KEY_VERSION` / `VITE_LEGACY_SEALX_KEY`，构建与 CI 无需任何 pepper 配置。
> 下面第 3、4 节（启用步骤 / 构建校验）描述的是**已废弃的旧机制**，保留仅作历史说明。

记录 id = `SHA256(hashPin(pin))`，而 `hashPin = SHA256(pin + pepper)`，所以 pepper 改变会改变 id。迁移在
**持有原始 PIN 的 popup 侧**发起（background 只拿得到哈希材料）：

1. pepper 现由 `utils/install-pepper.js` 在**安装时**用 `crypto.getRandomValues` 生成，持久化到
   `chrome.storage.local`，`hashPin` 运行时读取（异步）。全新安装直接落在新 pepper 上。
2. popup 在每个带 PIN 的操作前调用 `migrateSessionKey(pin)`，发送 `KEY_MIGRATE { pin: hashPin(pin), oldPin: hashPinLegacy(pin) }`。
3. background `migratePrivateKey(newM, oldM)`：先按新 id 查（已在新 pepper → 跳过）；否则按旧（公开）pepper
   的 id 取出老记录 → 用**旧材料解密** → 用**新 pepper/KDF 重新加密**（id 变为新 id）→ **先写新记录并验证可解，
   再把老记录标记 `retired`（墓碑，不删除）**；失败绝不丢失可解锁副本。
4. 解锁解析按 `[新 pepper 材料, 公开 pepper 材料]` 顺序命中，并用**命中的那个材料**解密；`retired` 行被跳过。
   因此升级前老用户用同一个 PIN 仍能解锁。
5. 记录与 `base-info` 标记 `pepperKind`（`install` / `public-legacy`）与 `pepperUpgrade` 便于观测/回滚。

### 为什么旧公开 pepper 必须继续内置（而非删除或只放 env）

轮换后老用户记录由旧公开 pepper 派生，扩展**必须持有旧 pepper 才能在解锁时定位并迁移**；删掉它会让所有老用户
**钱包锁死**。所以 `LEGACY_PEPPER` 作为**定位常量**永久保留（它本就是公开值，不是秘密）。`hashPinLegacy()` 在常量
缺失时抛错，绝不对 `undefined` 静默派生。

### 威胁模型边界（诚实声明）

- **消灭**：跨用户预计算。旧方案 pepper 是全网共享的公开值，攻击者可 `SHA256(pin+pepper)` 算一次匹配所有用户；
  每安装随机 pepper 让口令派生逐实例唯一，预计算必须在**窃取到具体设备后**逐个进行。
- **不防御**：整份 profile 被复制（pepper 与密文同机）。此时防线仍是 PIN 熵 + 600k KDF + 持久化限流。

### 已知限制（Step C 处理）

- 导出包（`ecSession`）的密钥仍是 `hashPin(tempPin)`，**掺 pepper**。当前导入已尝试「新 pepper 材料 + 公开 pepper
  材料」两套，故 pepper 切换后旧包仍可导入；但根治方案是 pepper-free 的 **v2 备份格式**（自描述、密钥只从恢复口令
  派生），见发布计划。
- `LEGACY_PBKDF2_SALT` 已随无调用方的 PIN-HMAC 死代码删除；`VITE_PBKDF2_SALT` 不再需要。

### 决策记录

- 2026-12-01：先做 Step A + Step B 机制，默认零影响，真正翻转靠 env secret + VERSION=2。
- 2026-12-16：**改为每安装随机 pepper**，删除 env 三件套与 `vite-config/base.ts` 的构建期 pepper 校验；轮换在用户
  下次解锁时自动完成（`migrateSessionKey`），墓碑保留使回滚可行；面板「安全升级提示 + 一键确认 + 引导重新导出」
  为后续 UI 任务。旧导出包暂靠双材料回退兜底，v2 格式后续落地。

