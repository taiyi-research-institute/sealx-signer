import { useState, useEffect } from 'react';

export type PopupType = 'window' | 'action' | 'tab' | 'sidepanel' | 'unknown';

// The popup/window state can only be read via async chrome.* calls, so a hook that starts at
// 'unknown' and resolves in an effect repaints every consumer on the first frame. For the login
// screen that repaint is a visible flicker: the Password box computes clickToType from
// isSidePanel && fullscreen, so frame 1 (unknown → clickToType=false) renders the input, then the
// resolved frame swaps it for the "Click to enter PIN" button. main.tsx prewarms this cache BEFORE
// the router/App mount, so the hooks seed synchronously and the first frame is already the answer.

let cachedPopupType: PopupType | null = null;

/** Resolve the popup type once. Side-effect free w.r.t. React — safe to call before mount. */
export async function detectPopupType(): Promise<PopupType> {
    try {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.windows) {
            return 'window';
        }

        const currentWindow = await chrome.windows.getCurrent();
        const currentTab = await chrome.tabs.getCurrent();

        // ===== Side Panel 检测 =====
        // Side Panel 中 chrome.tabs.getCurrent() 返回 undefined（多数情况）
        // Side Panel 中 chrome.windows.getCurrent() 返回 type: 'normal'
        // 排除 tab 模式：如果 currentTab 存在且能在 allTabs 中找到，说明是 tab 模式
        let isTabMode = false;
        if (currentWindow?.type === 'normal' && currentTab) {
            const allTabs = await chrome.tabs.query({});
            isTabMode = allTabs.some((tab) => tab.id === currentTab.id && tab.windowId === currentWindow.id);
        }

        const isLikelySidePanel = !isTabMode && (
            (currentWindow?.type === 'normal' && !currentTab) ||
            (currentWindow?.type === 'normal' && currentTab?.url?.includes('src/entries/popup/index.html'))
        );

        if (isLikelySidePanel) {
            return 'sidepanel';
        }

        // URL hash 参数检测（URL 参数优先级最高）
        const urlParams = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams(window.location.hash.substring(1));
        const fromUrl = urlParams.get('popupType') || hashParams.get('popupType');
        if (fromUrl === 'sidepanel' || fromUrl === 'action' || fromUrl === 'window' || fromUrl === 'tab') {
            return fromUrl;
        }

        // Detect tab mode
        if (currentWindow.type === 'normal' && currentTab) {
            const allTabs = await chrome.tabs.query({});
            const isRegularTab = allTabs.some((tab) => tab.id === currentTab.id && tab.windowId === currentWindow.id);
            if (isRegularTab) {
                return 'tab';
            }
        }

        // Detect window popup
        if (currentWindow.type === 'popup') {
            if ((currentWindow.width && currentWindow.width >= 400 && currentWindow.width <= 800)
                || (currentWindow.height && currentWindow.height > 600)) {
                return 'window';
            }
            return 'action';
        }

        // Check if we can access chrome.action API
        if (typeof chrome.action !== 'undefined' && chrome.action.getPopup) {
            try {
                const popupDetails = await chrome.action.getPopup({});
                if (popupDetails) {
                    return 'action';
                }
            } catch {
                // getPopup can fail; fall through to the default.
            }
        }

        return 'action';
    } catch (error) {
        console.warn('Error determining popup type:', error);
        return 'unknown';
    }
}

/** Populate the shared cache. Called from main.tsx before the panel mounts; idempotent. */
export async function prewarmPopupType(): Promise<PopupType> {
    if (cachedPopupType === null) {
        cachedPopupType = await detectPopupType();
    }
    return cachedPopupType;
}

/**
 * Hook to determine if the popup was opened via chrome.window.create, action.popup, chrome.tabs.create, or sidepanel
 * @returns {Object} Object containing popup type information
 */
export const usePopupType = () => {
    // Seed synchronously from the prewarm cache so the first render is already correct; the effect
    // below still runs (and updates if something changed) but re-setting the same value is a no-op.
    const [popupType, setPopupType] = useState<PopupType>(() => cachedPopupType ?? 'unknown');
    const [isLoading, setIsLoading] = useState<boolean>(() => cachedPopupType === null);

    useEffect(() => {
        let mounted = true;
        const determine = async () => {
            const type = await detectPopupType();
            if (cachedPopupType === null) cachedPopupType = type;
            if (mounted) {
                setPopupType(type);
                setIsLoading(false);
            }
        };
        determine();
        return () => { mounted = false; };
    }, []);

    return {
        popupType,
        isLoading,
        isWindowPopup: popupType === 'window',
        isActionPopup: popupType === 'action',
        isTabPopup: popupType === 'tab',
        isSidePanel: popupType === 'sidepanel',
    };
};
