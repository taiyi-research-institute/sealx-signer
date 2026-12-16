export declare const PAGE_PUBLIC_TOPICS: readonly string[];
export declare const isPagePublicTopic: (topic: string) => boolean;
export declare const isTopicAllowed: (
    topic: string,
    req: { header?: { senderOrigin?: string; tabId?: number } | null } | null | undefined,
) => boolean;
