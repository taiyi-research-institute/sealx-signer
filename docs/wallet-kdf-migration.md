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

（此处原有一节「构建期强制 secret」`SEALX_REQUIRE_SECRETS=1 VITE_SEALX_KEY=…`，介绍的是**已废弃**的
构建期 pepper 强制机制。该机制连同 `VITE_SEALX_KEY` / `VITE_SEALX_KEY_VERSION` / `VITE_LEGACY_SEALX_KEY`
一并删除——pepper 改为每安装随机生成，构建与 CI 不再需要任何 secret 配置。）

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
2. **轮换只在用户确认后执行**：面板 `/security-upgrade` 页调用 `migrateSessionKey(pin)`，发送
   `KEY_MIGRATE { pin: hashPin(pin), oldPin: hashPinLegacy(pin) }`。其它带 PIN 的操作（登录/导出/导入/改 PIN）
   **不再**预先调用它——`KEY_MIGRATE` 会校验并计入 PIN 节流，串在另一个校验前面会让一次输错扣**两次**额度
   （10 次实际只剩 5 次），而且违反「提示后才升级」的产品决策。
3. background `migratePrivateKey(newM, oldM)`：先按新 id 查（已在新 pepper → 跳过）；否则按旧（公开）pepper
   的 id 取出老记录 → 用**旧材料解密** → 用**新 pepper/KDF 重新加密**（id 变为新 id）→ **先写新记录并验证可解，
   再把老记录标记 `retired`（墓碑，不删除）**；失败绝不丢失可解锁副本。
4. 解锁解析按 `[新 pepper 材料, 公开 pepper 材料]` 顺序命中，并用**命中的那个材料**解密；`retired` 行被跳过。
   因此升级前老用户用同一个 PIN 仍能解锁。
5. 记录与 `base-info` 标记 `pepperKind`（`install` / `public-legacy`）与 `pepperUpgrade` 便于观测/回滚。
   **`pepperKind` 必须由「实际命中的材料」决定，不能写死**：解锁时的透明 KDF 升级（v1→600k）会重写同一条记录，
   若把 `pepperKind` 硬编码成 `install`，老 pepper 记录就会被贴上「已受保护」的标签，`walletOnLegacyPepper()`
   从此漏报、升级提示永久消失（这条曾在 P1 代码里真实发生，现由 `test/pepper-stamp.test.mjs` +
   `test/record-candidates.test.mjs` 钉住；同一条路径还断言 KDF 升级**不得改变记录 id**）。
6. **检测在安装/升级时，执行在解锁时**：`onInstalled` 在 `initializeSealxInfo()` 覆盖 `version` **之前**读取存量
   base-info，`seedProtectionDetection()` 按纯函数 `decideUpgradeSeed()` 判定后写入一次
   `pepperUpgrade = { status:'pending', detectedAt, fromVersion }`；已有记录不覆盖（否则每次发版都会重置提示计数、
   把已升级用户退回 pending）。全新安装不打标记（其记录天然生在新 pepper 上）。

### 为什么旧公开 pepper 必须继续内置（而非删除或只放 env）

轮换后老用户记录由旧公开 pepper 派生，扩展**必须持有旧 pepper 才能在解锁时定位并迁移**；删掉它会让所有老用户
**钱包锁死**。所以 `LEGACY_PEPPER` 作为**定位常量**永久保留（它本就是公开值，不是秘密）。`hashPinLegacy()` 在常量
缺失时抛错，绝不对 `undefined` 静默派生。

### 威胁模型边界（诚实声明）

- **消灭**：跨用户预计算。旧方案 pepper 是全网共享的公开值，攻击者可 `SHA256(pin+pepper)` 算一次匹配所有用户；
  每安装随机 pepper 让口令派生逐实例唯一，预计算必须在**窃取到具体设备后**逐个进行。
- **不防御**：整份 profile 被复制（pepper 与密文同机）。此时防线仍是 PIN 熵 + 600k KDF + 持久化限流。

### 已知限制（Step C 处理）

