import { MessageChannel, MessagerManager, SealxTopic, type SealxRequest } from "sealx-message";
import PanelManager from "./panel-manager";
import {
    addUser,
    assertBundleNotLocked,
    clearAllSessionRuntimeState,
    clearSessionRuntimeState,
    generateSession,
    getAddressByPin,
    getSealxInfo,
    getSecurityStatus,
    getSessionPrivateKey,
    getUser,
    initializeSealx,
    initializeSealxInfo,
    installDB,
    markBackupTaken,
    migratePrivateKey,
    pkHex,
    recordBundleFailure,
    recordBundleSuccess,
    recordPinPolicyAssessment,
    recordPinPrompt,
    recordReexportPrompt,
    recordUpgradePrompt,
    resetSealxPin,
    runWithSigningCapability,
    seedProtectionDetection,
    setSealxSessionTimeout
} from "./state";
import { ensureInstallPepper } from "./utils/install-pepper";
import { decodeSession, decodeSessionPrivateKey, sessionKey } from "@src/core/utils/helper";
import { decodeAnyBackup } from "./utils/backup-import";
import { classifyBackup, decodeBackupV2, isBackupError } from "./utils/backup-v2";
import { DataCorruptedError } from "sealx-core";
import { sessionStore } from "@src/core/state";
import { TabManager, type Eip712Struct } from "sealx-core";
import { requestCache } from "@src/core/request-cache";
import { createMemorySigningProvider } from "./signing-providers";
import { signingFailure, SigningError } from "./signing-errors";
import { withReceivedAt } from './utils/stamp-request';
import { checkBindSession, checkSignSession } from './utils/bind-guard';
import { createAuthStore } from './utils/auth-store';
import { verifyRequestAuth } from './utils/verify-request-auth';
import { createNonceStore } from './utils/nonce-store';
import { isPanelOrigin, isPanelSender } from './utils/panel-origin';
import { isTopicAllowed } from './utils/topic-acl';
import {
    clampSessionTimeout,
    hostFromTransport,
    normalizeSessionTimeout,
    normalizeSiteTitle,
    normalizeUserId,
} from './utils/request-policy';

// Gray switch: verify + log auth on sensitive handlers, but only reject when true.
// TODO(security): flip to true (and set VITE_ENFORCE_AUTH=true) only after ENFORCE_AUTH
// soak confirms panel signing across all flows.
const ENFORCE_AUTH = import.meta.env.VITE_ENFORCE_AUTH === 'true'
// Deliberate decision: side-panel reopen ⇒ re-auth. We do NOT PIN-less auto-reissue the
// session auth secret, because that would let a malicious page re-derive a signing secret.
// Durable anti-replay store: persisted in chrome.storage.session so nonces survive an MV3
// SW restart (a captured request can't be replayed within the 60s window across lifetimes).
const nonceStore = createNonceStore(chrome.storage.session)

const verifySensitiveAuth = async (request: SealxRequest) => {
    const now = Date.now()
    // Hydrate the Set from durable storage so a nonce recorded by a prior SW lifetime
    // still blocks a replay. verifyAuthSignature consumes this as its Set<string> contract.
    // On a storage read failure, fall back to an empty Set: we lose replay detection for
    // THIS call only, but HMAC/session/freshness checks still run — fail-closed for
    // authenticity, best-effort for replay (and soak must never reject on a hiccup).
    let seen: Set<string> = new Set()
    try {
        seen = await nonceStore.asSet(now)
    } catch (e) {
        console.warn('[TRACE-AUTH:BG] nonce read failed; replay cache unavailable this call', e)
    }
    const authErr = await verifyRequestAuth(request, {
        getSecret: (sid) => createAuthStore(chrome.storage.session).get(sid),
        getActiveSessionId: async () => sessionStore.getState().session?.sessionId ?? null,
        now: () => now,
        seen,
    })
    if (!authErr) {
        // Authoritative durable record. (verifyAuthSignature also added the id to the
        // in-memory `seen` above; that copy is ephemeral — this persisted add is what
        // survives a SW restart. Frontend is single-threaded, so the await ordering
        // provides replay defense without an explicit lock.) A failed persist must NOT
        // fail an already-verified request (availability over best-effort replay).
        const auth = request.header?._auth
        try {
            await nonceStore.add(auth?.requestId, auth?.issuedAt, now)
        } catch (e) {
            console.warn('[TRACE-AUTH:BG] nonce persist failed', e)
        }
    }
    if (authErr) {
        console.warn('[TRACE-AUTH:BG] sensitive request auth failed', {
            topic: request.topic,
            code: authErr,
            enforced: ENFORCE_AUTH,
        })
    }
    return authErr
}

/**
 * Current version of the IndexedDB database schema
 */
const DB_VERSION = 1
// Initialize message handler and panel manager
const messager = MessagerManager.getMessager()
PanelManager.setMessager(messager)
PanelManager.init()

let lastPanelOpenRequestAt = 0
let lastPanelOpenTabId: number | null = null
const PANEL_OPEN_DEDUPE_MS = 500

// Wait for Zustand persist to rehydrate from chrome.storage.local,
// then clear stale session. On SW restart the in-memory privateKeyCache is
// always empty, so any persisted session refers to a non-existent key.
// This only runs in the background Service Worker context.
;(async () => {
    try {
        const persistStore = sessionStore as typeof sessionStore & {
            persist?: {
                rehydrate?: () => Promise<unknown> | unknown
            }
        }
        await persistStore.persist?.rehydrate?.()
    } catch {
        // rehydrate() may not exist in all Zustand versions — ignore
    }
    // Purge any orphaned auth secrets from a previous SW lifetime. The rehydrated
    // sessionMap still holds the stale sessions' ids, so revoke them before clearing.
    revokeAllSessionSecrets()
    sessionStore.getState().setSession(null)
})()

