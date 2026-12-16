import { useEffect, useState } from "react"
import { useGlobalContext } from "@src/hooks/useGlobalContext"
import { useSealXNavigate } from "../../hooks/useSealXNavigate"
import { getSecurityStatus } from "@src/core/background"
import AddressCardIcon from '@assets/svg/address-card.svg?react'
import Button from "@src/components/button"
import './styles.css'

export const KeyManage = () => {
    const navigate = useSealXNavigate()
    const { address } = useGlobalContext()
    // Persistent, non-blocking entry points (badge tail of the soft-capped prompts): once Home stops
    // interrupting after MAX_PROMPTS, Key Management keeps offering the action. Never blocks signing.
    const [status, setStatus] = useState<{
        needsUpgrade: boolean; upgradeBadge: boolean; needsReexport: boolean; reexportBadge: boolean;
        needsPinChange: boolean; pinBadge: boolean;
    } | null>(null)
    useEffect(() => {
        let alive = true
        getSecurityStatus()
            .then(s => { if (alive) setStatus(s) })
            .catch(() => {})
        return () => { alive = false }
    }, [])
    const needsUpgrade = !!status && (status.needsUpgrade || status.upgradeBadge)
    const needsBackup = !!status && (status.needsReexport || status.reexportBadge)
    const needsPinChange = !!status && (status.needsPinChange || status.pinBadge)
    return <div className="key-manage-page">
        <section className="key-manage-card">
            <div className="key-manage-header">
                <div>
                    <h1>Key Mgmt</h1>
                    <p>Local key ready</p>
                </div>
                <span className="key-status-dot" aria-hidden="true"></span>
            </div>

            {needsUpgrade && (
                <div
                    role="status"
                    className='key-upgrade-banner'
                    onClick={() => navigate('/security-upgrade')}
                >
                    <span>Security upgrade available — protect your key with a device-specific secret.</span>
                    <strong>Review ›</strong>
                </div>
            )}

            {needsBackup && (
                <div
                    role="status"
                    className='key-upgrade-banner'
                    onClick={() => navigate('/key-export')}
                >
                    <span>Your backup predates this key's protection — export a fresh copy and store it offline.</span>
                    <strong>Export ›</strong>
                </div>
            )}

            {needsPinChange && (
                <div
                    role="status"
                    className='key-upgrade-banner'
                    onClick={() => navigate('/reset-pin', { state: { reason: 'weak-pin' } })}
                >
                    <span>Your PIN is easy to guess — changing it makes the wallet much harder to brute-force.</span>
                    <strong>Change PIN ›</strong>
                </div>
            )}

            <div className='key-pubkey-block'>
                <div className='key-pubkey-label'>
                    <AddressCardIcon></AddressCardIcon>
                    <span>Pubkey</span>
                </div>
                <div className='key-pubkey-value'>
                    {address || 'Not initialized'}
                </div>
            </div>

            <div className='key-action-grid'>
                <Button
                    variant="primary"
                    onClick={() => navigate('/key-export')}
                >
                    Export
                </Button>
                <Button
                    variant="secondary"
                    onClick={() => navigate('/key-import')}
                >
                    Import
                </Button>
            </div>
        </section>
    </div>
}
