import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import CryptoJS from 'crypto-js';
import {
    COMMON_WORDS,
    PIN_LENGTH,
    PIN_REASON_COPY,
    evaluatePin,
    pinAdvice,
    pinReasonCopy,
    sanitizePin,
} from '../src/entries/popup/utils/pin-policy.js';
import { LEGACY_PEPPER } from '../src/entries/background/utils/install-pepper.js';
import { recordIdFromMaterial } from '../src/entries/background/utils/record-identity.js';

// The login PIN stays 6 characters by product decision (memorability), so the only lever left is
// keeping it off the list of values an attacker guesses first. These tests pin BOTH halves of that:
// the policy itself, and the two UI promises that make it honest — the warning never blocks, and the
// PIN is case-sensitive end to end (nothing in the chain case-folds it).

// ---- the 6-char / alphanumeric rule, in one place ----

test('sanitizePin keeps 6 alphanumeric characters and preserves case', () => {
    assert.equal(PIN_LENGTH, 6);
    assert.deepEqual(sanitizePin('My P@ss1234!'), { value: 'MyPss1', dropped: true });
    assert.deepEqual(sanitizePin('AbC9zK'), { value: 'AbC9zK', dropped: false });
    assert.equal(sanitizePin('123456789').value.length, PIN_LENGTH);
    assert.equal(sanitizePin('123456789').dropped, true, 'over-length input must be reported');
    // A non-string is not typed input: it normalizes to "nothing entered", without claiming
    // characters were dropped (there was nothing to drop from).
    for (const bad of [undefined, null, 42, {}, []]) {
        assert.deepEqual(sanitizePin(bad), { value: '', dropped: false });
    }
});

// ---- levels ----

const weak = [
    '123456', '654321', '000000', '111111', '999998', 'abcdef', 'a1b2c3', 'qwerty', 'asdfgh',
    'passwo', 'monkey', 'MONKEY', 'welcom', '112233', 'aaaa12', 'abcabc', 'a1a1a1',
];
const fair = ['492815', 'AbC999', 'mn4421', 'qqq12z'];
const strong = ['Zx8Qw7', 'aA1bB2', 'Kp9Qz3', 'Tr7xK2'];

test('low-entropy PINs are rated weak', () => {
    for (const value of weak) {
        const evaluation = evaluatePin(value);
        assert.equal(evaluation.level, 'weak', `${value} => ${evaluation.level} ${evaluation.reasons}`);
    }
});

test('a digits-only or partially-patterned PIN gets advice, not a dialog', () => {
    // A 6-digit PIN is 10^6 — weak in the abstract, but it is what the product chose to allow and
    // what most users will type. Blocking it would be a UX wall with no security gain, so the level
    // is 'fair': one line of advice, no confirmation step.
    for (const value of fair) {
        const evaluation = evaluatePin(value);
        assert.notEqual(evaluation.level, 'weak', `${value} must not need a confirmation`);
        assert.equal(evaluation.level, 'fair', `${value} => ${evaluation.reasons}`);
    }
    assert.ok(evaluatePin('492815').reasons.includes('single-class'));
    assert.ok(evaluatePin('AbC999').reasons.includes('short-run'), 'a tripled char is noted, not blocked');
});

test('a PIN mixing all three classes and no pattern is strong', () => {
    for (const value of strong) {
        assert.deepEqual(evaluatePin(value).reasons, [], `${value} should need no comment`);
        assert.equal(evaluatePin(value).level, 'strong');
        assert.equal(pinAdvice(evaluatePin(value)), '');
    }
});

test('sequences count in both directions and across classes', () => {
    assert.ok(evaluatePin('dcba12').reasons.includes('sequence'));
    assert.ok(evaluatePin('Qwer12').reasons.includes('keyboard-row'), 'case does not hide a row');
    assert.ok(evaluatePin('4321ab').reasons.includes('sequence'));
});

test('partial entries are reported as incomplete rather than judged', () => {
    const evaluation = evaluatePin('ab1');
    assert.equal(evaluation.complete, false);
    assert.ok(evaluation.reasons.includes('short'));
    assert.equal(evaluatePin('').reasons[0], 'empty');
    assert.equal(evaluatePin('Zx8Qw7').complete, true);
});

// ---- copy + wordlist hygiene ----

test('every reason code has user copy', () => {
    const emitted = new Set();
    for (const value of [...weak, ...fair, ...strong, 'ab', '', 'aaaa12', 'qwer12']) {
        evaluatePin(value).reasons.forEach((r) => emitted.add(r));
    }
    assert.ok(emitted.size >= 5, 'the probes should exercise several rules');
    for (const code of emitted) assert.ok(PIN_REASON_COPY[code], `no copy for ${code}`);
    assert.match(pinReasonCopy('not-a-code'), /easy to guess/);
    assert.notEqual(pinAdvice({ level: 'weak', reasons: ['sequence'] }), '');
    assert.equal(pinAdvice(null), '');
});

test('the wordlist is usable: 6+ alphanumeric characters, matched case-insensitively', () => {
    for (const word of COMMON_WORDS) {
        assert.ok(word.length >= PIN_LENGTH, `${word} is shorter than a PIN`);
        assert.match(word, /^[a-z0-9]+$/, `${word} cannot be typed into the PIN boxes`);
    }
    // Truncated heads of longer entries count: a 6-box field turns "password" into "passwo".
    assert.equal(evaluatePin('passwo').reasons.includes('common'), true);
    assert.equal(evaluatePin('PASSWORD').reasons.includes('common'), true);
});