// Defensive: keep chrome.storage.session (memory-only) readable by trusted extension
// contexts only, never content scripts/pages. Guarded for older browsers / missing API.
chrome.storage.session?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch(() => {})

/**
 * Handles extension installation and startup.
 *
 * Provisions the per-install pepper BEFORE any record can be written, so a crash cannot strand a
 * record under an unpersisted pepper.
 *
 * On an update over an existing wallet, `seedProtectionDetection` writes the `pepperUpgrade` marker
 * (status/detectedAt/fromVersion) — it reads base-info first, before the version is rewritten. It
 * mutates no key material: the rotation itself requires the raw PIN and therefore happens on the
 * panel's /security-upgrade screen. Fresh installs need no marker (their records are born on the
 * install pepper) and `getSecurityStatus` independently re-derives "needs upgrade" from the live
 * record's `pepperKind`, so a missed marker degrades to a missing prompt, never a wrong one.
 */
chrome.runtime.onInstalled.addListener(async (details) => {
    try {
        await ensureInstallPepper()
    } catch (error) {
        // Without a pepper, hashPin cannot run; surface loudly rather than derive a bad material.
        console.error('Failed to provision the install pepper; unlock will require it:', error)
    }
    const ok = await installDB('sealx', ['base-info', 'sealx-pk', 'user'], DB_VERSION)
    if (!ok) {
        console.error('Failed to initialize SealX database')
    } else {
        // Read base-info BEFORE initializeSealxInfo() rewrites `version`: the stored version is the
        // only evidence that this build replaced an older one, i.e. that any wallet already on disk
        // predates the per-install pepper. Seeding the marker is detection only — rotating the pepper
        // needs the raw PIN, so it stays a user-confirmed panel action.
        const priorInfo = await getSealxInfo()
        await initializeSealxInfo()
        await seedProtectionDetection({ reason: details.reason, priorInfo })
    }
    revokeAllSessionSecrets()
    sessionStore.getState().clearAllSession()
    clearAllSessionRuntimeState()
    if (details.reason === 'install') {
        chrome.tabs.create({
            url: chrome.runtime.getURL('src/entries/popup/index.html#/login')
        }).catch(() => {
            PanelManager.openPanel('login')
        })
    }
    chrome.alarms.create('checkSealx', { periodInMinutes: 1 })
})

chrome.runtime.onStartup.addListener(() => {
    // Defensive: ensureInstallPepper is idempotent + single-flight, so this is cheap on the
    // common path and covers a storage anomaly that slipped past onInstalled.
    ensureInstallPepper().catch((error) =>
        console.error('onStartup pepper provisioning failed:', error))
    chrome.alarms.create('checkSealx', { periodInMinutes: 1 })
})

chrome.tabs.onActivated.addListener(async (activeInfo) => {
    try {
        const tab = await chrome.tabs.get(activeInfo.tabId);
        if (tab.url && (tab.url.startsWith('http://') || tab.url.startsWith('https://'))) {
            TabManager.getInstance().currentTab = tab;
        }
    } catch (error) {
        console.error('Failed to handle tab activation:', error);
    }
})

/**
 * Handles connection requests from other extension contexts
 */
messager.on(SealxTopic.CONNECT, async (request: SealxRequest<{ userId: string, title: string }>) => {
    // CONNECT is page-reachable by design (it is the SDK entry point), so the site it acts on
    // must come from the TRANSPORT, not from header.host — that field is built from
    // window.location.host on the sending side and is entirely attacker-controlled. Trusting it
    // let any page create records for a foreign host, clear another site's session, and drive
    // the panel's connect flow with a spoofed host. The panel may name the site it acts for.
    const transportHost = hostFromTransport(request.header?.senderOrigin)
    const host = isPanelOrigin(request) ? (request.header?.host || transportHost) : transportHost
    if (!host) {
        throw new Error('Request rejected: could not determine the requesting site from the message transport.')
    }
    const identity = normalizeUserId(request.payload?.userId)
    if (!identity.ok) {
        throw new Error(`Request rejected: invalid userId (${identity.reason}).`)
    }
    const userId = identity.userId
    const title = normalizeSiteTitle(request.payload?.title)
    console.warn('[TRACE-CONNECT:BG] received CONNECT', {
        payloadUserId: userId,
        headerHost: request.header?.host,
        transportHost,
        host,
        title,
        hasSession: !!sessionStore.getState().session,
        sessionUserId: sessionStore.getState().session?.userId,
        sessionHost: sessionStore.getState().session?.host,
    })
    const state = sessionStore.getState()
    state.setHost(host)
    state.setUserId(userId)
    let user = await getUser(userId, host)
    if (!user) {
        user = await addUser(userId, host)
    }
    state.setHost(host)
    state.setUserId(userId)
    state.setSession(state.session) // Refresh session based on updated host/userId
    // Session is still valid for this user/host
    if (
        state.session &&
        state.session.expire > (Date.now() + 10000) &&
        String(state.session.userId) === userId &&
        state.session.host === host &&
        getSessionPrivateKey(host, userId)
    ) {
        return { session: state.session, account: user }
    } else {
        clearSessionFor(host, userId)
        await requestCache.set(withReceivedAt(request, Date.now()))
        // Panel opens via gesture channel (content script click listener),
        // not via openPanel(). Store the request for panel self-routing.

        // 等待面板就绪（gesture channel 触发 sidePanel.open 后 panel 加载→发送 panel-ready）
        const ready = await PanelManager.waitForReady(5_000)
        if (!ready) {
            console.warn('Panel did not become ready within timeout, attempting communication anyway')
        }

        try {
            console.warn('[TRACE-CONNECT:BG] sending to panel', {
                sentUserId: userId,
                sentHost: host,
                sentTitle: title,
            })
            const res = await messager.send(
                { userId, host, title },
                SealxTopic.CONNECT,
                MessageChannel.POPUP,
                undefined,
                {
                    fullscreen: request.header.fullscreen,
                    tabId: request.header.tabId,
                }
            )
            const panelPayload = res?.payload as {
                session?: { userId?: string; host?: string };
                account?: { userId?: string; host?: string };
            } | undefined
            console.warn('[TRACE-CONNECT:BG] panel response', {
                // Only non-secret projections — never log the raw payload (latent secret sink).
                hasSession: !!panelPayload?.session,
                resSessionUserId: panelPayload?.session?.userId,
                resSessionHost: panelPayload?.session?.host,
                resAccountUserId: panelPayload?.account?.userId,
                resAccountHost: panelPayload?.account?.host,
            })
            await getUser(userId, host)
            // 直接返回 res.payload（面板路径的 payload 形如 { session, account }）。
            // 注意：绝不在此回传会话密钥 —— CONNECT 的回复会回到发起请求的网页/SDK。
            return res.payload
        } catch (error) {
            console.error('Panel connection failed:', error)
            throw error
        }
    }
})

