// Pure decision policy for the pepper protection upgrade + re-export prompts.
// No chrome/IO so it is fully unit-testable. The service worker reads state, calls these, and
// acts; the panel only asks "what should I show?" via the security-status RPC.

export const MAX_PROMPTS = 3
/** Tombstones older than this may be pruned by a future cleanup; they never gate a prompt. */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000

export const UPGRADE_STATUS_PENDING = 'pending'
export const UPGRADE_STATUS_DONE = 'done'

/**
 * Should the panel prompt the user to run the pepper protection upgrade?
 * @param {object} s
 * @param {boolean} s.walletExists        a private-key record exists (else nothing to upgrade)
 * @param {boolean} s.onLegacyPepper       the live record is still under the public-legacy pepper
 * @param {number}  s.prompts              prompt attempts already shown for this state
 * @returns {{action:'none'|'prompt'|'badge'}} `badge` after the soft cap: the interrupt stops, the
 *   Key Management entry point stays (otherwise the promise of a badge-only tail is unreachable).
 */
export function decideUpgrade(s) {
    if (!s?.walletExists || !s?.onLegacyPepper) return { action: 'none' }
    if ((s.prompts ?? 0) >= MAX_PROMPTS) return { action: 'badge' } // soft cap, never blocks signing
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
 * Should the panel offer a PIN change for a PIN the panel rated as weak or middling?
 *
 * The SW never sees a raw PIN, so the PANEL rates it during a successful unlock and reports the
 * verdict; this decides what to do with that verdict. Three ways to say nothing: no verdict yet
 * (fresh install, or nobody has unlocked since this build shipped); a `strong` verdict; or a verdict
 * older than the freshness window, so a stale 'weak' cannot resurface months after the user changed
 * their PIN. After MAX_PROMPTS the interrupt stops and the Key Management badge carries it.
 *
 * @param {object} s
 * @param {'weak'|'fair'|'strong'} [s.level]   verdict from popup/utils/pin-policy
 * @param {number} [s.reportedAt]              when the panel wrote the verdict
 * @param {number} [s.prompts]
 * @param {number} [s.now]
 * @param {number} [s.freshnessMs]
 * @returns {{action:'none'|'prompt'|'badge'}}
 */
export function decidePinAdvisory(s) {
    if (!s?.reportedAt || typeof s.reportedAt !== 'number') return { action: 'none' }
    // Only the two rating levels the panel can act on. An unknown/absent level is nothing to offer.
    if (s.level !== 'weak' && s.level !== 'fair') return { action: 'none' }
    if (typeof s.now === 'number' && typeof s.freshnessMs === 'number'
        && s.now - s.reportedAt > s.freshnessMs) {
        return { action: 'none' }
    }
    if ((s.prompts ?? 0) >= MAX_PROMPTS) return { action: 'badge' }
    return { action: 'prompt' }
}

/**
 * Fold the three decisions into the single status object the panel receives.
 * @param {{walletExists:boolean,onLegacyPepper:boolean,upgradePrompts:number,reexportPrompts:number,upgradedSinceLastBackup:boolean,level?:string,reportedAt?:number,pinPrompts?:number,now?:number,freshnessMs?:number}} state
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
    const pin = decidePinAdvisory({
        level: state.level,
        reportedAt: state.reportedAt,
        prompts: state.pinPrompts,
        now: state.now,
        freshnessMs: state.freshnessMs,
    })
    return {
        needsUpgrade: upgrade.action === 'prompt',
        upgradeBadge: upgrade.action === 'badge',
        needsReexport: reexport.action === 'prompt',
        reexportBadge: reexport.action === 'badge',
        needsPinChange: pin.action === 'prompt',
        pinBadge: pin.action === 'badge',
    }
}

/**
 * Should base-info gain `pepperUpgrade` bookkeeping during onInstalled?
 *
 * The pepper rotation cannot be executed at install time (it needs the raw PIN, which the SW never
 * sees), so install/update only *marks* the installation and the panel offers the upgrade on the next
 * unlock. Conditions, in words: this is an upgrade over an installation that already has a wallet,
 * that wallet still sits on the legacy pepper, and nothing has tracked it yet.
 *
 * The `existingStatus` guard is what keeps this honest across releases: re-seeding would reset
 * `upgradePrompts` on every update and re-nag users who already declined, and would flip a user who
 * already upgraded back to 'pending'.
 *
 * @param {object} s
 * @param {string}  [s.reason]            chrome.runtime.onInstalled details.reason
 * @param {boolean} s.hasPriorInfo         base-info existed before this install (=> not a fresh flash)
 * @param {string}  [s.priorVersion]       version stored by the previous build
 * @param {string}  [s.currentVersion]     manifest version of this build
 * @param {string}  [s.existingStatus]     pepperUpgrade.status, if already tracked
 * @param {boolean} s.walletExists
 * @param {boolean} s.onLegacyPepper
 * @returns {{seed:boolean, status?: string}}
 */
export function decideUpgradeSeed(s) {
    if (!s?.hasPriorInfo) return { seed: false }                  // brand-new install: born current
    if (!s?.walletExists || !s?.onLegacyPepper) return { seed: false }
    if (s.existingStatus) return { seed: false }                   // tracked already — keep counters
    const isUpdate = s.reason === 'update'
        || (typeof s.priorVersion === 'string' && s.priorVersion !== ''
            && s.priorVersion !== s.currentVersion)
    if (!isUpdate) return { seed: false }
    return { seed: true, status: UPGRADE_STATUS_PENDING }
}
