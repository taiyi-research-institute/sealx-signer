// Pure landing-route decision for the side panel, run BEFORE the router is created (see main.tsx).
//
// Kept framework-free so it is unit-testable and so the panel can settle its very first frame on the
// right route. The point is NOT to redirect after mount — React Router commits a navigate() inside a
// startTransition, while clearing the <Loading/> gate is an urgent update, so an after-mount redirect
// always paints one frame at the stale route first (the "home flashes then login" bug). Deciding the
// hash before createHashRouter runs removes the race entirely.

/** True only for a bare-home entry; a deep link the background already set is never overridden. */
const isAtHome = (hash) => {
    if (!hash || hash === '#' || hash === '#/') return true
    return false
}

/**
 * @param {{ address?: string|null, session?: { expire?: number }|null, now: number, hash?: string }} args
 * @returns {'' | '#/initialize' | '#/login'} the hash to force, or '' to leave the current route alone
 */
export function decideLandingRoute({ address, session, now, hash }) {
    if (!isAtHome(hash)) return ''
    if (!address) return '#/initialize'
    const validSession = !!session && typeof session.expire === 'number' && session.expire > now
    if (!validSession) return '#/login'
    // Address + live session: leave '/' and let the incoming request route the rest.
    return ''
}
