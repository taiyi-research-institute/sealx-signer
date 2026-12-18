// Hardened HTML policy for markup the SIGNING SITE supplies.
//
// WHY THIS EXISTS
// `signContent.layout.template` is a site-supplied HTML string (see
// packages/sealx-core/src/utils/eip712-helper.ts:parseSignContent — its "salt" check only
// recomputes a digest of the attacker's own inputs, so it authenticates nothing). It reaches the
// panel DOM through task-render.tsx. Rendering hostile markup inside the PANEL document matters
// because that document can read the `_auth` secret from chrome.storage.session and passes
// isPanelOrigin for every sensitive handler.
//
// The extension's CSP (`script-src 'self'`) already stops injected <script>/on* handlers from
// EXECUTING. What CSP cannot stop is everything else hostile markup can do inside our privileged
// document: cover the real figures with an overlay (UI redressing), hide the true amount, draw
// fake links/forms, or make subresource requests. So the policy here is:
//
//   visible content + cosmetic styling only — no script-capable, navigable, or
//   position-capable construct survives.
//
// Deliberately dropped from the site's markup:
//   * URI attributes in general; the ONE exception is <img src>, restricted to absolute https,
//     no SVG (script-bearing vectors), size-clamped, and stripped from every other element
//   * <style> and <link> (document-wide CSS is the overlay vector; inline cosmetic style stays)
//   * svg/mathml/template/iframe/object/embed/form/input/button/a and all interactive elements
//   * content of forbidden elements (KEEP_CONTENT:false) rather than leaking it unstyled
//   * inline CSS properties that can take an element out of flow or cover another one
import DOMPurify from 'dompurify';

/** Upper bound for a site-supplied icon/token image, in CSS pixels. */
export const MAX_ICON_DIMENSION = 96;

/** Ceiling on the alt text we mirror back into the panel (it is attacker prose). */
export const MAX_ALT_LENGTH = 120;

/** Real tag allowlist: text, layout, and one media element (img) under the policy below. */
export const ALLOWED_TAGS = Object.freeze([
    'div', 'span', 'p', 'br', 'hr', 'wbr',
    'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'small', 'big',
    'sub', 'sup', 'mark', 'ins', 'del', 'abbr', 'cite', 'code', 'kbd', 'samp', 'var',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'col', 'caption',
    'section', 'article', 'header', 'footer', 'main', 'aside', 'nav',
    'figure', 'figcaption', 'blockquote', 'pre',
    'label', 'output', 'time', 'data', 'legend', 'summary', 'details',
    // Token/chain icons are real content, so img is allowed — but its src is validated by the
    // hook below (absolute https, no SVG, clamped size), and stripped from all other elements.
    'img',
]);

/**
 * Attribute allowlist: no href/action/formaction/srcdoc/poster/xlink:href, no event handlers,
 * and no `id` (see config note). `src`/`alt` exist solely for <img>; the hook removes `src` from
 * any other element and rejects non-conforming image URLs.
 *
 * `class` is deliberately NOT allowed. Site markup is injected into the PANEL's document, which
 * ships its own utility CSS (the built main-*.css contains `.fixed{position:fixed}` and `.z-50`),
 * so an allow-listed `class` would let hostile markup reference the panel's own utilities and bind
 * a `position:fixed` full-viewport overlay WITHOUT setting any inline position — the one construct
 * this policy exists to prevent. Inline `style` remains (cosmetic only, filtered below).
 */
export const ALLOWED_ATTR = Object.freeze([
    'style', 'title', 'dir', 'lang',
    'colspan', 'rowspan', 'headers', 'scope', 'align', 'valign', 'width', 'height',
    'datetime', 'summary', 'abbr', 'start', 'reversed', 'nowrap', 'border', 'cellpadding', 'cellspacing',
    'src', 'alt',
]);

/**
 * DOMPurify config for site-supplied markup.
 * `id` is NOT allowed: duplicated/attacker-chosen ids can hijack the panel's own element-locate
 * lookups (document.getElementById) and label/aria targeting.
 * `data-*` stays allowed (ALLOW_DATA_ATTR) because the field-locate feature reads data-key.
 */
