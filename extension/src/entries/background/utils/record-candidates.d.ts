/** Minimal structural view of a private-key row (models.PrivateKeyStoreRecord satisfies it). */
export interface PkRecordLike {
    id?: string;
    retired?: boolean;
    pepperKind?: 'public-legacy' | 'install' | string;
}

export interface PkCandidate {
    /** SHA256(material) — the storage id */
    id: string;
    /** pin material (never the raw PIN) */
    material: string;
    kind: 'install' | 'public-legacy';
}

export interface PkResolution<R> {
    record: R;
    /** the material that MATCHED — decrypt with this one */
    material: string;
    /** the pepper that produced `material` — stamp rewrites with this one */
    kind: 'install' | 'public-legacy';
}

/** Row getter injected by the storage layer. */
export type GetPkRow<R> = (id: string) => Promise<R | null | undefined> | R | null | undefined;

/** Install-pepper candidate first, then legacy; blanks and duplicate ids collapse. */
export declare function buildPkCandidates(
    currentMaterial?: string,
    legacyMaterial?: string,
): PkCandidate[];

/** First candidate whose row exists and is not retired. */
export declare function pickLivePkRecord<R extends PkRecordLike = PkRecordLike>(
    candidates: PkCandidate[],
    getRow: GetPkRow<R>,
): Promise<PkResolution<R> | null>;

/** buildPkCandidates + pickLivePkRecord. Throws 'Invalid parameters' on a missing current material. */
export declare function resolvePkRecord<R extends PkRecordLike = PkRecordLike>(
    currentMaterial: string,
    legacyMaterial: string | undefined,
    getRow: GetPkRow<R>,
): Promise<PkResolution<R> | null>;

/** Unstamped rows count as legacy (that is what pre-rotation records look like). */
export declare function rowIsLegacy(record: PkRecordLike | null | undefined): boolean;

/** True when ANY live (non-retired) row is still on the public pepper. */
export declare function liveRowsOnLegacyPepper(
    rows: ReadonlyArray<PkRecordLike | null | undefined> | null | undefined,
): boolean;
