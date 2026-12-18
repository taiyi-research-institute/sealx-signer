import type { SealxRequest } from 'sealx-message';
import { usePopupType, prewarmPopupType, type PopupType } from '@src/hooks/usePopupType';
import { useEffect, useState } from 'react';

type ChromeWindowState = `${chrome.windows.WindowState}` | 'unknown';

// Same prewarm rationale as usePopupType: the window state is only known after an async
// chrome.windows.getCurrent(), so a hook that starts at 'unknown' repaints and flips clickToType on
// the login screen — the input box / "Click to enter PIN" flicker. main.tsx resolves it before mount.

let cachedWindowState: ChromeWindowState | null = null;

/** The current window's state, or 'unknown' when it cannot be determined. No React side effects. */
export async function detectWindowState(): Promise<ChromeWindowState> {
    try {
        if (typeof chrome === 'undefined' || !chrome.windows?.getCurrent) {
            return 'unknown';
        }
        const currentWindow = await chrome.windows.getCurrent();
        return currentWindow.state || 'unknown';
    } catch {
        return 'unknown';
    }
}

async function prewarmWindowState(): Promise<ChromeWindowState> {
    if (cachedWindowState === null) {
        cachedWindowState = await detectWindowState();
    }
    return cachedWindowState;
}

/**
 * Resolve popup type + window state BEFORE the panel mounts and cache both, so the hooks seed
 * synchronously on first render instead of repainting from 'unknown'. Called by main.tsx.
 */
export async function prewarmPanelMode(): Promise<{ popupType: PopupType; windowState: ChromeWindowState }> {
    const [popupType, windowState] = await Promise.all([prewarmPopupType(), prewarmWindowState()]);
    return { popupType, windowState };
}

export const usePinInputMode = (request?: SealxRequest | null) => {
    const { isSidePanel } = usePopupType();
    const [windowState, setWindowState] = useState<ChromeWindowState>(() => cachedWindowState ?? 'unknown');

    useEffect(() => {
        let mounted = true;

        const updateWindowState = async () => {
            const state = await detectWindowState();
            if (cachedWindowState === null) cachedWindowState = state;
            if (mounted) setWindowState(state);
        };

        const handleWindowChange = () => {
            updateWindowState();
        };

        updateWindowState();
        if (typeof chrome !== 'undefined') {
            chrome.windows?.onFocusChanged?.addListener(handleWindowChange);
        }
        window.addEventListener('resize', handleWindowChange);

        return () => {
            mounted = false;
            if (typeof chrome !== 'undefined') {
                chrome.windows?.onFocusChanged?.removeListener(handleWindowChange);
            }
            window.removeEventListener('resize', handleWindowChange);
        };
    }, []);

    return {
        clickToType: isSidePanel && (windowState === 'fullscreen' || windowState === 'maximized'),
        clickToTypeKey: request?.header?.requestId || '',
    };
};