export const PANEL_SANITIZE_CONFIG = Object.freeze({
    ALLOWED_TAGS: [...ALLOWED_TAGS],
    ALLOWED_ATTR: [...ALLOWED_ATTR],
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: true,
    // Drop the subtree of forbidden elements instead of reparenting their text into the panel:
    // hidden-but-present content is exactly the deception payload.
    KEEP_CONTENT: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    // Baseline URI gate for every URI attribute we accept (today: img@src only). The
    // authoritative checks — absolute https, no SVG, no credentials, size clamp — run in the
    // attribute hook, because this regexp cannot express path/shape rules.
    ALLOWED_URI_REGEXP: /^https:/i,
});

// ---- trusted bundled templates ----
//
// task-render.tsx has TWO markup sinks, and only ONE is attacker-reachable:
//   * DefaultTemplateRender renders `layoutRender(bundledTemplate, context)` in the sandbox
//     (sandbox/App.tsx: `type === 'render'`) — the template is our own build-time string, the
//     values are the site's. It needs `class` (the whole layout is class-based) and `svg` (the
//     clock/check/vault icons), so the site allowlist above would flatten it into unstyled text.
//   * OutsideTemplateRender renders `parseSignContent(signContent).render` — derived from the
//     site's OWN `signContent.layout.template` (packages/sealx-core/src/utils/eip712-helper.ts:138).
//     That is the attacker-controlled sink and keeps the strict site policy, unchanged.
//
// The relaxed allowlist below is therefore FOR OUR OWN TEMPLATES ONLY. The build-time template
// string supplies the ENTIRE structure — element names, `class` names, `id`s, `xlink:href`s and all
// — while the site's values are interpolated as escaped TEXT (lodash `<%= %>`, see
// task/task-render.tsx + sandbox/App.tsx), so no attacker markup reaches this path. `class`/`id`
// are safe HERE (the overlay construct the strict policy denies — `class="fixed"` on ATTACKER
// markup — cannot arise, because attacker markup never reaches this config). The SVG sub-language
// (shapes + `id`/`xlink:href`/`mask`/`pattern` fragment refs) is needed to keep the icons from being
// flattened, and it too is fixed by the template, not by site data. Event handlers, `<script>`,
// `<a>` and `<form>` stay banned on both configs (they are not in these lists).
export const TEMPLATE_ALLOWED_TAGS = Object.freeze([
    ...ALLOWED_TAGS,
    'svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse',
    'defs', 'title', 'symbol', 'use', 'mask', 'pattern', 'image',
    'clipPath', 'linearGradient', 'radialGradient', 'stop',
]);
export const TEMPLATE_ALLOWED_ATTR = Object.freeze([
    ...ALLOWED_ATTR,
    'class', 'id',
    'xmlns', 'xmlns:xlink', 'xlink:href', 'href', 'viewBox', 'viewbox', 'preserveAspectRatio',
    'fill', 'fill-rule', 'fill-opacity', 'clip-rule', 'stroke', 'stroke-width', 'stroke-linecap',
    'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'stroke-miterlimit',
    'opacity', 'transform', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'rx', 'ry', 'cx', 'cy', 'r',
    'points', 'width', 'height', 'mask', 'clip-path',
    'gradientUnits', 'gradientTransform', 'patternUnits', 'patternContentUnits', 'patternTransform',
    'offset', 'stop-color', 'stop-opacity',
]);

/**
 * DOMPurify config for markup built from OUR OWN bundled templates.
 * `class`/`id`/`svg` are allowed (they are the templates' layout and icons); the two safety teeth
 * that DO survive are (1) no event handlers and no script-capable element (neither list contains
 * them) and (2) KEEP_CONTENT off. Inline `style` is still filtered by the shared cosmetic hook.
 *
 * No ALLOWED_URI_REGEXP override here: the SVG references are SAME-DOCUMENT fragments
 * (`fill="url(#mask)"`, `xlink:href="#id"`) and an https-only gate would strip them. These URIs are
 * build-time template constants, never attacker input, so DOMPurify's default scheme gate suffices.
 */
export const TEMPLATE_SANITIZE_CONFIG = Object.freeze({
    ALLOWED_TAGS: [...TEMPLATE_ALLOWED_TAGS],
    ALLOWED_ATTR: [...TEMPLATE_ALLOWED_ATTR],
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: true,
    KEEP_CONTENT: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
});