// ---- case sensitivity, which the user asked to be guaranteed ----

/** Mirrors core/background `hashPinLegacy`: SHA256(pin + pepper), then SHA256(material) = record id. */
const legacyMaterial = (pin) => CryptoJS.SHA256(pin + LEGACY_PEPPER).toString(CryptoJS.enc.Hex);

test('upper and lower case produce different PIN material and different record ids', () => {
    const upper = legacyMaterial('Ab1234');
    const lower = legacyMaterial('ab1234');
    assert.notEqual(upper, lower);
    assert.notEqual(recordIdFromMaterial(upper), recordIdFromMaterial(lower));
    // Counter-factual: if anything in the chain case-folded, these two PINs would be the same
    // wallet — which is exactly why the input must not normalize case.
    assert.equal(
        recordIdFromMaterial(legacyMaterial('Ab1234'.toLowerCase())),
        recordIdFromMaterial(lower),
    );
});

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const PW = read('../src/entries/popup/components/password/index.tsx');
const INITIALIZE = read('../src/entries/popup/components/initialize/index.tsx');
const RESET = read('../src/entries/popup/components/reset-pin/index.tsx');
const LOGIN = read('../src/entries/popup/components/login/index.tsx');

test('the PIN boxes never case-fold, never auto-capitalize, and delegate the length rule', () => {
    assert.equal(/\.to(Lower|Upper)Case\(/.test(PW), false, 'the input must preserve case');
    assert.match(PW, /autoCapitalize='off'/);
    assert.match(PW, /autoCorrect='off'/);
    assert.match(PW, /spellCheck=\{false\}/);
    // One owner for "6 characters, letters and digits only", so the notice cannot drift from it.
    assert.match(PW, /sanitizePin\(value\)/);
    assert.match(PW, /maxLength=\{PIN_LENGTH\}/);
    assert.match(PW, /Array\.from\(\{ length: PIN_LENGTH \}\)/);
    // And the policy module must not case-fold the VALUE it returns — only the dictionary lookup.
    assert.match(read('../src/entries/popup/utils/pin-policy.js'), /slice\(0, PIN_LENGTH\)/);
});

test('the set/reset screens auto-submit at PIN_LENGTH, not a hardcoded 6', () => {
    assert.match(INITIALIZE, /value\.length >= PIN_LENGTH/);
    assert.match(RESET, /value\.length === PIN_LENGTH/);
    assert.match(RESET, /value\.length >= PIN_LENGTH/);
    assert.equal(/length [=>]= 6\b/.test(INITIALIZE), false, 'stale literal 6 threshold');
    assert.equal(/length [=>]= 6\b/.test(RESET), false, 'stale literal 6 threshold');
});

test('a weak PIN asks once and can always be accepted', () => {
    for (const [name, src, action, relay] of [
        // `action` is the terminal call; `relay` is the function that reaches it from here.
        // reset-pin passes an extra flag through its relay (the PIN was acknowledged), so match
        // the call prefix rather than an exact argument list.
        ['initialize', INITIALIZE, 'initializeSealx(', /runInitialization\(value/],
        ['reset-pin', RESET, 'resetSealxPin(', /applyReset\(value/],
    ]) {
        assert.match(src, /evaluatePin\(value\)\.level === 'weak'/, `${name} must rate the PIN`);
        assert.match(src, /setWeakConfirm\(true\)/, `${name} must ask`);
        assert.match(src, /confirmText='Keep (my PIN|this PIN)'/, `${name} must offer a keep`);
        assert.match(src, /cancelText='(Change it|Try another)'/, `${name} must offer a different PIN`);
        assert.match(src, /import ConfirmDialog from '@src\/components\/confirm-dialog'/);
        // Accepting reaches the real action; cancelling must not.
        const accept = src.slice(src.indexOf('const acceptWeakPin'), src.indexOf('const rejectWeakPin'));
        const reject = src.slice(src.indexOf('const rejectWeakPin'));
        assert.ok(
            relay.test(accept) || accept.includes(action),
            `${name}: accepting a weak PIN must reach ${relay}`,
        );
        assert.ok(src.includes(action), `${name}: ${action} must still be called somewhere`);
        assert.equal(reject.includes(action), false, `${name}: cancelling must not reach ${action}`);
        assert.equal(relay.test(reject), false, `${name}: cancelling must not reach ${relay}`);
    }
});

test('the confirmation dialog is portalled to the body, not left inside the page transition', () => {
    // The panel's page transition wraps the route in a CSS transform, which makes `position: fixed`
    // resolve against that ancestor. Without the portal the dialog centred inside the transition box
    // instead of the viewport — the "wrong position" the PIN prompt shipped with.
    const DIALOG = read('../src/components/confirm-dialog/index.tsx');
    assert.match(DIALOG, /import \{ createPortal \} from 'react-dom'/);
    assert.match(DIALOG, /createPortal\(dialog, document\.body\)/);
    assert.match(DIALOG, /typeof document === 'undefined'/, 'guarded for non-browser contexts');
});

test('the screens tell the user the PIN was truncated instead of mangling it silently', () => {
    assert.match(PW, /onDiscard\?\.\(\{ dropped: true \}\)/);
    for (const src of [INITIALIZE, RESET]) {
        assert.match(src, /letters and numbers are kept/);
        assert.match(src, /role="status"/);
    }
    // Case-sensitivity is stated where a case mistake actually costs attempts.
    assert.match(LOGIN, /case-sensitive/);
    assert.match(INITIALIZE, /case-sensitive/);
    assert.match(RESET, /case-sensitive/);
});
