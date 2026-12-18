import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    sanitizeInlineStyle,
    sanitizeImageAttrs,
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_STYLE_PROPS,
    PANEL_SANITIZE_CONFIG,
    TEMPLATE_ALLOWED_TAGS,
    TEMPLATE_ALLOWED_ATTR,
    TEMPLATE_SANITIZE_CONFIG,
    MAX_ICON_DIMENSION,
    MAX_ALT_LENGTH,
} from '../src/entries/popup/utils/safe-html.js';

const TASK_RENDER = readFileSync(
    new URL('../src/entries/popup/components/task/task-render.tsx', import.meta.url),
    'utf8',
);
const SANDBOX_APP = readFileSync(
    new URL('../src/entries/sandbox/App.tsx', import.meta.url),
    'utf8',
);
const CONTENT_INDEX = readFileSync(
    new URL('../src/entries/content/index.tsx', import.meta.url),
    'utf8',
);
const PASSWORD_UI = readFileSync(
    new URL('../src/entries/popup/components/password/index.tsx', import.meta.url),
    'utf8',
);
const LOGIN_UI = readFileSync(
    new URL('../src/entries/popup/components/login/index.tsx', import.meta.url),
    'utf8',
);

const lower = (list) => list.map((t) => t.toLowerCase());

// ---- tag policy: visible content only, nothing script-capable or navigable ----

test('no script-capable or navigable element survives the tag allowlist', () => {
  const tags = lower(ALLOWED_TAGS);
  for (const banned of [
    'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript',
    'svg', 'math', 'foreignobject', 'template', 'slot', 'base', 'meta', 'link', 'style',
    'form', 'input', 'button', 'textarea', 'select', 'option', 'a', 'audio', 'video', 'source', 'track', 'portal',
  ]) {
    assert.equal(tags.includes(banned), false, `${banned} must never be allowed in site markup`);
  }
});

test('text and table layout elements are kept (preview must still render)', () => {
  const tags = lower(ALLOWED_TAGS);
  for (const needed of ['div', 'span', 'table', 'tr', 'td', 'th', 'b', 'strong', 'br', 'ul', 'li', 'p', 'pre']) {
    assert.ok(tags.includes(needed), `${needed} should remain renderable`);
  }
});

// ---- attribute policy: no navigation, no handlers, no ids; img@src is the audited exception ----

test('no navigation/handler/identifier attribute is allowed', () => {
  const attrs = lower(ALLOWED_ATTR);
  for (const banned of [
    'href', 'srcdoc', 'srcset', 'sandbox', 'allow', 'allowfullscreen',
    'action', 'formaction', 'data', 'poster', 'background',
    'xlink:href', 'ping', 'dynsrc', 'lowsrc', 'id', 'name', 'usemap', 'longdesc',
    'target', 'rel', 'download', 'form', 'for', 'ismap',
  ]) {
    assert.equal(attrs.includes(banned), false, `${banned} must not be allowed`);
  }
  assert.equal(attrs.some((a) => a.startsWith('on')), false, 'event handlers must not be allowed');
  // src/alt appear in the list only so <img> can render; the hook is what confines them to img.
  assert.deepEqual(attrs.filter((a) => a === 'src' || a === 'alt'), ['src', 'alt']);
});

test('the URI gate is https-only at the DOMPurify layer too', () => {
  assert.match(String(PANEL_SANITIZE_CONFIG.ALLOWED_URI_REGEXP), /https/i);
  assert.equal(PANEL_SANITIZE_CONFIG.ALLOW_UNKNOWN_PROTOCOLS, false);
});

// ---- the img exception, expressed as a pure policy (node has no DOM for DOMPurify) ----

test('accepts a plain https icon and normalizes it', () => {
  const clean = sanitizeImageAttrs({ src: 'https://cdn.example.com/tokens/eth.png' });
  assert.equal(clean.src, 'https://cdn.example.com/tokens/eth.png');
});

test('uppercase scheme is accepted (URL() normalizes it)', () => {
  assert.equal(sanitizeImageAttrs({ src: 'HTTPS://cdn.example/a.png' }).src, 'https://cdn.example/a.png');
});

test('rejects everything that is not absolute https', () => {
  for (const src of [
    'http://evil/x.png',
    '//evil/x.png',                       // protocol-relative
    'data:image/svg+xml;base64,PHN2Zz4=',
    'blob:https://evil/x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '/relative/x.png',
    'x.png',
    'https:/\\/evil/x.png',
    '',
  ]) {
    assert.equal(sanitizeImageAttrs({ src }), null, `${src} must be rejected`);
  }
});