/**
 * Inline CSS properties a site may use. Cosmetic only: nothing that can remove an element from
 * flow (position/inset/z-index/transform/float), hide content (display/visibility/opacity),
 * clip it (clip/clip-path/mask/filter), or resize it beyond its own box in a way that covers
 * the panel. Unknown/prefixed properties (-webkit-*, -moz-*) are dropped by not being listed.
 */
export const ALLOWED_STYLE_PROPS = Object.freeze(new Set([
    'color', 'background', 'background-color',
    'font', 'font-family', 'font-size', 'font-style', 'font-variant', 'font-weight',
    'line-height', 'letter-spacing', 'word-spacing',
    'text-align', 'text-align-last', 'text-decoration', 'text-decoration-color',
    'text-decoration-line', 'text-decoration-style', 'text-indent', 'text-shadow',
    'text-transform', 'text-overflow', 'vertical-align', 'white-space', 'word-break',
    'overflow-wrap', 'hyphens', 'direction', 'unicode-bidi',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
    'border-color', 'border-style', 'border-width', 'border-radius',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
    'border-collapse', 'border-spacing',
    'list-style', 'list-style-type', 'list-style-position', 'caption-side', 'empty-cells',
    'table-layout', 'box-sizing',
    // Sizing is allowed: without position/inset/z-index a sized element still cannot be lifted
    // out of flow to cover the panel's own rows or the confirm controls.
    'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
]));

/** Substrings that make a CSS value unsafe regardless of which property it is on. */
const FORBIDDEN_CSS_TOKENS = ['url(', 'expression', '@import', '@media', 'javascript:', 'behavior', '-moz-binding'];

/**
 * Filter one inline `style` attribute down to the cosmetic allowlist.
 * Pure + exported so it is unit-testable without a DOM (node has no window for DOMPurify).
 * @param {unknown} styleValue
 * @returns {string} sanitized declaration list ('' when nothing survives)
 */
export const sanitizeInlineStyle = (styleValue) => {
    if (typeof styleValue !== 'string' || styleValue === '') return '';
    const kept = [];
    for (const declaration of styleValue.split(';')) {
        const separator = declaration.indexOf(':');
        if (separator === -1) continue; // not a declaration (incl. stray braces)
        const property = declaration.slice(0, separator).trim().toLowerCase();
        const value = declaration.slice(separator + 1).trim();
        if (!property || !value) continue;
        if (!ALLOWED_STYLE_PROPS.has(property)) continue;
        const lowerValue = value.toLowerCase();
        if (FORBIDDEN_CSS_TOKENS.some((token) => lowerValue.includes(token))) continue;
        // A backslash can CSS-escape a forbidden token past the check above: `\75 rl(...)` decodes to
        // `url(...)` at parse time but contains no literal `url(`. Site markup has no legitimate need
        // for CSS escapes, so any backslash disqualifies the declaration outright (also blocks
        // `@me\64 ia`, `exp\72 ession`, and the like).
        if (value.includes('\\')) continue;
        // `!important` lets site CSS outvote the panel's own stylesheet — drop it.
        if (lowerValue.includes('!important')) continue;
        // Comments can smuggle tokens past naive parsers.
        if (value.includes('/*') || value.includes('*/')) continue;
        kept.push(`${property}: ${value}`);
    }
    return kept.join('; ');
};

/** SVG (and SVGZ) can carry script; an <img src=*.svg> renders it without executing, but it is
 *  the classic mXSS/polyglot shape, so image sources are refused on path suffix. */