messager.onForward(MessageChannel.POPUP, async (request: SealxRequest) => {
    console.warn('[TRACE-CONNECT:BG] onForward POPUP', {
        topic: request.topic,
        headerHost: request.header?.host,
        headerUserId: request.header?.userId,
        tabId: request.header?.tabId,
    })
    if (!request.header.tabId && TabManager.getInstance().currentTabId) {
        request.header.tabId = TabManager.getInstance().currentTabId
    }
    // This relay runs for messages ARRIVING at the background addressed to the panel, which
    // in practice means page traffic through the content bridge. header.host is the sender's own
    // claim (built from window.location.host), so binding it here let any website poison the
    // panel's connected host/userId and the pending-request cache the panel self-routes from.
    // Prefer the transport origin; honour a claimed host only for genuine panel requests.
    const transportHost = hostFromTransport(request.header?.senderOrigin)
    const host = transportHost || (isPanelOrigin(request) ? request.header?.host : '')
    // A request we cannot attribute to ANY site (no transport origin and not a panel request) is
    // malformed or hostile: do NOT let it touch the shared identity slots or seed the pending-request
    // cache the panel self-routes from. Real page traffic always carries its own origin in the
    // transport, so this only drops unattributable requests. (A page may still CHOOSE its userId —
    // CONNECT already allows that — but only for a site it is actually attributable to.)
    if (!host) return
    const identity = normalizeUserId(request.header?.userId)
    const state = sessionStore.getState()
    // Write the resolved host back: the cached request below is what the panel reads.
    request.header.host = host
    state.setHost(host)
    if (identity.ok) {
        request.header.userId = identity.userId
        state.setUserId(identity.userId)
    }
    await requestCache.set(withReceivedAt(request, Date.now()))
    // Store request in session cache — panel self-routes from cache on load.
    // Panel opens via gesture channel (content script click listener).
    // No need to openPanel() or determine route here.
    // Forward the message to panel via bridge (no-op if panel not loaded).
})

// ========== 统一 panel-* 消息处理 ==========
// 处理面板队列处理和关闭通知
chrome.runtime.onMessage.addListener((message: Record<string, unknown>, _sender) => {
    if (message?.type === 'open-side-panel') {
        const tabId = _sender.tab?.id
        const openRequestedAt = Date.now()
        if (
            tabId &&
            lastPanelOpenTabId === tabId &&
            openRequestedAt - lastPanelOpenRequestAt < PANEL_OPEN_DEDUPE_MS
        ) {
            console.warn('[TRACE-PANEL-TIMING:BG] duplicate open-side-panel ignored', {
                tabId,
                elapsedSinceLastOpen: openRequestedAt - lastPanelOpenRequestAt,
            })
            return true
        }
        lastPanelOpenTabId = tabId ?? null
        lastPanelOpenRequestAt = openRequestedAt
        chrome.storage.session.set({
            panelOpenRequestedAt: openRequestedAt,
        }).catch(() => {})
        console.warn('[TRACE-PANEL-TIMING:BG] open-side-panel received', {
            tabId,
            openRequestedAt,
        })
        if (tabId) {
            PanelManager.openPanelWithSource(tabId).then(() => {
                const openSucceededAt = Date.now()
                chrome.storage.session.set({ panelOpenSucceededAt: openSucceededAt }).catch(() => {})
                console.warn('[TRACE-PANEL-TIMING:BG] sidePanel.open resolved', {
                    tabId,
                    elapsed: openSucceededAt - openRequestedAt,
                    openSucceededAt,
                })
                PanelManager.notifyPanelOpened('')
            }).catch((err: Error) => {
                console.warn('open-side-panel: openPanelWithSource failed', err.message)
                chrome.storage.session.remove(['panelTriggerSource', 'panelTriggerSourceAt']).catch(() => {})
                PanelManager.setBadge()
                // Ensure default path + enabled (use PanelManager.panelPath, not hardcoded)
                chrome.sidePanel.setOptions({
                    path: PanelManager.panelPath,
                    enabled: true
                })
            })
        }
        return true
    }
    if (message?.type === 'sealx-pin-relay-keydown') {
        const key = typeof message.key === 'string' ? message.key : ''
        if (/^[a-zA-Z0-9]$/.test(key) || key === 'Backspace') {
            chrome.runtime.sendMessage({ type: 'sealx-pin-keydown', key }).catch(() => { })
        }
        return true
    }
    if (message?.type === 'panel-process-queue') {
        // State-mutating control message: only our own panel may drive the queue. A page can reach
        // this listener through the content-script relay (it forwards any message), so an
        // unauthenticated sender here could stall or clear another tab's queue.
        if (!isPanelSender(_sender)) return false
        PanelManager.processNextInQueue()
        return true
    }
    if (message?.type === 'sealx-clear-session-private-key') {
        // Only our panel may revoke a session; a page that could reach this (with attacker-chosen
        // host/userId) would force-logout an arbitrary session.
        if (!isPanelSender(_sender)) return false
        const host = typeof message.host === 'string' ? message.host : ''
        const userId = typeof message.userId === 'string' ? message.userId : ''
        if (host || userId) {
            clearSessionFor(host, userId)
        } else {
            revokeAllSessionSecrets()
            sessionStore.getState().clearAllSession()
            clearAllSessionRuntimeState()
        }
        return true
    }
    if (message?.type === 'panel-closing') {
        // Only our panel may tear down its queue/cache on unload.
        if (!isPanelSender(_sender)) return false
        // Side Panel 中 sender.tab 为 undefined，使用 processingTabId 清除队列
        const tabId = _sender.tab?.id ?? null
        if (tabId) {
            PanelManager.clearQueueForTab(tabId)
        } else {
            PanelManager.clearCurrentProcessingQueue()
        }
        PanelManager.notifyPanelClosing()
        requestCache.clear().catch(() => {})
        return true
    }
    return false
})