test('rejects SVG/SVGZ sources (script-bearing / polyglot vectors)', () => {
  for (const src of [
    'https://cdn/x/token.svg',
    'https://cdn/x/token.svgz',
    'https://cdn/x/token.SVG',
    'https://cdn/x/token.svg?v=2',
    'https://cdn/x/token.svg#frag',
  ]) {
    assert.equal(sanitizeImageAttrs({ src }), null, `${src} must be rejected`);
  }
});

test('rejects credentials and hosts that do not parse', () => {
  assert.equal(sanitizeImageAttrs({ src: 'https://user:pass@evil/x.png' }), null);
  assert.equal(sanitizeImageAttrs({ src: 'https://user@evil/x.png' }), null);
  assert.equal(sanitizeImageAttrs({ src: 'https://:8080/x.png' }), null);
  assert.equal(sanitizeImageAttrs({ src: 'https://' }), null);
});

test('WHATWG normalization is preserved rather than trusted verbatim', () => {
  // `https:///x.png` parses to host `x.png` (empty-authority special case); the policy returns
  // the NORMALIZED url so what it accepts is what the browser will request.
  assert.equal(sanitizeImageAttrs({ src: 'https:///x.png' }).src, 'https://x.png/');
});

test('clamps declared dimensions to MAX_ICON_DIMENSION', () => {
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', width: 2000 }).width, String(MAX_ICON_DIMENSION));
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', width: '48' }).width, '48');
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', height: '96px' }).height, '96');
});

test('drops unusable dimensions and omits them when absent', () => {
  const bare = sanitizeImageAttrs({ src: 'https://a/x.png' });
  assert.equal('width' in bare, false);
  assert.equal('height' in bare, false);
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', width: 0 }).width, undefined);
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', width: -20 }).width, undefined);
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', width: 'abc' }).width, undefined);
});

test('bounds alt text', () => {
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', alt: 'Ether' }).alt, 'Ether');
  assert.equal(sanitizeImageAttrs({ src: 'https://a/x.png', alt: 'x'.repeat(900) }).alt.length, MAX_ALT_LENGTH);
  assert.equal('alt' in sanitizeImageAttrs({ src: 'https://a/x.png', alt: '' }), false);
});

test('rejects non-object input without throwing', () => {
  for (const raw of [undefined, null, 42, 'https://a/x.png', []]) {
    assert.equal(sanitizeImageAttrs(raw), null);
  }
});

test('style/title and table spans survive, data-* stays enabled for field locate', () => {
  const attrs = lower(ALLOWED_ATTR);
  for (const needed of ['style', 'title', 'colspan', 'rowspan']) {
    assert.ok(attrs.includes(needed), `${needed} should be kept`);
  }
  // `class` must NOT survive: the panel ships utility CSS (.fixed/.z-50), so an allow-listed class
  // would let site markup bind a position:fixed overlay without any inline position property.
  assert.ok(!attrs.includes('class'), 'class must not be allowed — it can reach the panel utilities');
  assert.equal(PANEL_SANITIZE_CONFIG.ALLOW_DATA_ATTR, true);
  // data-key is what task-render's click-to-locate reads from the layout.
  assert.match(TASK_RENDER, /data-key/);
});

test('the trusted-template allowlist is ours only: class+svg yes, overlay/script constructs no', () => {
  const tags = lower(TEMPLATE_ALLOWED_TAGS);
  // The bundled templates need their icons; the site policy still bans svg.
  assert.ok(tags.includes('svg'), 'trusted templates use svg icons');
  assert.equal(lower(ALLOWED_TAGS).includes('svg'), false, 'site markup must still never allow svg');
  for (const banned of ['script', 'iframe', 'object', 'embed', 'style', 'form', 'input', 'button', 'a']) {
    assert.equal(tags.includes(banned), false, `${banned} must not be allowed even for templates`);
  }
  const attrs = lower(TEMPLATE_ALLOWED_ATTR);
  assert.ok(attrs.includes('class'), 'trusted templates are class-based');
  assert.equal(lower(ALLOWED_ATTR).includes('class'), false, 'site markup must still never allow class');
  // The SVG icons carry ids and same-document fragment refs, so the template config allows them —
  // the site config must not (duplicated ids can hijack the panel's own getElementById lookups).
  assert.ok(attrs.includes('id'), 'trusted templates use svg ids for mask/gradient refs');
  assert.equal(lower(ALLOWED_ATTR).includes('id'), false, 'site markup must still never allow id');
  // Event handlers and script-capable URIs stay banned on BOTH configs.
  assert.equal(attrs.some((a) => a.startsWith('on')), false, 'no event handlers, even for templates');
  assert.equal(tags.includes('script'), false, 'no script tag, even for templates');
});

