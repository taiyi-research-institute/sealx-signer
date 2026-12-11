import { useCallback, useEffect, useRef, useState } from "react"
import { useGlobalContext } from "@src/hooks/useGlobalContext"
import AddressCardIcon from '@assets/svg/address-card.svg?react'
import { useRequestContext } from "@src/hooks/useRequestContextHook"
import { useSessionStore } from '@src/core/state';
import { bindKey, closeWindow } from "@src/core/background"
import messager from "@src/core/messager"
// panel-identity is plain ESM shipped without a .d.ts (same TS7016 baseline as the
// login page and RequestContextProvider importers); suppression is scoped to this line.
// @ts-expect-error -- no declaration file for the plain-JS provider module
import { resolveBindIdentity } from "@src/providers/panel-identity"
import Button from "@src/components/button"

const BIND_OVERLAY_DISMISS_MS = 800;

// The background BIND_PK handler returns a SigningFailure object (not an account)
// when its session/auth guard fails; this page must turn that into an error reply.
type BindFailure = { error?: string; errorCode?: string };

const BindOverlay = () => (
    <div className='fixed inset-0 bg-[#101820]/82 flex items-center justify-center z-50' role="alert" aria-busy="true" aria-live="polite">
        <div className="flex flex-col items-center rounded-[16px] bg-white px-6 py-5 shadow-[var(--sx-shadow-raised)]">
            <div className="animate-spin rounded-full h-12 w-12 border-[3px] border-[var(--sx-brand)]/30 border-t-[var(--sx-brand)] mb-4"></div>
            <div className="text-[var(--sx-text)] text-[1rem] font-[800]">Linking...</div>
        </div>
    </div>
)

export const BindPubKey = () => {
    const { address } = useGlobalContext()
    const { request } = useRequestContext()
    const [signing, setSigning] = useState(false)
    const dismissTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    // Guard so every code path replies to the SDK exactly once.
    const repliedRef = useRef(false)

    useEffect(() => {
        return () => {
            if (dismissTimeoutRef.current) {
                clearTimeout(dismissTimeoutRef.current)
            }
        }
    }, [])

    const clearDismissTimeout = useCallback(() => {
        if (dismissTimeoutRef.current) {
            clearTimeout(dismissTimeoutRef.current)
            dismissTimeoutRef.current = null
        }
    }, [])

    const replySuccess = useCallback((pk: string) => {
        if (repliedRef.current) return
        repliedRef.current = true
        messager.reply(pk, request)
    }, [request])

    const replyFailure = useCallback((error: unknown) => {
        if (repliedRef.current) return
        repliedRef.current = true
        messager.replyError(error, request)
    }, [request])

    const onSubmit = useCallback(async () => {
        // Resolve identity from payload → header → session. After a cached-request
        // restore the header is often empty, so a bare request.header read would
        // wrongly report "Connection lose".
        const session = useSessionStore.getState().session
        const { userId, host } = resolveBindIdentity(request, session)
        if (!userId || !host) {
            setSigning(false)
            replyFailure(new Error('Account identity missing'))
            return
        }
        setSigning(true)
        let succeeded = false
        try {
            const result = await bindKey(userId, host, address) as unknown as string | BindFailure | null
            if (session) messager.session = session
            const failure = result as BindFailure | null | undefined
            // A guard failure comes back as { signature:'', address:'', error, errorCode }
            // on a normal (non-rejected) reply, so inspect the result explicitly.
            if (!result || (failure && typeof failure.errorCode === 'string')) {
                replyFailure(new Error(failure?.error || failure?.errorCode || 'Binding failed'))
                return
            }
            replySuccess(address)
            succeeded = true
        } catch (e) {
            replyFailure(e)
        } finally {
            if (succeeded) {
                // Keep the overlay up briefly, then close the panel.
                dismissTimeoutRef.current = setTimeout(() => {
                    dismissTimeoutRef.current = null
                    setSigning(false)
                    closeWindow()
                }, BIND_OVERLAY_DISMISS_MS)
            } else {
                // Error path: clear the overlay and any dangling timer; reply already sent.
                clearDismissTimeout()
                setSigning(false)
            }
        }
    }, [address, request, replySuccess, replyFailure, clearDismissTimeout])

    const onCancel = useCallback(() => {
        // Reject the SDK's bindSealx immediately instead of leaving it hanging.
        replyFailure(new Error('cancelled'))
        closeWindow()
    }, [replyFailure])

    return (
        <div className='key-manage-page'>
            <section className='key-manage-card'>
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
                    <Button variant='secondary' onClick={onCancel}>
                        Cancel
                    </Button>
                    <Button variant='primary' onClick={onSubmit} disabled={signing} loading={signing}>
                        {signing ? 'Linking...' : 'Link Now'}
                    </Button>
                </div>
            </section>

            {signing && <BindOverlay />}
        </div>
    );
}