// ========== 其他 handler ==========

messager.on(SealxTopic.CLOSE, async (request: SealxRequest) => {
    return await PanelManager.closePanel(request.header?.tabId)
})

messager.on(SealxTopic.BIND_PK, async (request: SealxRequest<{ pk: string, userId: string, host: string }>) => {
    if (!isPanelOrigin(request)) {
        return signingFailure(new SigningError('AUTH_INVALID', 'Request rejected: sensitive operations must originate from the SealX panel.'))
    }
    const authErr = await verifySensitiveAuth(request)
    if (authErr && ENFORCE_AUTH) {
        return signingFailure(new SigningError('AUTH_INVALID', 'Request authentication failed. Please unlock SealX again.'))
    }
    const guardErr = checkBindSession(sessionStore.getState().session, request.payload, Date.now())
    if (guardErr) {
        return signingFailure(new SigningError(guardErr, 'Session expired or identity mismatch. Please unlock SealX again.'))
    }
    const { userId, host, pk } = request.payload
    return await addUser(userId, host, { pk })
}, MessageChannel.POPUP)

messager.on(SealxTopic.RESET_PIN, async (request: SealxRequest<{ address: string, old: string, oldLegacy?: string, pin: string }>) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: sensitive operations must originate from the SealX panel.')
    }
    const res = await resetSealxPin(
        request.payload.address,
        request.payload.old,
        request.payload.pin,
        request.payload.oldLegacy,
    )
    revokeAllSessionSecrets()
    sessionStore.getState().clearAllSession()
    clearAllSessionRuntimeState()
    return res?.address
})

/**
 * Checks if extension has been initialized (wallet created)
 * @returns Promise resolving to boolean indicating initialization status
 */
messager.on(SealxTopic.CHECK_INITIALIZED, async () => {
    return await checkInitialed()
})

/**
 * Gets the current screen off timeout setting
 * @returns Promise resolving to the timeout value in minutes (defaults to 5 if not set)
 */
messager.on(SealxTopic.GET_SCREEN_OFF_TIMER, async (request: SealxRequest) => {
    if (!isTopicAllowed(SealxTopic.GET_SCREEN_OFF_TIMER, request)) {
        throw new Error('Request rejected: the screen timer is panel-only.')
    }
    const res = await getSealxInfo()
    // Report the EFFECTIVE timeout (what generateSession will use), not the raw stored value:
    // after an upgrade a poisoned legacy record must not show "locks after 1902587513 min".
    return clampSessionTimeout(res?.sessionTimeout, 5)
})

/**
 * Sets the screen off timeout value
 * @param request - Contains the new timeout value in minutes
 * @returns Promise resolving when the timeout is updated
 */
messager.on(SealxTopic.SET_SCREEN_OFF_TIMER, async (request: SealxRequest<number>) => {
    if (!isTopicAllowed(SealxTopic.SET_SCREEN_OFF_TIMER, request)) {
        throw new Error('Request rejected: the screen timer is panel-only.')
    }
    // This value is a durable security policy input: it feeds session expiry
    // (state/index.ts: expire = Date.now() + sessionTimeout * 60_000) and survives restarts.
    // An unvalidated payload let any page disable auto-lock permanently, so validate first.
    const timeout = normalizeSessionTimeout(request.payload)
    if (!timeout.ok) {
        throw new Error(`Request rejected: invalid session timeout (${timeout.reason}).`)
    }
    await setSealxSessionTimeout(timeout.minutes)
    return timeout.minutes
})

/**
 * Validates a provided PIN against stored wallet
 * @param request - Contains pin and address to validate
 * @returns Promise resolving to boolean indicating if PIN is valid
 */
messager.on(SealxTopic.CHECK_PIN, async (request: SealxRequest<{ pin: string, legacyPin?: string }>) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: sensitive operations must originate from the SealX panel.')
    }
    return await checkPin(request.payload.pin, request.payload.legacyPin)
})

/**
 * Migrates a private-key record from the legacy pepper to the current one (Step B).
 * Payload carries the two hashed PIN materials (new + legacy); the migration logic
 * locates by either id and upgrades atomically. Idempotent, best-effort.
 */