test('TEMPLATE_ALLOWED constant lists are immutable', () => {
  assert.throws(() => TEMPLATE_ALLOWED_TAGS.push('script'), TypeError);
  assert.throws(() => TEMPLATE_ALLOWED_ATTR.push('onclick'), TypeError);
});

test('KEEP_CONTENT is off so forbidden subtrees do not leak as unstyled text', () => {
  assert.equal(PANEL_SANITIZE_CONFIG.KEEP_CONTENT, false);
  assert.equal(PANEL_SANITIZE_CONFIG.ALLOW_UNKNOWN_PROTOCOLS, false);
  assert.equal(TEMPLATE_SANITIZE_CONFIG.KEEP_CONTENT, false);
});

test('the policy objects are immutable', () => {
  assert.throws(() => ALLOWED_TAGS.push('script'), TypeError);
  assert.throws(() => ALLOWED_ATTR.push('onclick'), TypeError);
  assert.throws(() => PANEL_SANITIZE_CONFIG.ALLOW_DATA_ATTR = false, TypeError);
});

// ---- inline style filtering: cosmetic only ----

test('keeps cosmetic declarations', () => {
  assert.equal(
    sanitizeInlineStyle('color: red; font-size: 12px; text-align:center'),
    'color: red; font-size: 12px; text-align: center',
  );
  assert.equal(sanitizeInlineStyle('padding: 4px 8px; border-radius: 3px'), 'padding: 4px 8px; border-radius: 3px');
});

test('strips everything that could cover or hide panel UI', () => {
  for (const prop of ['position', 'z-index', 'top', 'left', 'right', 'bottom', 'inset',
    'transform', 'float', 'clear', 'visibility', 'display', 'opacity', 'clip', 'clip-path', 'overflow']) {
    assert.equal(sanitizeInlineStyle(`${prop}: absolute`), '', `${prop} must be stripped`);
  }
});

test('strips subresource and legacy-execution CSS values', () => {
  assert.equal(sanitizeInlineStyle('background: url(https://evil.example/ping.png)'), '');
  assert.equal(sanitizeInlineStyle('color: red; background-image: url(data:image/png;base64,AA)'), 'color: red');
  assert.equal(sanitizeInlineStyle('width: expression(document.body.clientWidth)'), '');
  assert.equal(sanitizeInlineStyle('behavior: url(#x)'), '');
});

test('strips CSS-escape-obfuscated forbidden tokens (backslash is never legitimate site CSS)', () => {
  // `\75 rl(...)` is `url(...)` after the CSS parser decodes the escape — no literal `url(` substring.
  assert.equal(sanitizeInlineStyle('background: \\75 rl(https://evil.example/ping.png)'), '');
  assert.equal(sanitizeInlineStyle('color: red; background: \\75 rl(https://evil/x)'), 'color: red');
  // Same trick against the other tokens.
  assert.equal(sanitizeInlineStyle('width: exp\\72 ession(alert(1))'), '');
  assert.equal(sanitizeInlineStyle('behavior: \\40 import "x"'), '');
});

test('strips vendor-prefixed properties and !important', () => {
  assert.equal(sanitizeInlineStyle('-webkit-user-modify: read-write-plaintext-only'), '');
  assert.equal(sanitizeInlineStyle('-moz-binding: url(#x)'), '');
  assert.equal(sanitizeInlineStyle('color: red !important'), '');
});

test('survives malformed input without throwing', () => {
  assert.equal(sanitizeInlineStyle(''), '');
  assert.equal(sanitizeInlineStyle('   '), '');
  assert.equal(sanitizeInlineStyle('nonsense-without-colon'), '');
  assert.equal(sanitizeInlineStyle('color'), '');
  assert.equal(sanitizeInlineStyle(';;;'), '');
  assert.equal(sanitizeInlineStyle('color: rgb(1, 2, 3); x'), 'color: rgb(1, 2, 3)');
  assert.equal(sanitizeInlineStyle('position: absolute; color: green'), 'color: green');
  assert.equal(sanitizeInlineStyle(undefined), '');
  assert.equal(sanitizeInlineStyle(null), '');
  assert.equal(sanitizeInlineStyle(42), '');
});

