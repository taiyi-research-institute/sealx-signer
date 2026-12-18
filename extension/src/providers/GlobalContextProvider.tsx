import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GlobalContext } from '@src/context/globalConext';
import { checkInitialed } from '@src/core/background';
import { useInitializedStore } from '@src/core/state';
import { lockLogin, loginLockExpire } from '@src/entries/popup/state/session';

/**
 * Props for GlobalContextProvider component
 */
interface GlobalConextProviderProps {
    /** Child components that will have access to the global context */
    children: React.ReactNode;
}

// The sandbox iframe (manifest `sandbox.pages`) runs on an *opaque* origin, so:
//   - it can only be targeted with targetOrigin "*" (an explicit origin never matches), and
//   - its replies arrive with `event.origin === "null"`.
// Origin therefore cannot be used to authenticate the channel. We authenticate by
// the frame's *identity* instead: only accept messages whose `event.source` is the
// sandbox contentWindow we created, and only resolve them against a messageId we
// generated. This keeps the "*" harmless (it is a point-to-point send to a specific
// window, never a broadcast) without breaking sandboxed rendering.

/**
 * Global context provider that manages:
 * - Authentication state (login attempts, lock time)
 * - Current wallet address
 * - Active browser tab
 * 
 * Provides these values to all child components via React context
 */
const MAX_TIME = 5; // Maximum allowed login attempts
const LOCK_TIME = 10; // Lock duration in minutes after max attempts reached
const IFRAME_MESSAGE_TIMEOUT = 10_000;

interface IframeResponse {
    type: string;
    output: string;
    error?: string;
    messageId?: string;
}

interface PendingIframeMessage {
    message: Record<string, unknown>;
    resolve: (value: IframeResponse) => void;
    timeoutId: ReturnType<typeof setTimeout>;
}