messager.on(SealxTopic.KEY_MIGRATE, async (request: SealxRequest<{ pin: string, oldPin: string }>) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: sensitive operations must originate from the SealX panel.')
    }
    return await migratePrivateKey(request.payload.pin, request.payload.oldPin)
})

messager.on(SealxTopic.RECORD_PIN_POLICY, async (request: SealxRequest<{
    level: 'weak' | 'fair' | 'strong',
    reasons?: string[],
    acknowledged?: boolean,
}>) => {
    // Panel-only: the PIN is rated where the raw PIN exists (the panel), and the record it writes is
    // an advisory. A page must never be able to tell the SW anything about a PIN, nor read this back.
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: PIN assessment is panel-only.')
    }
    // Every level is recorded, 'strong' included: a strong verdict OVERWRITES a stored weak/fair one,
    // and decidePinAdvisory treats 'strong' as "nothing to show" — so that is how a PIN the user
    // strengthened stops naging. (A fresh strong login writing a 'strong' row is harmless.)
    if (request.payload?.level !== 'weak' && request.payload?.level !== 'fair' && request.payload?.level !== 'strong') {
        throw new Error('Invalid PIN level')
    }
    await recordPinPolicyAssessment({
        level: request.payload.level,
        reasons: request.payload.reasons,
        acknowledged: request.payload.acknowledged === true,
    })
    return true
})

/**
 * Panel-facing security status: whether to prompt the pepper protection upgrade and/or a
 * backup re-export. Panel-only (never page-reachable) and read-only, so it carries no secret.
 */
messager.on(SealxTopic.GET_SECURITY_STATUS, async (request: SealxRequest) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: security status is panel-only.')
    }
    return await getSecurityStatus()
})

/**
 * The panel reports a security-prompt outcome so the SW can enforce the soft cap and later switch
 * to a badge. `kind` is 'upgrade' | 'reexport' | 'backup' | 'pin'. 'backup' clears the re-export
 * obligation (called after a successful export); 'pin' counts a shown weak-PIN advisory. Panel-only,
 * side-effect-free for pages.
 */
messager.on(SealxTopic.RECORD_SECURITY_PROMPT, async (request: SealxRequest<{ kind: 'upgrade' | 'reexport' | 'backup' | 'pin' }>) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: prompt accounting is panel-only.')
    }
    if (request.payload?.kind === 'backup') {
        await markBackupTaken()
    } else if (request.payload?.kind === 'reexport') {
        await recordReexportPrompt()
    } else if (request.payload?.kind === 'pin') {
        await recordPinPrompt()
    } else {
        await recordUpgradePrompt()
    }
    return true
})

/**
 * Checks if user session has expired for a given host
 * @param request - Contains userId and host to check
 * @returns Promise resolving to boolean indicating session status
 */
messager.on(SealxTopic.CHECK_SESSION_EXPIRED, async (_request: SealxRequest<{ userId: string, host: string }>) => {
    // Panel-only: the payload names an ARBITRARY host+userId, so page access here is a
    // session-presence oracle over other sites' identities.
    if (!isTopicAllowed(SealxTopic.CHECK_SESSION_EXPIRED, _request)) {
        throw new Error('Request rejected: session checks must originate from the SealX panel.')
    }
    return await checkSessionExpire(_request.payload.userId, _request.payload.host)
})

/**
 * Initializes extension by creating a new wallet with provided PIN
 * @param request - Contains the encryption PIN
 * @returns Promise resolving to the wallet initialization result
 */
messager.on(SealxTopic.INITIALIZE, async (request: SealxRequest<string>) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: sensitive operations must originate from the SealX panel.')
    }
    return await initialize(request.payload)
})

/**
 * Handles user login by generating a new session
 * @param request - Contains optional userId and host, plus required pin
 * @returns Promise resolving to the generated session
 */
messager.on(SealxTopic.LOGIN, async (request: SealxRequest<{ userId?: string, host?: string, pin: string, legacyPin?: string }>) => {
    // The LOGIN reply carries the session-scoped auth secret. It must never reach a web page:
    // only the extension panel (no transport tabId) may trigger a login / secret issuance.
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: login must originate from the SealX panel.')
    }
    console.warn('[TRACE-CONNECT:BG] LOGIN handler', {
        payloadHost: request.payload.host,
        payloadUserId: request.payload.userId,
        hasPin: !!request.payload.pin,
    })
    if (request.payload.host && request.payload.userId) {
        await addUser(request.payload.userId, request.payload.host)
    }
    const session = await generateSession(
        request.payload.pin,
        request.payload.host ?? '',
        request.payload.userId ?? '',
        request.payload.legacyPin,
    )
    const authSecret = await createAuthStore(chrome.storage.session).issue(session.sessionId)
    console.warn('[TRACE-CONNECT:BG] LOGIN session generated', {
        sessionUserId: session.userId,
        sessionHost: session.host,
        sessionId: session.sessionId,
        hasAuthSecret: !!authSecret,
    })
    return { ...session, authSecret }
})

