/* Bilingual copy for the SealX landing page.
   Messaging mirrors the store-asset kit: tagline "Sign What You See, Safely",
   subtitle "command, amount, receiver and deadline", footer "What you see is
   what you sign". Every string lives here; markup carries a data-i18n key. */
window.SEALX_I18N = {
  en: {
    'nav.features': 'Features',
    'nav.how': 'How it works',
    'nav.developers': 'Developers',
    'nav.get': 'Install',

    'hero.meta': 'Secure crypto signing',
    'hero.h1a': 'Sign What You See,',
    'hero.h1b': 'Safely.',
    'hero.lead':
      'SealX turns every transaction into a clear, structured review — command, amount, receiver and deadline in plain sight before you approve.',
    'hero.p1': 'Human-readable review',
    'hero.p2': 'Local-first keys',
    'hero.p3': 'PIN + auto-lock',
    'hero.ctaPrimary': 'Add to Chrome',
    'hero.ctaSecondary': 'View SDK docs',
    'hero.vault': 'Built on Trust Vault — the stack behind custody platforms like Cregis Custody.',

    'features.eyebrow': 'Why SealX',
    'features.title': 'Review first, then approve',
    'features.sub':
      'SealX gives custody platforms and their users a readable, verifiable view of every signing request before a key touches it.',
    'feat1.title': 'Sign What You See',
    'feat1.body': 'Every EIP-712 field is rendered in plain sight — command, amount, receiver, deadline. What the DApp shows is exactly what you review.',
    'feat2.title': 'Structured signatures',
    'feat2.body': 'Requests are decoded from EIP-712 typed data into labeled, structured fields, so a signature means exactly what it says — and nothing more.',
    'feat3.title': 'Multi-lingo support',
    'feat3.body': 'Review and sign asset operations in your own language, across the custody platforms you already use.',
    'feat4.title': 'PIN + auto-lock',
    'feat4.body': 'Every launch and key operation is gated by your PIN, with attempt limits — and a validity deadline that locks the request when time runs out.',
    'feat5.title': 'Local-first keys',
    'feat5.body': 'Your key is derived and sealed on your device. No backend ever sees it — approval happens entirely on your machine.',
    'feat6.title': 'Encrypted backup',
    'feat6.body': 'Export an encrypted backup of your signer and restore it on another device, so a lost profile never means lost access.',

    'how.eyebrow': 'How it works',
    'how.title': 'Three steps to a safe signature',
    'step1.title': 'Install & set a PIN',
    'step1.body': 'Add the extension, create a signing profile, and choose a PIN. Your key is generated locally and sealed to this device.',
    'step2.title': 'A DApp sends a request',
    'step2.body': 'When a DApp asks you to sign, SealX opens its panel and decodes the EIP-712 typed data into labeled, readable fields.',
    'step3.title': 'Review, then approve',
    'step3.body': 'Read the fields, compare them against what the DApp showed, and approve with your PIN — or reject if anything looks off.',

    'dev.eyebrow': 'For developers',
    'dev.title': 'Integrate SealX in a few lines',
    'dev.body':
      'The sealx-sdk handles detection, session setup, and signing for you. Published on npm as sealx-sdk, with typed core and message packages.',
    'dev.cta': 'Read the quickstart',
    'dev.copy': 'Copy',

    'cta.title': 'Sign what you see, safely.',
    'cta.body':
      'Install SealX for Chrome today, or drop the SDK into your DApp to give your users the same readable review.',
    'cta.install': 'Add to Chrome',
    'cta.docs': 'npm install sealx-sdk',

    'footer.tagline': 'What you see is what you sign.',
    'footer.store': 'Chrome Web Store',
    'footer.github': 'GitHub',
    'footer.npm': 'npm',
  },

  zh: {
    'nav.features': '功能',
    'nav.how': '使用流程',
    'nav.developers': '开发者',
    'nav.get': '安装',

    'hero.meta': '安全的加密签名',
    'hero.h1a': '签你所见，',
    'hero.h1b': '签得安心。',
    'hero.lead':
      'SealX 把每一笔交易还原成清晰、结构化的审阅——命令、金额、收款方与截止时间，在你批准之前一览无余。',
    'hero.p1': '可读的交易字段',
    'hero.p2': '私钥本地优先',
    'hero.p3': 'PIN + 自动锁定',
    'hero.ctaPrimary': '添加到 Chrome',
    'hero.ctaSecondary': '查看 SDK 文档',
    'hero.vault': '基于 Trust Vault 构建——Cregis Custody 等托管平台所用的技术底座。',

    'features.eyebrow': '为什么选择 SealX',
    'features.title': '先审阅，后批准',
    'features.sub':
      'SealX 为托管平台及其用户，在动用私钥之前，提供每一次签名请求的可读、可验证视图。',
    'feat1.title': '签你所见 (SWYS)',
    'feat1.body': '每个 EIP-712 字段都直接呈现在眼前——命令、金额、收款方、截止时间。DApp 展示什么，你就审阅什么。',
    'feat2.title': '结构化签名',
    'feat2.body': '请求从 EIP-712 类型化数据解码为带标签、结构化的字段，让一次签名只说它该说的话——不多不少。',
    'feat3.title': '多语言支持',
    'feat3.body': '用你自己的语言审阅并签名资产操作，跨你正在使用的各个托管平台。',
    'feat4.title': 'PIN + 自动锁定',
    'feat4.body': '每次启动与密钥操作都由 PIN 把关，并带尝试次数限制——以及到期即锁定请求的有效时限。',
    'feat5.title': '私钥本地优先',
    'feat5.body': '私钥在你的设备上派生并封存。没有任何后端能看到它——批准过程完全在你的机器上完成。',
    'feat6.title': '加密备份',
    'feat6.body': '导出签名器的加密备份，即可在另一台设备上恢复，配置丢失也不再意味着访问权丢失。',

    'how.eyebrow': '使用流程',
    'how.title': '安全签名的三步',
    'step1.title': '安装并设置 PIN',
    'step1.body': '添加扩展，创建签名档案，设定 PIN。私钥在本地生成并封存于本设备。',
    'step2.title': 'DApp 发起请求',
    'step2.body': '当 DApp 请求你签名时，SealX 打开面板，将 EIP-712 类型化数据解码为带标签、可读的字段。',
    'step3.title': '审阅后再批准',
    'step3.body': '阅读字段，与 DApp 展示的内容比对，用 PIN 批准——若发现异常则拒绝。',

    'dev.eyebrow': '面向开发者',
    'dev.title': '几行代码接入 SealX',
    'dev.body':
      'sealx-sdk 为你处理探测、会话建立与签名。已在 npm 发布为 sealx-sdk，并附带类型化的 core 与 message 包。',
    'dev.cta': '阅读快速开始',
    'dev.copy': '复制',

    'cta.title': '签你所见，签得安心。',
    'cta.body': '立即为 Chrome 安装 SealX，或把 SDK 接入你的 DApp，让用户获得同样可读的审阅体验。',
    'cta.install': '添加到 Chrome',
    'cta.docs': 'npm install sealx-sdk',

    'footer.tagline': '所见即所签。',
    'footer.store': 'Chrome 商店',
    'footer.github': 'GitHub',
    'footer.npm': 'npm',
  },
};