test('the style allowlist contains no layout-escape or script property', () => {
  for (const prop of ['position', 'z-index', 'top', 'left', 'right', 'bottom', 'inset', 'transform',
    'display', 'visibility', 'opacity', 'filter', 'mask', 'clip', 'clip-path', 'float', 'behavior', 'expression']) {
    assert.equal(ALLOWED_STYLE_PROPS.has(prop), false, `${prop} must not be in the allowlist`);
  }
});

// ---- the hook that enforces the img exception (source-level: node has no DOM) ----

test('img is allowed only as a policy-checked media element', () => {
  assert.ok(lower(ALLOWED_TAGS).includes('img'));
  const src = readFileSync(new URL('../src/entries/popup/utils/safe-html.js', import.meta.url), 'utf8');
  assert.match(src, /tagName === 'IMG'/);
  assert.match(src, /const clean = sanitizeImageAttrs\(\{/);
  // The exception must not spread: src on any other element is dropped.
  assert.match(src, /} else if \(typeof node\.removeAttribute === 'function' && node\.getAttribute\('src'\) !== null\) \{\s*\n\s*node\.removeAttribute\('src'\);/);
  // A rejected image loses src AND srcset, so it cannot request anything.
  assert.match(src, /node\.removeAttribute\('src'\);\s*\n\s*node\.removeAttribute\('srcset'\);/);
  // Icons take no inline style (width/height are otherwise allowed style props).
  assert.match(src, /if \(typeof node\.removeAttribute === 'function'\) node\.removeAttribute\('style'\);/);
});

test('hooks are installed exactly once (no duplicate CSS/IMG passes)', () => {
  const src = readFileSync(new URL('../src/entries/popup/utils/safe-html.js', import.meta.url), 'utf8');
  assert.match(src, /if \(hooksInstalled\) return;/);
  assert.match(src, /installHooks\(DOMPurify\);/);
  assert.equal((src.match(/addHook\('afterSanitizeAttributes'/g) ?? []).length, 1);
});

// ---- wiring: the sinks actually use the hardened policy ----

test('both panel HTML sinks go through a hardened sanitizer, never raw DOMPurify', () => {
  // The trusted bundled template keeps class+svg; the site-derived render keeps the strict policy.
  assert.match(TASK_RENDER, /sanitizeTemplateHtml\(output\)/);
  assert.match(TASK_RENDER, /sanitizePanelHtml\(render\)/);
  // No direct DOMPurify.sanitize left in the panel renderer: the policy must not be bypassable.
  assert.doesNotMatch(TASK_RENDER, /DOMPurify\.sanitize\(/);
  assert.doesNotMatch(TASK_RENDER, /^import DOMPurify/m);
});

test('sanitizing happens once, at the store boundary', () => {
  // Double-sanitizing already-sanitized markup is an mXSS vector, not extra defence.
  assert.doesNotMatch(TASK_RENDER, /__html: DOMPurify/);
  assert.match(TASK_RENDER, /__html: safeHtml/);
});

test('the only remaining innerHTML sink renders a bundled asset, not site data', () => {
  const files = [
    ['task-render.tsx', TASK_RENDER],
    ['sandbox/App.tsx', SANDBOX_APP],
    ['content/index.tsx', CONTENT_INDEX],
    ['password/index.tsx', PASSWORD_UI],
    ['login/index.tsx', LOGIN_UI],
  ];
  for (const [name, src] of files) {
    for (const line of src.split('\n')) {
      if (/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML/.test(line)) {
        // Every live sink must render through the hardened policy (or a build-time asset).
        const ok = /safeHtml|sealxLogoSvg|__html: safeHtml/.test(line);
        assert.ok(ok, `${name} has an unsanitized HTML sink: ${line.trim()}`);
      }
    }
  }
});

// ---- the sandbox quarantine must stay intact ----

test('site-template compilation stays inside the sandbox page', () => {
  // parseSignContent → lodash _.template uses new Function, which only works because the
  // sandbox page has its own CSP. If this ever runs in the panel bundle, hostile templates
  // become an injection primitive in the document that holds the _auth secret.
  assert.match(SANDBOX_APP, /parseSignContent\(signContent\)/);
  assert.doesNotMatch(
    TASK_RENDER,
    /import\s*\{[^}]*parseSignContent[^}]*\}\s*from\s*['"]sealx-core['"]/,
    'the panel must not compile site templates itself',
  );
  assert.match(TASK_RENDER, /type: 'parseContent'/, 'the panel must RPC the sandbox to parse templates');
});