messager.on(SealxTopic.IMPORT_KEY, async (request: SealxRequest<{
    pin: string,
    legacyPin?: string,
    ecSession: string
    tpPin: string,
    tpPinLegacy?: string
}>) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: sensitive operations must originate from the SealX panel.')
    }
    // Verify PIN correctness (dual material so a pre-install-pepper wallet still passes).
    const isPinValid = await checkPin(request.payload.pin, request.payload.legacyPin)
    if (!isPinValid) {
        throw new Error('PIN code error')
    }

    // Same recovery-password brute-force limiter as VERIFY_TEMP_CODE: this decode costs ~1.9M
    // PBKDF2 rounds per wrong guess, and `checkPin` above is reset by a successful login — so
    // without this an unlocked panel could brute-force the recovery password freely. `locked`
    // throws before we spend the work.
    await assertBundleNotLocked()
    const decoded = await decodeBackupWithMaterials(
        // Same order as VERIFY_TEMP_CODE: install-independent (legacy-pepper) material first.
        [request.payload.tpPinLegacy, request.payload.tpPin],
        request.payload.ecSession,
    )
    if (decoded.ok) {
        // A success clears the accumulated failures for this bundle.
        await recordBundleSuccess()
        // Note: the backup's own address is deliberately NOT used. `initializeSealx` derives the
        // record id from THIS verified PIN, and the panel shows the address the pin resolves to —
        // so a crafted payload address could never redirect where the key lands.
        const res = await initializeSealx(request.payload.pin, decoded.privateKey)
        if (!res) {
            throw new Error('Import key failed')
        }
        cachedAddress = res.address
        const state = sessionStore.getState()
        revokeAllSessionSecrets()
        state.clearAllSession()
        clearAllSessionRuntimeState()
        // `format` is informational: v1 = "the file did not declare its wallet", never a redirect.
        return { address: res.address, format: decoded.format }
    }
    // Charge the throttle only when the recovery password is actually in question (a damaged or
    // foreign-format file never derived a key, so it must not spend the user's attempt budget).
    if (decoded.code === 'wrong-password') await recordBundleFailure()
    throw new Error('Import key failed')
})

/**
 * Map a decoder error onto a backup verdict. `DataCorruptedError` is the marker the v1 path uses for
 * "the file is broken", as opposed to "the recovery password did not open it" — the distinction the
 * old single-message UX could not make.
 */
const classifyDecoderError = (err: unknown): 'unsupported-format' | 'corrupted' | null => {
    if (err instanceof DataCorruptedError) return 'corrupted'
    if (isBackupError(err)) {
        if (err.code === 'unsupported-format') return 'unsupported-format'
        if (err.code === 'corrupted' || err.code === 'address-mismatch') return 'corrupted'
    }
    return null
}

/**
 * Decode any supported backup generation with the given candidate tpPin materials, in order.
 *
 * The format is decided structurally first (utils/backup-import.js), so only the right decoder runs
 * and a damaged or foreign file is never treated as a password guess. Both materials are tried
 * because pre-rotation bundles are keyed with the install-independent public-pepper material and
 * post-rotation ones in the same way, while the short-lived builds that keyed exports with the
 * per-install pepper remain a second candidate.
 *
 * @param materials candidate recovery-password materials (raw hashes, never passwords)
 * @param ecSession the backup file's contents
 */
const decodeBackupWithMaterials = async (
    materials: Array<string | undefined>,
    ecSession: string,
): ReturnType<typeof decodeAnyBackup> => decodeAnyBackup(ecSession, materials, {
    classify: classifyBackup,
    classifyError: classifyDecoderError,
    decodeV2: (text, material) => decodeBackupV2(text, material),
    decodeV1: async (text, material) => {
        const session = await decodeSession(material, text)
        const privateKey = await decodeSessionPrivateKey(session)
        return { privateKey: privateKey ?? '', address: session.address }
    },
})

messager.on(SealxTopic.VERIFY_TEMP_CODE, async (request: SealxRequest<{
    tpPin: string,
    tpPinLegacy?: string,
    ecSession: string
}>): Promise<
    | { ok: true, format: 'v2' | 'v1' }
    | { ok: false, code: 'wrong-password' | 'corrupted' | 'unsupported-format' }
> => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: sensitive operations must originate from the SealX panel.')
    }
    // Recovery-password brute-force limiter: this path decrypts the bundle and previously had NO
    // attempt accounting (the PIN throttle only covers getPrivateKey/getAddressByPin), and each
    // miss costs ~1.9M PBKDF2 rounds. `locked` throws before we spend the work.
    await assertBundleNotLocked()
    const decoded = await decodeBackupWithMaterials(
        // Legacy (public-pepper) material FIRST: it is install-independent, so it is what current
        // exports are keyed with and what a bundle from any other machine can resolve to. The
        // install-pepper candidate stays second only for bundles written by the short-lived builds
        // that keyed exports with the per-install pepper. Ordering costs nothing here: the bundle
        // throttle counts ONE failure per request, not per material.
        [request.payload.tpPinLegacy, request.payload.tpPin],
        request.payload.ecSession,
    )
    if (decoded.ok) {
        // A success clears any accumulated failures for this bundle.
        await recordBundleSuccess()
        // Only a legacy bundle needs the panel to warn: the v1 shape has no wallet address in it, so
        // the panel must be able to say "this file does not say which wallet it holds" before the
        // login step overwrites anything. A v2 bundle carries a verified address, nothing to warn.
        return { ok: true, format: decoded.format }
    }
    // Charge the throttle ONLY when the recovery password is actually in question. A structurally
    // broken or foreign-format file never derived a key, so it must not spend the user's attempt
    // budget; the panel is told the real code instead of a blanket "wrong password". (A v2 file
    // carries a whole-file integrity checksum, so a byte-flip or truncation is reported as
    // 'corrupted' BEFORE any PBKDF2; only ciphertext/header tampering that also re-matches the
    // checksum reaches GCM and lands on 'wrong-password' — the one genuinely ambiguous case.)
    if (decoded.code === 'wrong-password') await recordBundleFailure()
    return { ok: false, code: decoded.code }
})

/**
 * Exports private key as hex-encoded encrypted data
 * @param request - Contains pin, host, userId, expire, and sessionId for encryption
 * @returns Promise resolving to hex-encoded encrypted private key
 */
