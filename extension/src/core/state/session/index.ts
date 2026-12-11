// If using TypeScript, add this for Chrome types:
/// <reference types="chrome"/>
import { sessionKey } from '@src/core/utils/helper';
import { type SealxSession } from 'sealx-core';
import { createStore } from '../internal/createStore';
import { withSelectors } from '../internal/withSelectors';
import { clearAuthSecret } from '@src/entries/popup/state/auth-secret';

// import { now } from 'lodash';

// export const sessionStore = () => {
//     return localStorageWrapper('sealx', 'session')
// }

// export const getSession = async (host: string = '', userId: string = '') => {
//     const key = sessionKey(host, userId)
//     return await sessionStore().getItem(key) as SealxSession
// }

// export const logout = async (host: string = '', userId: string = '') => {
//     const key = sessionKey(host, userId)
//     return await sessionStore().removeItem(key)
// }

export interface SessionState {
    host: string,
    userId: string
    sessionMap: Record<string, SealxSession>
    setHost: (host: string) => void
    setUserId: (userId: string) => void
    setSession: (session: SealxSession | null) => void
    session: SealxSession | null
    logout: () => void
    isSessionConsistent: () => boolean
    clearAllSession: () => void
}

// Removes any authSecret field from a session object so it can never be persisted.
const stripSession = (s: SealxSession | null): SealxSession | null => {
    if (!s) return s
    const copy: SealxSession & { authSecret?: string } = { ...s }
    delete copy.authSecret
    return copy
}

export const sessionStore = createStore<SessionState>((set, get) => ({
    host: '',
    userId: '',
    sessionMap: {},
    session: null,
    setHost: (host: string) => {
        const state = get()
        const userId = state.userId  // Preserve current userId instead of resetting to ''
        const key = sessionKey(host, userId)
        const session = state.sessionMap[key]
        set({ host, session })
    },
    setUserId: (userId: string) => {
        const state = get()
        const host = state.host
        const key = sessionKey(host, userId)
        const session = state.sessionMap[key]
        set({ userId, session })
    },
    setSession: (session: SealxSession | null) => {
        const state = get()
        if (session) {
            // When setting a valid session, always use the session's host and userId
            // to ensure consistency between the session data and the state
            const host = session.host ?? state.host
            const userId = session.userId ?? state.userId
            const key = sessionKey(host, userId)

            // Update sessionMap
            state.sessionMap[key] = session

            // Update state with session's host/userId to maintain consistency
            set({ host, userId, session })
        } else {
            // When clearing session, use current state's host/userId
            const host = state.host
            const userId = state.userId
            const key = sessionKey(host, userId)

            // Remove from sessionMap
            const session = state.sessionMap[key]
            if (session && session.expire < Date.now() - 5000) delete state.sessionMap[key]
            // Clear session but keep host/userId
            set({ session: null })
        }
    },
    logout: () => {
        const state = get()
        const host = state.host ?? ''
        const userId = state.userId ?? ''
        const key = sessionKey(host, userId)
        delete state.sessionMap[key]
        set({ ...state, session: null })
        // Drop the in-memory auth secret too so a logged-out panel never signs.
        clearAuthSecret()
    },
    isSessionConsistent: () => {
        const state = get()
        // If no session, it's consistent (nothing to validate)
        if (!state.session) return true

        // Check if session's host and userId match the current state
        const sessionMatchesState =
            state.session.host === state.host &&
            state.session.userId === state.userId

        return sessionMatchesState
    },
    clearAllSession: () => {
        // Clear all sessions from sessionMap and reset current session
        set({ sessionMap: {}, session: null })
    }
}), {
    persist: {
        name: 'session',
        // Defense-in-depth: persist a STRICT whitelist of data fields only. stripSession()
        // removes any authSecret field from a session object so it can never reach
        // chrome.storage.local (disk). Actions are re-provided by this initializer on
        // rehydrate (zustand merges persisted data over the initializer output).
        partialize: (state) => ({
            host: state.host,
            userId: state.userId,
            session: stripSession(state.session),
            sessionMap: Object.fromEntries(
                Object.entries(state.sessionMap).map(([k, v]) => [k, stripSession(v)]),
            ),
        } as SessionState), // cast: only data fields are persisted; actions come from the initializer on rehydrate
    },
})

export const useSessionStore = withSelectors(sessionStore)