const SVG_PATH_PATTERN = /\.(svg|svgz)([?#].*)?$/i;

/**
 * The <img> policy, as a pure function so it is unit-testable without a DOM.
 * Accepts only an absolute https URL to a non-SVG resource, clamps the declared box, and bounds
 * alt text. Returns null when the image must not render (callers then drop src entirely).
 * @param {{src?: unknown, width?: unknown, height?: unknown, alt?: unknown}} raw
 * @returns {{src: string, width?: string, height?: string, alt?: string} | null}
 */
export const sanitizeImageAttrs = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const src = typeof raw.src === 'string' ? raw.src.trim() : '';
    // Absolute https only. This deliberately rejects `//host/x.png` (protocol-relative),
    // `http:`, `data:` (exfil + unbounded payload), relative paths and every scheme URL.
    if (!/^https:\/\//i.test(src)) return null;
    let url;
    try {
        url = new URL(src);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    // Credentials in the image URL are a spoofing/leak channel (and hide the real authority).
    if (url.username !== '' || url.password !== '') return null;
    if (SVG_PATH_PATTERN.test(url.pathname)) return null;

    const clamp = (value) => {
        const n = Number.parseInt(String(value ?? ''), 10);
        if (!Number.isFinite(n) || n <= 0) return '';
        return String(Math.min(n, MAX_ICON_DIMENSION));
    };

    const clean = { src: url.toString() };
    const width = clamp(raw.width);
    const height = clamp(raw.height);
    if (width) clean.width = width;
    if (height) clean.height = height;
    if (typeof raw.alt === 'string' && raw.alt !== '') clean.alt = raw.alt.slice(0, MAX_ALT_LENGTH);
    return clean;
};

let hooksInstalled = false;

/**
 * Install the attribute hooks once.
 * - style: DOMPurify's CSS filter removes script vectors but intentionally permits layout
 *   properties, so the cosmetic allowlist is enforced here.
 * - img: ALLOWED_URI_REGEXP can only express a scheme gate, so the authoritative shape checks
 *   (absolute https, no SVG, no credentials, size clamp) run here; any `src` on a non-img node
 *   is dropped so the exception cannot spread.
 * @param {typeof DOMPurify} purify
 */
const installHooks = (purify) => {
    if (hooksInstalled) return;
    purify.addHook('afterSanitizeAttributes', (node) => {
        if (!node || typeof node.getAttribute !== 'function') return;

        const tagName = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
        if (tagName === 'IMG') {
            const clean = sanitizeImageAttrs({
                src: node.getAttribute('src'),
                width: node.getAttribute('width'),
                height: node.getAttribute('height'),
                alt: node.getAttribute('alt'),
            });
            // Images take no inline style: width/height are allowed style properties and would
            // let a site blow an icon over the rows it is supposed to describe.
            if (typeof node.removeAttribute === 'function') node.removeAttribute('style');
            if (clean) {
                node.setAttribute('src', clean.src);
                if (clean.width) node.setAttribute('width', clean.width);
                if (clean.height) node.setAttribute('height', clean.height);
                if (clean.alt) node.setAttribute('alt', clean.alt);
            } else {
                // Empty src renders nothing and requests nothing; the surrounding layout text
                // survives, so a rejected icon degrades visibly rather than silently.
                if (typeof node.removeAttribute === 'function') {
                    node.removeAttribute('src');
                    node.removeAttribute('srcset');
                    node.removeAttribute('width');
                    node.removeAttribute('height');
                }
            }
        } else if (typeof node.removeAttribute === 'function' && node.getAttribute('src') !== null) {
            node.removeAttribute('src');
        }

        const style = node.getAttribute('style');
        if (style === null) return;
        const clean = sanitizeInlineStyle(style);
        if (clean) node.setAttribute('style', clean);
        else node.removeAttribute('style');
    });
    hooksInstalled = true;
};

/**
 * Sanitize site-supplied markup for insertion into the panel document.
 * @param {unknown} html
 * @returns {string} markup safe for dangerouslySetInnerHTML under the policy above
 */
export const sanitizePanelHtml = (html) => {
    if (typeof html !== 'string' || html === '') return '';
    installHooks(DOMPurify);
    return DOMPurify.sanitize(html, PANEL_SANITIZE_CONFIG);
};

/**
 * Sanitize markup produced from OUR OWN bundled templates (their class-based layout and <svg> icons
 * must survive; see the "trusted bundled templates" note above). Use this ONLY for the
 * DefaultTemplateRender path, whose template string is a build-time constant. Site-derived markup
 * goes through {@link sanitizePanelHtml} instead.
 * @param {unknown} html
 * @returns {string}
 */
export const sanitizeTemplateHtml = (html) => {
    if (typeof html !== 'string' || html === '') return '';
    installHooks(DOMPurify);
    return DOMPurify.sanitize(html, TEMPLATE_SANITIZE_CONFIG);
};