- 导出包（`ecSession`）的**外层密钥已改为与安装无关**：`export.tsx` 用 `hashPinLegacy(tpPin)`（旧公开 pepper 派生，
  跨安装确定）而不是 `hashPin(tpPin)`（每安装随机）。原因：备份的唯一秘密是恢复口令，pepper 不参与也不会削弱安全性；
  若把每安装 pepper 掺进备份密钥，用户在升级后按引导重新导出的文件将**在重装/换机/丢失 profile 后永远无法解开**
  ——等于把唯一备份变成垃圾。导入侧按 `[公开 pepper 材料, 安装 pepper 材料]` 顺序尝试，因此老包（公开盐）与新包
  （同样公开盐）都能命中，且**旧版本构建也能导入新版本导出的包**（不构成新的回滚边界）。
  已由 **v2 备份格式**取代（见下节）。
- **恢复口令（tpPin）改为生成而非用户自填**（2026-12-17，见 `extension/src/entries/popup/utils/recovery-password.js`）：
  导出页默认生成 20 字符 / 56 符号（去掉 `I O l o 0 1` 等易混淆字符，便于抄写）的口令，用
  `crypto.getRandomValues` + **拒绝采样**（256 不是 56 的整数倍，取模会有偏），一次性展示 + Copy +
  「我已妥善保存」勾选后才允许导出；拒绝回退到任何非密码学随机源（生成失败就报错并让用户自填）。
  选择「自己设置」时门槛是 ≥12 字符 + ≥3 类字符 + 非常见词/连续段/键盘行 + 无首尾空白。
  **导入侧不设下限**：按旧规则（≥6）导出的备份必须永远能恢复，否则这次「安全加固」会变成锁死用户的砖。
  口令是备份的唯一秘密（pepper 刻意不参与），它面对的是**离线、无限次、不过期**的猜测——旧规则的 6 位
  约 40 bit，正是不该出现在长期备份里的强度。
- 仅由 `44f42f5..ccc7541` 这段**未发布**开发构建导出的包是以每安装 pepper 材料加密的：换安装后不可导入，
  在装有新构建的**同一** profile 上仍可导入（第二个候选）。这些构建未上过商店，无需对外说明。
- `LEGACY_PBKDF2_SALT` 已随无调用方的 PIN-HMAC 死代码删除；`VITE_PBKDF2_SALT` 不再需要。

### 备份格式 v2（2026-12-17 落地）

v1 备份 `hex(JSON({salt,iv,encrypted}))` 有两个「不该活在一份多年存档里」的耦合：外层 KDF 恒为
sealx-core 的 PBKDF2@100k 且**文件里没有任何字段声明迭代数**（因此永远不能提高，一提就作废全部旧文件），
内层密钥 `SHA256('sealx-export-v1:'+sessionId+':'+host+':'+userId+':'+expire)` 把**一次性会话元数据（含精确
过期时间）**焊进了文件；而且文件无法校验——把别的钱包的密文换进来照样能解密并导入错误的私钥。

v2（`extension/src/entries/backup-v2.js`）逐条对应：
- **明文 JSON**，不再 hex 包裹：`head -c 80` 必须能看到 `{"magic":"SEALX-EXP","formatVersion":2,…`，
  「自描述」要能被人和未来的工具直接检查。
- **KDF 参数随文件走**（`kdf.mode='pbkdf2-sha256'`、`kdf.iterations=600000`、`kdf.salt`）：读取方按文件
  声明的迭代数解密，所以**提高工作因子从此只是「新文件用新值」**，不再作废存量——这正是 v1 时代做不到的。
- **载荷是钱包本身** `{privateKey, address}`，只用恢复口令加密：没有 sessionId、没有 expire、没有 pepper。
  刻意**不掺 address**：记录的 id 是 `SHA256(pin 材料)`，与地址无关，把文件绑到某个地址只会重新引入「从错误
  的存储里按地址解密」的风险。
