import { useCallback, useState } from "react"
import { Password } from "../password"
import { migrateSessionKey } from "@src/core/background"
import { useSealXNavigate } from "../../hooks/useSealXNavigate"
import { useRequestContext } from "@src/hooks/useRequestContextHook"
import { usePinInputMode } from "../../utils/pinInputMode"
import { useSuccessStore, useErrorStore } from "@src/core/state"
import Button from "@src/components/button"
import Shield from '@assets/svg/address-card.svg?react'
import './styles.css'

/**
 * Security upgrade screen (P1-9).
 *
 * Why this exists: the pepper that protects the stored key moved from a single publicly-known
 * build constant to a per-install random value. Records created before the change still live under
 * the legacy pepper's id; `migrateSessionKey` rewrites them under the install pepper and tombstones
 * the old row. That migration needs the raw PIN (the SW only ever sees hashed material), so it can
 * only run here, where the user re-enters it — the same pattern as reset-pin/export/import.
 *
 * Posture: purely advisory. Declining ("Later") leaves the wallet fully usable (dual-material
 * unlock), and the prompt stops after MAX_PROMPTS (badge only). Nothing here blocks signing.
 */
export const SecurityUpgrade = () => {
    const navigate = useSealXNavigate()
    const [pin, setPin] = useState('')
    const [busy, setBusy] = useState(false)
    const { request } = useRequestContext()
    const { clickToType, clickToTypeKey } = usePinInputMode(request)
    const setSuccess = useSuccessStore.use.setSuccess()
    const setError = useErrorStore.use.setError()

    const runUpgrade = useCallback(async () => {
        if (pin.length < 6 || busy) return
        setBusy(true)
        try {
            const outcome = await migrateSessionKey(pin)
            if (outcome === 'migrated' || outcome === 'current') {
                setSuccess('Security upgrade complete. Re-export your backup to refresh it.')
                // Land on the export screen with an upgrade banner rather than duplicating the
                // backup flow here.
                navigate('/key-export', { replace: true, state: { reason: 'protection-upgrade' } })
                return
            }
            setError('Upgrade failed — your wallet still works normally. Try again later.')
        } finally {
            setPin('')
            setBusy(false)
        }
    }, [pin, busy, setSuccess, setError, navigate])

    const onLater = useCallback(() => {
        // The prompt count is already recorded by Home before routing here; do not double count.
        navigate(-1)
    }, [navigate])

    return <div className="security-upgrade-page">
        <section className="security-upgrade-card">
            <div className="security-upgrade-header">
                <div className="security-upgrade-icon"><Shield /></div>
                <div className="security-upgrade-heading">
                    <h1>Security Upgrade</h1>
                    <p>Protect your key with a device-specific secret</p>
                </div>
            </div>
            <p className="security-upgrade-note">
                Your key was stored under a shared secret that shipped with older versions. Upgrading
                re-protects it with a unique value generated just for this installation. Your address
                and funds are unaffected — enter your PIN to confirm.
            </p>
            <div className="security-upgrade-pin">
                <Password
                    password={pin}
                    className='w-full security-upgrade-password'
                    onChange={setPin}
                    autoFocus
                    clickToType={clickToType}
                    clickToTypeKey={clickToTypeKey}
                />
            </div>
        </section>
        <div className="security-upgrade-actions">
            <Button variant="secondary" onClick={onLater} disabled={busy}>Later</Button>
            <Button
                variant="primary"
                onClick={runUpgrade}
                loading={busy}
                disabled={pin.length < 6}
            >
                Upgrade
            </Button>
        </div>
    </div>
}

export default SecurityUpgrade