export const GlobalConextProvider: React.FC<GlobalConextProviderProps> = ({ children }) => {
    // State for tracking login attempts
    const [attempt, setAttempt] = useState<number>(MAX_TIME);
    // State for tracking lock expiration time
    const [lockTime, setLockTime] = useState<number>(0);
    // State for current active browser tab
    const [tab, setTab] = useState<chrome.tabs.Tab>({} as chrome.tabs.Tab);
    // Zustand store hooks for address management
    const setStoreAddress = useInitializedStore.use.setAddress()
    const address = useInitializedStore.use.address()

    const iframeRef = useRef<HTMLIFrameElement | null>(null)
    const iframeCleanupRef = useRef<(() => void) | null>(null)
    const messageQueueReadyRef = useRef(false)
    const messageQueueRef = useRef<PendingIframeMessage[]>([])
    const pendingMessagesRef = useRef<Map<string, PendingIframeMessage>>(new Map())

    const postIframeMessage = useCallback((pending: PendingIframeMessage) => {
        const iframe = iframeRef.current
        if (!iframe?.contentWindow) return false
        pendingMessagesRef.current.set(pending.message.messageId as string, pending)
        // nosemgrep: sealx.messaging.postmessage-wildcard-origin -- target is the manifest sandbox page (opaque origin); explicit origin never matches, and this is a point-to-point send to our own contentWindow, not a broadcast
        iframe.contentWindow.postMessage(pending.message, '*')
        return true
    }, [])

    const setupIframe = useCallback(() => {
        const iframe = document.createElement('iframe');
        iframe.src = chrome.runtime.getURL('src/entries/sandbox/index.html');
        iframe.style.display = 'none';
        document.body.appendChild(iframe);
        iframeRef.current = iframe

        const handleLoad = () => {
            messageQueueReadyRef.current = true
            const queued = messageQueueRef.current.splice(0)
            for (const pending of queued) {
                postIframeMessage(pending)
            }
        }
        iframe.addEventListener('load', handleLoad);
        return () => {
            iframe.removeEventListener('load', handleLoad)
            iframe.remove()
            iframeRef.current = null
            messageQueueReadyRef.current = false
        }
    }, [postIframeMessage])

    const ensureIframe = useCallback(() => {
        if (iframeRef.current) return;
        iframeCleanupRef.current = setupIframe();
    }, [setupIframe])

    const flushIframeQueue = useCallback(() => {
        if (!messageQueueReadyRef.current) return;
        const queued = messageQueueRef.current.splice(0)
        for (const pending of queued) {
            postIframeMessage(pending)
        }
    }, [postIframeMessage])

    const sendToIframe = useCallback((message: Record<string, unknown>) => {
        return new Promise<IframeResponse>((resolve) => {
            const index = Math.round(Math.random() * 10000)
            const messageId = `T-${Date.now()}-${index}`
            message['messageId'] = messageId
            const timeoutId = setTimeout(() => {
                pendingMessagesRef.current.delete(messageId)
                messageQueueRef.current = messageQueueRef.current.filter(item => item.message.messageId !== messageId)
                resolve({ type: 'error', output: '', error: 'sandbox timeout', messageId })
            }, IFRAME_MESSAGE_TIMEOUT)
            const pending: PendingIframeMessage = {
                message,
                resolve,
                timeoutId
            }
            messageQueueRef.current.push(pending)
            ensureIframe()
            flushIframeQueue()
        })
    }, [ensureIframe, flushIframeQueue])

    useEffect(() => {
        const pendingMessages = pendingMessagesRef.current
        const queuedMessages = messageQueueRef.current
        const messageHandler = (event: MessageEvent) => {
            // Authenticate the channel by frame identity, not origin (the sandbox
            // is on an opaque "null" origin). Ignore anything not from our iframe.
            if (event.source !== iframeRef.current?.contentWindow) return
            const messageId = event.data?.messageId
            if (typeof messageId !== 'string') return
            const pending = pendingMessages.get(messageId)
            if (!pending) return
            pendingMessages.delete(messageId)
            clearTimeout(pending.timeoutId)
            pending.resolve(event.data)
        };
        window.addEventListener('message', messageHandler as EventListener);
        return () => {
            window.removeEventListener('message', messageHandler as EventListener);
            for (const pending of pendingMessages.values()) {
                clearTimeout(pending.timeoutId)
            }
            for (const pending of queuedMessages) {
                clearTimeout(pending.timeoutId)
            }
            pendingMessages.clear()
            queuedMessages.length = 0
            iframeCleanupRef.current?.()
            iframeCleanupRef.current = null
        }
    }, [])
    /**
     * Wrapper function for setting the wallet address
     * Handles both direct values and functional updates
     */
    const setAddress = useCallback<React.Dispatch<React.SetStateAction<string>>>(
        (value) => {
            if (typeof value === 'function') {
                setStoreAddress((value as (prevState: string) => string)(address))
            } else {
                setStoreAddress(value)
            }
        },
        [setStoreAddress, address]
    )

    /**
     * Refreshes the current wallet address from background storage
     */
    const refreshAddress = useCallback(async () => {
        const address = await checkInitialed();
        setAddress(address || '');
    }, [setAddress]);

    /**
     * Checks and updates the login lock status
     * - Verifies if account is currently locked
     * - Clears lock if expired
     * - Updates attempt count accordingly
     */
    const checkLock = useCallback(async () => {
        try {
            const storedLock = await loginLockExpire();
            if (storedLock) {
                const expire = Number(storedLock);
                const remainingTime = expire - Date.now();
                if (remainingTime > 0) {
                    setAttempt(0);
                    setLockTime(expire);
                } else {
                    await lockLogin(0);
                    setAttempt(MAX_TIME);
                    setLockTime(0);
                }
            } else {
                setAttempt(MAX_TIME);
                setLockTime(0);
            }
        } catch (e) {
            console.error('Error checking lock status:', e);
        }
    }, [setAttempt, setLockTime]);

    /**
     * Effect to load wallet address on initial render if not already loaded
     */
    useEffect(() => {
        if (!address) refreshAddress();
    }, [address, refreshAddress]);
    /**
     * Effect to check lock status on component mount
     */
    useEffect(() => {
        checkLock();
    }, [checkLock]);

    /**
     * Effect to get and track the current active browser tab
     */
    useEffect(() => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs[0];
            setTab(tab)
        });
    }, [setTab])

    return (
        <GlobalContext.Provider
            value={{
                attempt,               // Current login attempt count
                maxLockTime: LOCK_TIME, // Maximum lock duration
                maxAttempt: MAX_TIME,  // Maximum allowed attempts
                address,               // Current wallet address
                setAddress,            // Function to update address
                lockTime,              // Current lock expiration time
                setAttempt,            // Function to update attempt count
                setLockTime,           // Function to update lock time
                refreshAddress,        // Function to refresh address
                tab,                   // Current active browser tab
                setTab,                // Function to update tab reference
                sendToIframe
            }}
        >
            {children}
        </GlobalContext.Provider>
    );
};