- **头部被认证**（AES-GCM `additionalData` = magic|formatVersion|kdf.mode|kdf.iterations|kdf.salt|
  plaintext|wallet.address），且解密出的 address 必须等于头部声明的：换密文、改地址、截断文件一律**拒绝**。
  另有模块加载时的自检：若运行时未真正强制 `additionalData`，模块拒绝生成备份（否则整套防篡改都是摆设）。
- **未知 magic/version/kdf.mode 是硬错误**（`unsupported-format`），不再像 v1 那样「换个口令再试一次」——
  后者让损坏与密码错误无法区分，且每次错误都要多算约 3 倍 PBKDF2。

导入侧（`backup-import.js`）**先按结构判定格式**（`classifyBackup`，零成本），再分派到唯一正确的解码器，
并给出**可区分的结论**：`wrong-password` / `corrupted` / `unsupported-format`（取代过去一视同仁的
"Temporary code error"）。三代全都继续可导入：v2 / v1（sha256 内层）/ md5 内层（v1 解码器内的有界回退）。
两条必须记住的不变量：① 读 v1 文件时内层密钥必须用**文件自带**的 session 推导，绝不能用当前上下文的；
② 导入落库的地址由 `getAddressByPin(pin)` 决定，**不采用文件里的地址**（`initializeSealx` 以已验证的 PIN
材料建记录 id，因此伪造的载荷地址无法改变私钥落点）。导入 v1 文件时 UI 会明确提示：该文件不记录自己属于
哪个钱包，完成导入会**替换**当前钱包。

### 决策记录

- 2026-12-01：先做 Step A + Step B 机制，默认零影响，真正翻转靠 env secret + VERSION=2。
- 2026-12-16：**改为每安装随机 pepper**，删除 env 三件套与 `vite-config/base.ts` 的构建期 pepper 校验；轮换在用户
  下次解锁时自动完成（`migrateSessionKey`），墓碑保留使回滚可行；面板「安全升级提示 + 一键确认 + 引导重新导出」
  为后续 UI 任务。旧导出包暂靠双材料回退兜底，v2 格式后续落地。
- 2026-12-16（复核更正）：**轮换不再自动发生**。P1 收尾时发现三处缺陷，均已修复并加守卫：
  (1) 透明 KDF 升级把 `pepperKind` 写死成 `install`，使老 pepper 记录被误标为已受保护 → 升级提示对真实老用户
  **永不出现**；现按命中的材料盖章，且 KDF 升级必须保持 id 不变。
  (2) 导出/导入/改 PIN 前都会先跑一次 `migrateSessionKey`，一次输错 PIN 计两次失败（额度砍半），且属静默轮换；
  现只在 `/security-upgrade` 执行。
  (3) 备份外层密钥若掺每安装 pepper，会让「升级后引导重新导出」的文件在重装后不可解；现固定用与安装无关的材料。
  另：`onInstalled{update}` 现在会打 `pepperUpgrade` 标记（`detectedAt`/`fromVersion`），3 次提示后 Key Management
  保留徽标（此前 `decideUpgrade` 直接返回 `none`，徽标永远不出现）。**唯一保留的整表清空**在 `initializeSealx`
  （新建钱包/导入覆盖）：导入意味着替换钱包，被替换的老 pepper 墓碑**故意**一并清除——回滚到旧构建只会复活一个
  已被取代的私钥。
- 2026-12-17：**导出页恢复口令改为「生成 + 复制 + 自行离线保管」**（P1 收尾后的 #48）。动机不是形式合规而是
  威胁模型：备份密钥刻意与安装无关（见上），所以文件被偷走后唯一的屏障就是这条口令，而它面对的是离线无限次
  猜测；旧的「≥6 位」自填口令约 40 bit。现在默认 CSPRNG 生成 ≈116 bit、一次性展示、必须勾选「已妥善保存」才能
  导出，自填路径另有硬性门槛；**导入不设下限**以免作废既有备份。随机源缺失时直接失败，绝不降级到 `Math.random`
  （由 `test/recovery-password.test.mjs` 钉住：字符表、拒绝采样无偏、门槛规则、展示值==加密值、导出后清空）。

