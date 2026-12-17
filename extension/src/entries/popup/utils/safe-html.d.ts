export declare const ALLOWED_TAGS: readonly string[];
export declare const ALLOWED_ATTR: readonly string[];
export declare const PANEL_SANITIZE_CONFIG: Readonly<Record<string, unknown>>;
export declare const TEMPLATE_ALLOWED_TAGS: readonly string[];
export declare const TEMPLATE_ALLOWED_ATTR: readonly string[];
export declare const TEMPLATE_SANITIZE_CONFIG: Readonly<Record<string, unknown>>;
export declare const ALLOWED_STYLE_PROPS: ReadonlySet<string>;
export declare const MAX_ICON_DIMENSION: number;
export declare const MAX_ALT_LENGTH: number;

export interface SanitizedImage {
    src: string;
    width?: string;
    height?: string;
    alt?: string;
}

/** Cosmetic-only filter for a single inline `style` attribute ('' when nothing survives). */
export declare const sanitizeInlineStyle: (styleValue: unknown) => string;
/** Absolute-https, non-SVG, size-clamped <img> policy; null means "must not render". */
export declare const sanitizeImageAttrs: (raw: unknown) => SanitizedImage | null;
/** Site-supplied markup -> markup safe to inject into the panel document. */
export declare const sanitizePanelHtml: (html: unknown) => string;
/** Markup from OUR OWN bundled templates (class + svg allowed) -> safe to inject. */
export declare const sanitizeTemplateHtml: (html: unknown) => string;
