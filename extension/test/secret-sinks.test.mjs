import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression net for the credential-logging cleanup.
//
// Four live leaks were found and removed (import.tsx logged the login PIN + recovery password on
// every failure; password/index.tsx logged each relayed keystroke, the whole PIN on every prop
// change, and the accumulated PIN on every global keydown; login/index.tsx logged the accumulated
// PIN on every keystroke — shipped in v0.0.52, because a `{ value,` SHORTHAND carries no colon for
// the original `value:` rule to match). Plus one commented-out trace of the same shape.
// A fix without a guard rots back — so this test walks every console.* call in the
// PIN-bearing screens (comments included, since a commented log is one uncomment away) and fails
// if a credential identifier or raw value reaches it.

const FILES = [
    '../src/entries/popup/components/password/index.tsx',
    '../src/entries/popup/components/login/index.tsx',
    '../src/entries/popup/components/initialize/index.tsx',
    '../src/entries/popup/components/reset-pin/index.tsx',
    '../src/entries/popup/components/key-manage/export.tsx',
    '../src/entries/popup/components/key-manage/import.tsx',
    '../src/entries/popup/components/task/task-render.tsx',
];

// Identifiers whose VALUE is secret. Projections are fine, so `<ident>.length` is stripped before
// matching — that is exactly what the fixed call sites log instead of the value.
const SECRET_VALUE = [
    /\buserPin\b/,
    /\btpPin\b/,
    /\boldPin\b/,
    /\bnewPin\b/,
    /\bconfirmPassword\b/,
    /\bcurrentPassword\b/,
    /\bnextPassword\b/,
    /\bdraftPassword\b/,
    /\bdisplayPassword\b/,
    /\bnormalizedPassword\b/,
    /\bkey:\s*(?:event\.)?key\b/,
    // a bare `value:`/`password:`/`pin:` argument in a log object is the classic trace leak
    /[{,]\s*(?:value|password|pin)\s*:\s*(?:[A-Za-z_$][\w$]*|event\.key)\b/,
    // Object SHORTHAND — `{ value, ... }` is the same leak with no colon to match. This form hid a
    // live raw-PIN trace in login/index.tsx through the whole H1 sweep, so the guard must see it.
    /[{,]\s*(?:value|password|pin|userPin|tpPin|oldPin|newPin|oldPassword|draftPassword|displayPassword|normalizedPassword|currentPassword|nextPassword|confirmPassword)\s*[,}]/,
    // Positional argument — `console.error('login failed', password)`.
    /[(,]\s*(?:value|password|pin|userPin|tpPin|oldPin|newPin|oldPassword|draftPassword|displayPassword|normalizedPassword|currentPassword|nextPassword|confirmPassword)\s*[,)]/
];

/** Drop `.length` projections so "log the length" passes while "log the value" fails. */
const stripProjections = (text) => text.replace(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.length/g, 'LEN');

/** Balanced-paren spans of every `console.` occurrence, comments included on purpose. */
const consoleSpans = (src) => {
    const spans = [];
    let index = 0;
    while ((index = src.indexOf('console.', index)) !== -1) {
        const open = src.indexOf('(', index);
        if (open === -1) break;
        let depth = 0;
        for (let i = open; i < src.length; i++) {
            if (src[i] === '(') depth++;
            else if (src[i] === ')') {
                depth--;
                if (depth === 0) {
                    spans.push({ at: i, text: src.slice(open, i + 1) });
                    index = i;
                    break;
                }
            }
        }
        index++;
    }
    return spans;
};

test('no PIN-bearing screen logs a credential value', () => {
    for (const file of FILES) {
        const src = readFileSync(new URL(file, import.meta.url), 'utf8');
        for (const span of consoleSpans(src)) {
            const text = stripProjections(span.text);
            for (const pattern of SECRET_VALUE) {
                assert.equal(
                    pattern.test(text),
                    false,
                    `${file} logs a credential at offset ${span.at}: ${pattern} in ${span.text.slice(0, 120)}`,
                );
            }
        }
    }
});

test('no commented-out credential trace is left behind', () => {
    for (const file of FILES) {
        const src = readFileSync(new URL(file, import.meta.url), 'utf8');
        for (const line of src.split('\n')) {
            if (!/^\s*\/\/.*console\./.test(line)) continue;
            const text = stripProjections(line);
            for (const pattern of SECRET_VALUE) {
                assert.equal(
                    pattern.test(text),
                    false,
                    `${file} keeps a commented-out credential log: ${line.trim()}`,
                );
            }
        }
    }
});

// ---- the scanner itself must actually bite (guarding a guard) ----

test('the scanner catches a leak when one is present', () => {
    const leaked = "console.error('Import failed:', err, userPin, tpPin)";
    assert.ok(SECRET_VALUE.some((p) => p.test(consoleSpans(leaked)[0].text)));
});

test('the scanner catches object shorthand and positional arguments', () => {
    // Both forms existed as blind spots: shorthand `{ value,` carries no colon for the `value:`
    // rule to find, and `log('x', password)` is not an object at all.
    const shorthand = "console.warn('trace', { value, valueLen: value.length, userId })";
    const positional = "console.error('login failed', password)";
    for (const source of [shorthand, positional]) {
        assert.ok(
            SECRET_VALUE.some((p) => p.test(stripProjections(consoleSpans(source)[0].text))),
            `missed: ${source}`,
        );
    }
    // And the fixed form (length only) still passes.
    const fixed = "console.warn('trace', { valueLen: value.length, userId })";
    assert.equal(
        SECRET_VALUE.some((p) => p.test(stripProjections(consoleSpans(fixed)[0].text))),
        false,
    );
});

test('the scanner allows length/boolean projections', () => {
    const safe = stripProjections(consoleSpans(
        "console.warn('x', { fromLength: passwordRef.current.length, isOwnInput, targetTag: target?.tagName })",
    )[0].text);
    assert.equal(SECRET_VALUE.some((p) => p.test(safe)), false);
});