messager.on(SealxTopic.PK_HEX, async (request: SealxRequest<{
    pin: string,
    legacyPin?: string,
    host?: string,
    userId?: string,
    expire?: number,
    sessionId?: string
}>) => {
    if (!isPanelOrigin(request)) {
        throw new Error('Request rejected: sensitive operations must originate from the SealX panel.')
    }
    try {
        const { pin, legacyPin, host = '', userId = '', expire = 0, sessionId = '' } = request.payload
        const hex = await pkHex(pin, host, userId, expire, sessionId, legacyPin)
        return hex
    } catch (error) {
        console.error('Failed to export private key as hex:', error)
        throw error
    }
})

/**
 * Checks if user session has expired for a given host
 * @param userId - User identifier
 * @param host - Host domain
 * @returns Promise resolving to boolean (true if expired, false if valid)
 */
const checkSessionExpire = async (userId: string = '', host: string = '') => {
    const state = sessionStore.getState()
    const key = sessionKey(host, userId)
    const session = state.sessionMap[key]

    if (!session) {
        // No session found for this user/host
        return true
    }

    // Check if session has expired
    const now = Date.now()
    const isExpired = now >= session.expire

    // If session is expired, remove it from the session map
    if (isExpired) {
        delete state.sessionMap[key]
        clearSessionRuntimeState(host, userId, session.capabilityId)
        // Revoke the session's auth secret so it can no longer authenticate requests.
        await createAuthStore(chrome.storage.session).revoke(session.sessionId).catch(() => {})

        // If this is the current session, clear it
        if (state.session && state.session.sessionId === session.sessionId) {
            state.setSession(null)
        }
    }

    return isExpired
}

const clearSessionFor = (host: string = '', userId: string = '') => {
    const state = sessionStore.getState()
    const key = sessionKey(host, userId)
    const mapSession = state.sessionMap[key]
    const currentMatches = state.session && state.session.host === host && state.session.userId === userId
    const sessionId = mapSession?.sessionId ?? (currentMatches ? state.session?.sessionId : undefined)
    // Capture the sessionId before the map entry is dropped, then revoke its auth secret.
    // Fire-and-forget: this function is sync and called from sync control flow.
    if (sessionId) {
        createAuthStore(chrome.storage.session).revoke(sessionId).catch(() => {})
    }
    delete state.sessionMap[key]
    const capabilityId = state.session?.host === host && state.session?.userId === userId
        ? state.session.capabilityId
        : undefined
    clearSessionRuntimeState(host, userId, capabilityId)
    if (
        state.session &&
        state.session.host === host &&
        state.session.userId === userId
    ) {
        state.setSession(null)
    }
}

let cachedAddress: string = ''

/**
 * Revokes the auth secret for every session about to be torn down in a full reset.
 * Must be called BEFORE clearAllSession() wipes the sessionMap (the ids live there).
 * Fire-and-forget: callers are sync teardown paths.
 */
const revokeAllSessionSecrets = () => {
    const state = sessionStore.getState()
    const ids = new Set<string>()
    for (const s of Object.values(state.sessionMap ?? {})) {
        if (s?.sessionId) ids.add(s.sessionId)
    }
    if (state.session?.sessionId) ids.add(state.session.sessionId)
    for (const id of ids) {
        createAuthStore(chrome.storage.session).revoke(id).catch(() => {})
    }
}
/**
 * Checks if extension has been initialized
 * @returns Promise resolving to the wallet address if initialized, empty string otherwise
 */
const checkInitialed = async () => {
    if (cachedAddress) {
        return cachedAddress
    }
    const res = await getSealxInfo()
    cachedAddress = res?.address ?? ''
    return cachedAddress
}

/**
 * Initializes extension by creating a new wallet
 * @param pin - Encryption PIN for the wallet
 * @returns Promise resolving to initialization result
 */
const initialize = async (pin: string) => {
    const res = await initializeSealx(pin)
    cachedAddress = res.address
    return res.address
}

/**
 * Validates a PIN against the stored wallet.
 * Rate limiting is enforced in state/getAddressByPin so all PIN entry points
 * share one lock policy.
 * @param pin - install-pepper material
 * @param legacyMaterial - legacy public-pepper material (for pre-rotation records)
 * @returns Promise resolving to boolean indicating if PIN is valid
 */
const checkPin = async (pin: string, legacyMaterial?: string) => {
    const address = await getAddressByPin(pin, legacyMaterial)
    return !!address
}


