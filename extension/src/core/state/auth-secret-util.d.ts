export interface StripAuthSecretResult<S> {
    /** The session with `authSecret` removed (unchanged object identity when absent). */
    session: S;
    /** The extracted secret, or null when the input carried none. */
    authSecret: string | null;
}

export declare const stripAuthSecret: <S extends object>(session: S) => StripAuthSecretResult<S>;
