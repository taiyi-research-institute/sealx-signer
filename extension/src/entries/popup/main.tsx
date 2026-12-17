import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import '../../global.css'
import '../../assets/main.css'
import { useInitializedStore, useSessionStore } from '@src/core/state'
import { decideLandingRoute } from './utils/initial-route'

const mainStartedAt = Date.now()
type PanelTimingWindow = Window & {
    __sealxPanelTiming?: {
        htmlBootstrapAt: number;
        timeOrigin: number;
    };
}
const htmlBootstrapAt = (window as PanelTimingWindow).__sealxPanelTiming?.htmlBootstrapAt
const navigationEntry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined

chrome.storage.session.get(['panelOpenRequestedAt', 'panelOpenSucceededAt']).then((timing) => {
    const panelOpenRequestedAt = typeof timing.panelOpenRequestedAt === 'number' ? timing.panelOpenRequestedAt : 0
    const panelOpenSucceededAt = typeof timing.panelOpenSucceededAt === 'number' ? timing.panelOpenSucceededAt : 0

    console.warn('[TRACE-PANEL-TIMING:POPUP] main module start', {
        mainStartedAt,
        sinceOpenRequested: panelOpenRequestedAt ? mainStartedAt - panelOpenRequestedAt : null,
        sinceOpenSucceeded: panelOpenSucceededAt ? mainStartedAt - panelOpenSucceededAt : null,
        sinceHtmlBootstrap: htmlBootstrapAt ? mainStartedAt - htmlBootstrapAt : null,
        htmlBootstrapAt,
        timeOrigin: performance.timeOrigin,
        domInteractive: navigationEntry?.domInteractive,
        domContentLoaded: navigationEntry?.domContentLoadedEventEnd,
    })
})

/** Resolve once a persisted zustand store has finished hydrating from chrome.storage. */
const whenHydrated = (store: { persist: { hasHydrated(): boolean; onFinishHydration(cb: () => void): () => void } }) => {
    if (store.persist.hasHydrated()) return Promise.resolve();
    return new Promise<void>((resolve) => {
        let done = false;
        const off = store.persist.onFinishHydration(() => { done = true; off(); resolve(); });
        // Safety net: never block first paint on a hydration event that already fired. The provider
        // re-checks hydration anyway; this only prevents a blank panel.
        setTimeout(() => { if (!done) resolve(); }, 1000);
    });
};

/**
 * Decide the landing route BEFORE the router exists, so the panel's first commit is already correct.
 *
 * Why this (and why reordering the provider's navigate()/setInitializing() does NOT work): React Router
 * runs `navigate()` inside a `startTransition`, while clearing the <Loading/> gate is an urgent update.
 * The urgent update commits first, so the children mount at the *current* hash ('/' = Home) for one
 * frame before the transition to '/login' lands — the "home flashes then login" seen on a cold open
 * after an idle, expired session. If the hash is already '/login' when `createHashRouter` runs, there is
 * no navigation to race: the first frame is the destination.
 */
async function decideInitialRoute(): Promise<void> {
    await Promise.all([whenHydrated(useSessionStore), whenHydrated(useInitializedStore)]);
    const { address } = useInitializedStore.getState();
    const session = useSessionStore.getState().session;
    const target = decideLandingRoute({
        address,
        session,
        now: Date.now(),
        hash: window.location.hash,
    });
    if (target) window.location.hash = target;
}

const container = document.getElementById('root')!;

// App.tsx → Routes.tsx creates the hash router at module scope, reading window.location.hash AT THAT
// MOMENT. So App is imported only AFTER decideInitialRoute() has set the hash — the point of this
// ordering is precisely that the router never exists while the hash is still the wrong one.
decideInitialRoute().then(async () => {
    console.warn('[TRACE-PANEL-TIMING:POPUP] route decided, importing app', {
        hash: window.location.hash,
        elapsedSinceMainStart: Date.now() - mainStartedAt,
    });
    const { default: App } = await import('./App.tsx');
    console.warn('[TRACE-PANEL-TIMING:POPUP] before React render', {
        elapsedSinceMainStart: Date.now() - mainStartedAt,
    });
    createRoot(container).render(
        <StrictMode>
            <App />
        </StrictMode>,
    );
    setTimeout(() => {
        console.warn('[TRACE-PANEL-TIMING:POPUP] after React render tick', {
            elapsedSinceMainStart: Date.now() - mainStartedAt,
        });
    }, 0);
});
