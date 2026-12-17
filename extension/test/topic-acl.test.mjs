import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    PAGE_PUBLIC_TOPICS,
    isPagePublicTopic,
    isTopicAllowed,
} from '../src/entries/background/utils/topic-acl.js';

const EXT_ORIGIN = 'chrome-extension://gifkocmfmnhpjhhmhnimbbojkledfppc';
// Stub the extension context that isPanelOrigin pins to (evaluated lazily per call).
globalThis.chrome = { runtime: { getURL: () => `${EXT_ORIGIN}/` } };
const panelReq = { header: { senderOrigin: `${EXT_ORIGIN}/src/entries/popup/index.html` } };
const pageReq = { header: { senderOrigin: 'https://evil.example/' } };

const BG_SRC = readFileSync(new URL('../src/entries/background/index.ts', import.meta.url), 'utf8');
const ENUM_SRC = readFileSync(
    new URL('../../packages/sealx-message/src/enums/index.ts', import.meta.url),
    'utf8',
);
const BG_MESSAGER_SRC = readFileSync(
    new URL('../../packages/sealx-message/src/messager/background-messager.ts', import.meta.url),
    'utf8',
);

/** SealxTopic member name -> runtime string (the ACL is keyed on the wire value). */
const topicValue = (name) => {
    const match = new RegExp(`\\b${name}\\s*=\\s*['"]([^'"]+)['"]`).exec(ENUM_SRC);
    assert.ok(match, `SealxTopic.${name} not found in the enums source`);
    return match[1];
};

/**
 * Every background registration, with the handler text up to the next registration.
 * Source-scanned because index.ts is a vite entry with chrome.* side effects at import time,
 * so it cannot be imported by a node test — the same constraint the existing handler-guard
 * tests work around by testing pure helpers.
 *
 * `messager.onForward(...)` is sliced with the same marker set on purpose: a relay registered
 * via onForward is reachable by the same page traffic, and an earlier version of this test that
 * only looked at messager.on() missed exactly that (see the onForward POPUP assertions).
 */
