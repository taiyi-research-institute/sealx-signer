// Pure decision policy for the pepper protection upgrade + re-export prompts.
// No chrome/IO so it is fully unit-testable. The service worker reads state, calls these, and
// acts; the panel only asks "what should I show?" via the security-status RPC.

export const MAX_PROMPTS = 3
/** Tombstones older than this may be pruned by a future cleanup; they never gate a prompt. */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Should the panel prompt the user to run the pepper protection upgrade?
 * @param {object} s
 * @param {boolean} s.walletExists        a private-key record exists (else nothing to upgrade)
 * @param {boolean} s.onLegacyPepper       the live record is still under the public-legacy pepper
 * @param {number}  s.prompts              prompt attempts already shown for this state
 * @returns {{action:'none'|'prompt'}}
 */
export function decideUpgrade(s) {
    if (!s?.walletExists || !s?.onLegacyPepper) return { action: 'none' }
    if ((s.prompts ?? 0) >= MAX_PROMPTS) return { action: 'none' } // soft cap → badge only, never blocks
    return { action: 'prompt' }
}

/**
 * Should the panel prompt the user to re-export a backup (old bundles are pepper-bound / v1)?
 * Only meaningful after an upgrade has actually run (or the pepper otherwise changed).
 * @param {object} s
 * @param {boolean} s.upgradedSinceLastBackup
 * @param {number}  s.prompts
 * @returns {{action:'none'|'prompt'|'badge'}}
 */
export function decideReexport(s) {
    if (!s?.upgradedSinceLastBackup) return { action: 'none' }
    const prompts = s.prompts ?? 0
    if (prompts >= MAX_PROMPTS) return { action: 'badge' }
    return { action: 'prompt' }
}

/**
 * Fold the two decisions into the single status object the panel receives.
 * @param {{walletExists:boolean,onLegacyPepper:boolean,upgradePrompts:number,reexportPrompts:number,upgradedSinceLastBackup:boolean}} state
 */
export function securityStatus(state) {
    const upgrade = decideUpgrade({
        walletExists: state.walletExists,
        onLegacyPepper: state.onLegacyPepper,
        prompts: state.upgradePrompts,
    })
    const reexport = decideReexport({
        upgradedSinceLastBackup: state.upgradedSinceLastBackup,
        prompts: state.reexportPrompts,
    })
    return {
        needsUpgrade: upgrade.action === 'prompt',
        needsReexport: reexport.action === 'prompt',
        reexportBadge: reexport.action === 'badge',
    }
}
