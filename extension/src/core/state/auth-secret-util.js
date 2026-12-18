// Pure helper: split a LOGIN reply into a secret-free session and the auth secret.
// Used at the login() source so every caller receives a session with no authSecret,
// while the secret is handed off separately to the in-memory holder.
/**
 * @param {any} session
 * @returns {{ session: any, authSecret: string | null }}
 */
export const stripAuthSecret = (session) => {
    if (!session || typeof session !== 'object') return { session, authSecret: null };
    const { authSecret, ...rest } = session;
    return { session: rest, authSecret: authSecret ?? null };
};