const MARKER = /messager\.on(?:Forward)?\(\s*(?:[A-Za-z0-9_.]+\s*,\s*)?((?:SealxTopic|MessageChannel)\.[A-Z_]+)/g;

const markers = () => {
    const found = [];
    let match;
    MARKER.lastIndex = 0;
    while ((match = MARKER.exec(BG_SRC))) {
        const start = match.index;
        const body = BG_SRC.slice(start, BG_SRC.indexOf('\nmessager.on', start + 1) === -1
            ? BG_SRC.length
            : BG_SRC.indexOf('\nmessager.on', start + 1));
        found.push({ text: match[1], start, body });
    }
    return found;
};

const registrations = () => {
    const re = /messager\.on\(\s*(?:[A-Za-z0-9_.]+\s*,\s*)?SealxTopic\.([A-Z_]+)/g;
    const names = [];
    let match;
    while ((match = re.exec(BG_SRC))) names.push({ name: match[1], start: match.index });
    // Slice each handler body at the next registration OR relay marker, so a body never swallows
    // an unrelated `header.host` read from a neighbouring handler.
    const boundaries = markers().map((m) => m.start).filter((s) => s > 0).sort((a, b) => a - b);
    return names.map((entry) => {
        const next = boundaries.find((b) => b > entry.start) ?? BG_SRC.length;
        return {
            name: entry.name,
            value: topicValue(entry.name),
            body: BG_SRC.slice(entry.start, next),
        };
    });
};

// ---- the allowlist itself ----

test('the page-facing surface is exactly connect, close, check-initialized', () => {
  // Growing this set is a security decision: each entry is an API any website can call.
  assert.deepEqual([...PAGE_PUBLIC_TOPICS].sort(), ['check-initialized', 'close', 'connect']);
});

test('the allowlist is immutable at runtime', () => {
  // Regression: Object.freeze(new Set(...)) does NOT seal Set elements, so a runtime
  // PAGE_PUBLIC_TOPICS.add('login') used to silently widen the page-facing surface.
  assert.throws(() => PAGE_PUBLIC_TOPICS.push('login'), TypeError);
  assert.throws(() => PAGE_PUBLIC_TOPICS[0] = 'login', TypeError);
});

test('isPagePublicTopic only matches listed wire values', () => {
  assert.equal(isPagePublicTopic('connect'), true);
  assert.equal(isPagePublicTopic('login'), false);
  assert.equal(isPagePublicTopic('sign'), false);
  assert.equal(isPagePublicTopic(undefined), false);
  assert.equal(isPagePublicTopic(''), false);
});

// ---- isTopicAllowed: the actual gate ----

test('a page may call a public topic', () => {
  assert.equal(isTopicAllowed('connect', pageReq), true);
});

test('a page may NOT call a panel-only topic', () => {
  for (const topic of ['login', 'sign', 'bind-pk', 'pk-hex', 'set-screen-off-timer', 'get-screen-off-timer', 'check-session-expired', 'initialize', 'import-key', 'reset-pin', 'check-pin', 'key-migrate', 'verify-temp-code']) {
    assert.equal(isTopicAllowed(topic, pageReq), false, `${topic} must stay panel-only`);
  }
});

test('the panel may call any topic', () => {
  assert.equal(isTopicAllowed('set-screen-off-timer', panelReq), true);
  assert.equal(isTopicAllowed('login', panelReq), true);
});

test('an unauthenticated or missing transport origin fails closed, even for private topics', () => {
  assert.equal(isTopicAllowed('login', { header: {} }), false);
  assert.equal(isTopicAllowed('login', { header: { senderOrigin: '' } }), false);
  assert.equal(isTopicAllowed('login', { header: { tabId: 7 } }), false);
  assert.equal(isTopicAllowed('login', {}), false);
  assert.equal(isTopicAllowed('login', null), false);
});

test('a forged chrome-extension senderOrigin cannot be smuggled as a panel request', () => {
  // Two independent layers: the background overwrites header.senderOrigin unconditionally (so a
  // page-supplied value never reaches the gate), AND the gate pins to this extension's own id.
  assert.equal(isTopicAllowed('login', { header: { senderOrigin: 'chrome-extension://attacker-id/' } }), false);
  assert.equal(isTopicAllowed('login', { header: { senderOrigin: 'https://evil/#chrome-extension://x' } }), false);
  assert.equal(isTopicAllowed('login', { header: { senderOrigin: 'chrome-extension://' } }), false);
  assert.equal(isTopicAllowed('login', panelReq), true);
});

// ---- structural invariants over the background entry ----

test('every background topic is either page-public or transport-guarded (default-deny)', () => {
  const regs = registrations();
  assert.ok(regs.length >= 16, `expected the full registration set, saw ${regs.length}`);
  const unguarded = regs.filter((r) => !isPagePublicTopic(r.value));
  for (const r of unguarded) {
    assert.match(
      r.body,
      /isPanelOrigin\(|isTopicAllowed\(/,
      `SealxTopic.${r.name} ('${r.value}') is reachable by any website but has no transport guard`,
    );
  }
});

test('the allowlist carries no stale entries', () => {
  const registered = new Set(registrations().map((r) => r.value));
  for (const topic of PAGE_PUBLIC_TOPICS) {
    assert.ok(registered.has(topic), `${topic} is page-public but never registered in the background`);
  }
});

test('a page-facing handler must not take the site identity from header.host', () => {
  // header.host is window.location.host as claimed by the sender — attacker-controlled.
  for (const r of registrations().filter((entry) => isPagePublicTopic(entry.value))) {
    if (/header\??\.host/.test(r.body)) {
      assert.match(
        r.body,
        /hostFromTransport\(/,
        `SealxTopic.${r.name} reads header.host without binding identity to the transport`,
      );
    }
  }
});

test('CONNECT resolves its host from the transport, not the payload/header claim', () => {
  const connect = registrations().find((r) => r.value === 'connect');
  assert.match(connect.body, /hostFromTransport\(request\.header\?\.senderOrigin\)/);
  // Presence of the derivation is not enough — it must be what `host` actually becomes.
  assert.match(connect.body, /const host = isPanelOrigin\(request\)[\s\S]{0,80}: transportHost/);
  assert.doesNotMatch(connect.body, /const host = request\.header/);
  assert.match(connect.body, /if \(!host\) \{[\s\S]{0,120}throw new Error/);
  assert.match(connect.body, /normalizeUserId\(/);
  assert.match(connect.body, /normalizeSiteTitle\(/);
});

test('SET_SCREEN_OFF_TIMER validates before persisting (auto-lock regression)', () => {
  const setTimer = registrations().find((r) => r.value === 'set-screen-off-timer');
  assert.match(setTimer.body, /isTopicAllowed\(SealxTopic\.SET_SCREEN_OFF_TIMER/);
  assert.match(setTimer.body, /normalizeSessionTimeout\(request\.payload\)/);
  // The validated value — not the raw payload — must reach storage.
  assert.match(setTimer.body, /setSealxSessionTimeout\(timeout\.minutes\)/);
  assert.doesNotMatch(setTimer.body, /setSealxSessionTimeout\(request\.payload\)/);
});

test('KEY_MIGRATE is throttle-accounted (was an unthrottled PIN oracle)', () => {
  // KEY_MIGRATE does a full decrypt with the supplied old material; before this it was the only
  // PIN-verifying entry point with no assertPinNotLocked/recordPinFailure accounting, and its
  // return value discriminated a correct old PIN. The accounting now lives in migratePrivateKey.
  const stateSrc = readFileSync(
    new URL('../src/entries/background/state/index.ts', import.meta.url),
    'utf8',
  );
  const migrate = stateSrc.slice(
    stateSrc.indexOf('export const migratePrivateKey'),
    stateSrc.indexOf('const markPepperVersion'),
  );
  assert.match(migrate, /await assertPinNotLocked\(\)/);
  assert.match(migrate, /recordPinFailure\(\)/);
  assert.match(migrate, /recordPinSuccess\(\)/);
  // The accounting must bite on the MISS path, not just the decrypt-failure path. A wrong guess
  // addresses no row and exits through a `return 'none'`; if that branch is not charged, KEY_MIGRATE
  // stays an unthrottled oracle (the LEGACY_PEPPER is public, so legacyId is attacker-computable).
  assert.match(
    migrate,
    /recordPinFailure\(\)[\s\S]{0,120}return 'none'/,
    "a 'none' (no live record under the supplied materials) return must be preceded by recordPinFailure()",
  );
  // Must return the opaque status union, never the record (whose presence reveals "right PIN").
  assert.match(migrate, /Promise<MigrateStatus>/);
  assert.doesNotMatch(migrate, /Promise<PrivateKeyStoreRecord/);
});

test('VERIFY_TEMP_CODE is throttle-accounted (recovery-password oracle)', () => {
  const verify = registrations().find((r) => r.value === 'verify-temp-code');
  assert.match(verify.body, /assertBundleNotLocked\(\)/);
  assert.match(verify.body, /recordBundleSuccess\(\)/);
  // The failure must be charged ONLY when the password is genuinely in question — not for a
  // structurally broken or foreign file, and the real code is returned so the panel can say so.
  assert.match(
    verify.body,
    /if \(decoded\.code === 'wrong-password'\) await recordBundleFailure\(\)/,
    'only a true wrong-password counts as a guess',
  );
  assert.match(verify.body, /return \{ ok: false, code: decoded\.code \}/);
});

test('GET_SCREEN_OFF_TIMER and CHECK_SESSION_EXPIRED are panel-gated', () => {
  assert.match(registrations().find((r) => r.value === 'get-screen-off-timer').body, /isTopicAllowed\(/);
  assert.match(registrations().find((r) => r.value === 'check-session-expired').body, /isTopicAllowed\(/);
});

test('no page-reachable relay may bind identity from the sender claim', () => {
  const forwards = markers().filter((m) => m.text.startsWith('MessageChannel.'));
  assert.ok(forwards.length >= 1, 'expected at least one onForward relay registration');
  for (const f of forwards) {
    if (/header\??\.host/.test(f.body)) {
      assert.match(
        f.body,
        /hostFromTransport\(/,
        `${f.text} reads header.host without binding the site identity to the transport`,
      );
    }
  }
});

test('the POPUP relay binds host to the transport, bounds userId, and writes the resolved value back', () => {
  const popup = markers().find((m) => m.text === 'MessageChannel.POPUP');
  assert.ok(popup, 'MessageChannel.POPUP forward registration not found');
  assert.match(popup.body, /const host = transportHost \|\| \(isPanelOrigin\(request\)/);
  assert.match(popup.body, /normalizeUserId\(request\.header\?\.userId\)/);
  // The cached request is what the panel self-routes from, so it must carry the resolved host.
  assert.match(popup.body, /request\.header\.host = host/);
  assert.doesNotMatch(popup.body, /const host = request\.header\.host/);
  // An unattributable request (no transport host, not panel) must be dropped BEFORE touching the
  // shared host/userId slots or seeding the pending-request cache.
  const dropAt = popup.body.indexOf('if (!host) return');
  assert.ok(dropAt > -1, 'the relay must drop unattributable requests');
  assert.ok(
    dropAt < popup.body.indexOf('state.setHost('),
    'the drop must precede any identity mutation',
  );
});

// ---- VULN-001: the stamp must be unconditional ----
test('the background overwrites senderOrigin even when the transport has none', () => {
  assert.match(
    BG_MESSAGER_SRC,
    /message\.header\.senderOrigin = \(sender\?\.origin\) \|\| \(sender\?\.url\) \|\| ''/,
    'senderOrigin must be assigned unconditionally',
  );
  assert.doesNotMatch(
    BG_MESSAGER_SRC,
    /if \(origin\) message\.header\.senderOrigin/,
    'a conditional stamp would let a forged header.senderOrigin survive',
  );
});
