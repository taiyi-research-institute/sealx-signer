export declare const isPanelOrigin: (req: { header?: { senderOrigin?: string; tabId?: number } | null } | null | undefined) => boolean;
export declare const isPanelSender: (sender: { origin?: string; url?: string } | null | undefined) => boolean;