messager.on(SealxTopic.SIGN, async (request: SealxRequest<{ host: string, userId: string, signContent: Eip712Struct }>) => {
    if (!isPanelOrigin(request)) {
        return signingFailure(new SigningError('AUTH_INVALID', 'Request rejected: sensitive operations must originate from the SealX panel.'))
    }
    const authErr = await verifySensitiveAuth(request)
    if (authErr && ENFORCE_AUTH) {
        return signingFailure(new SigningError('AUTH_INVALID', 'Request authentication failed. Please unlock SealX again.'))
    }
    const now = Date.now()
    const requestHost = request.payload.host ?? ''
    const requestUserId = request.payload.userId ?? ''
    const session = sessionStore.getState().session
    // Fail closed on a missing/expired session before touching any identity state. This
    // also lets the compiler narrow `session` to non-null for the rest of the handler.
    if (!session) {
        return signingFailure(new SigningError('SESSION_EXPIRED', 'Session expired or identity mismatch. Please unlock SealX again.'))
    }
    // Validate BEFORE touching any identity state so a forged/mismatched request cannot
    // mutate host/userId (which would affect routing, other requests, or the session map).
    const guardErr = checkSignSession(session, request.payload, now)
    if (guardErr) {
        // Only tear down a session that has actually expired. A pure identity mismatch has
        // no reason to clear the live session — in soak mode (ENFORCE_AUTH off) that would
        // turn "forge an identity" into "force a logout" (DoS amplification). With
        // ENFORCE_AUTH on, a forged payload already fails the HMAC as AUTH_INVALID above.
        if (guardErr === 'SESSION_EXPIRED') clearSessionFor(session.host ?? '', session.userId ?? '')
        return signingFailure(new SigningError(guardErr, 'Session expired or identity mismatch. Please unlock SealX again.'))
    }
    // Only now, with the request identity proven to match the live session, sync the display slots.
    const state = sessionStore.getState()
    state.setHost(requestHost)
    state.setUserId(requestUserId)
    const pk = getSessionPrivateKey(requestHost, requestUserId)
    const signingProvider = createMemorySigningProvider(pk)
    if (!signingProvider) {
        clearSessionFor(requestHost, requestUserId)
        return signingFailure(new SigningError('MEMORY_KEY_MISSING', 'Session key is no longer available. Please unlock SealX again.'))
    }
    if (!session.capabilityId) {
        clearSessionFor(requestHost, requestUserId)
        return signingFailure(new SigningError('CAPABILITY_MISSING', 'Signing authorization is missing. Please unlock SealX again.'))
    }
    try {
        return await runWithSigningCapability(
            session.capabilityId,
            session,
            request.payload.signContent,
            () => signingProvider.signTypedData(request.payload.signContent)
        ) ?? null
    } catch (error) {
        if (!(error instanceof SigningError && ['AMOUNT_LIMIT_EXCEEDED', 'USAGE_LIMIT_REACHED', 'POLICY_MISMATCH', 'CAPABILITY_BUSY'].includes(error.code))) {
            clearSessionFor(requestHost, requestUserId)
        }
        return signingFailure(error)
    }
}, MessageChannel.POPUP)
//

// ========== Global shortcut: inject PIN input overlay ==========
// In browser fullscreen mode, the side panel can't receive keyboard events
// because it doesn't have focus. The user presses Ctrl/Cmd+Shift+K to open
// a focused input overlay directly on the web page (which DOES have focus).
// Keystrokes typed into this overlay are forwarded to the side panel.

/**
 * Injected into the web page via chrome.scripting.executeScript.
 * This function runs in the ISOLATED world and has access to chrome.* APIs.
 * It creates a small focused input overlay, captures keystrokes, and forwards
 * them to the side panel via the background service worker.
 */
async function injectPinInputOverlay() {
    // Avoid duplicate overlays
    const existing = document.querySelector('#sealx-pin-overlay');
    if (existing) {
        const input = existing.querySelector('input');
        input?.focus();
        return;
    }

    // Create overlay container
    const overlay = document.createElement('div');
    overlay.id = 'sealx-pin-overlay';
    overlay.style.cssText = `
        position: fixed; left: 50%; top: 60px; transform: translateX(-50%);
        z-index: 2147483647; display: flex; align-items: center; gap: 8px;
        background: white; border: 1.5px solid #0aa06e; border-radius: 12px;
        padding: 10px 16px; box-shadow: 0 12px 40px rgba(0,0,0,0.18);
        font-family: system-ui, sans-serif;
    `;

    // Hint label
    const label = document.createElement('span');
    label.textContent = 'PIN:';
    label.style.cssText = 'font-size:14px; font-weight:700; color:#5a6677;';

    // Hidden real input — captures keyboard events
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 6;
    input.autocomplete = 'off';
    input.style.cssText = `
        width: 120px; font-size: 18px; font-weight: 800; border: none;
        outline: none; letter-spacing: 4px; color: #17202a;
    `;

    // Dismiss on Escape
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            overlay.remove();
        }
    });

    // Track previous value to detect additions vs deletions
    let prevVal = '';
    input.addEventListener('input', () => {
        const val = input.value;
        if (val.length < prevVal.length) {
            // Backspace was pressed
            chrome.runtime.sendMessage({ type: 'sealx-pin-relay-keydown', key: 'Backspace' }).catch(() => {});
        } else {
            // New character added
            const added = val.split('').find((c, i) => c !== prevVal[i]);
            if (added && /^[a-zA-Z0-9]$/.test(added)) {
                chrome.runtime.sendMessage({ type: 'sealx-pin-relay-keydown', key: added }).catch(() => {});
            }
        }
        prevVal = val;
        // Auto-dismiss after 6 chars
        if (val.length >= 6) {
            setTimeout(() => overlay.remove(), 600);
        }
    });

    overlay.appendChild(label);
    overlay.appendChild(input);

    // Find the best parent: prefer the fullscreen element, body, or documentElement
    const root = document.fullscreenElement || document.body || document.documentElement;
    root.appendChild(overlay);

    input.focus();
}

chrome.commands.onCommand.addListener(async (command, tab) => {
    if (command !== 'enable-pin-input') return;
    console.log('[CMD] enable-pin-input — command tab:', tab?.id, tab?.url);

    // Try the command's tab first, fall back to finding any HTTP/HTTPS tab
    const tabs: Array<{ id?: number }> = [];
    if (tab?.id && tab.url && !tab.url.startsWith('chrome://')) {
        tabs.push(tab);
    }
    if (tabs.length === 0) {
        const queriedTabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
        tabs.push(...queriedTabs);
    }
    if (tabs.length === 0) {
        console.warn('[CMD] no injectable tab found');
        return;
    }

    const targetTabId = tabs[0].id!;
    console.log('[CMD] injecting overlay into tab', targetTabId);
    try {
        await chrome.scripting.executeScript({
            target: { tabId: targetTabId },
            func: injectPinInputOverlay,
        });
        console.log('[CMD] pin overlay injected');
    } catch (err) {
        console.warn('[CMD] script injection failed:', (err as Error)?.message);
    }
});
