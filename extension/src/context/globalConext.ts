import React, { createContext } from 'react';

export interface IframeResponse {
    type: string
    // `output` is polymorphic — a rendered HTML string for `render`, a parsed layout
    // object for `parseContent` — so it stays `any` (as the loose `Record<string, unknown>`
    // index signature did before).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    output: any
    error?: string
    messageId?: string
}

export type GlobalContextType = {
    lockTime: number
    attempt: number
    tab: chrome.tabs.Tab
    maxAttempt: number
    maxLockTime: number
    address: string
    setTab: React.Dispatch<React.SetStateAction<chrome.tabs.Tab>>
    setLockTime: React.Dispatch<React.SetStateAction<number>>
    setAttempt: React.Dispatch<React.SetStateAction<number>>
    setAddress: React.Dispatch<React.SetStateAction<string>>
    refreshAddress: () => Promise<void>
    sendToIframe: (message: Record<string, unknown>) => Promise<IframeResponse>
};

export const GlobalContext = createContext<GlobalContextType>({} as GlobalContextType);
