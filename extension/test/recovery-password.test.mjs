import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    GENERATED_CHARSET,
    GENERATED_LENGTH,
    MIN_RECOVERY_LENGTH,
    RECOVERY_REASON_COPY,
    estimateBits,
    evaluateRecoveryPassword,
    generateRecoveryPassword,
    recoveryPasswordCopy,
    strengthScore,
} from '../src/entries/popup/utils/recovery-password.js';

// The backup file's ONLY secret is the recovery password: the per-install pepper is deliberately
// kept out of the bundle key so a backup survives a reinstall, so an attacker holding `sealx.key`
// gets an unlimited offline guess at it. That is why the export screen generates one instead of
// accepting "at least 6 characters" (test/pepper-stamp.test.mjs pins the keying; this pins the
// password that feeds it).

// ---- generation ----

test('a generated password is GENERATED_LENGTH unambiguous characters', () => {
    const value = generateRecoveryPassword();
    assert.equal(value.length, GENERATED_LENGTH);
    for (const ch of value) assert.ok(GENERATED_CHARSET.includes(ch), `unexpected char ${ch}`);
    // The alphabet drops the look-alikes because this string may be transcribed by hand.
    for (const ch of 'IOl01') assert.equal(GENERATED_CHARSET.includes(ch), false);
    assert.equal(/\s/.test(value), false);
});

test('generation is uniform: bytes at or above the rejection bound are dropped, not folded', () => {
    // 256 % 56 === 32, so bytes >= 224 must be rejected. If they were folded in instead, 255 would
    // land on some character and the low end of the alphabet would be ~1.14x more likely.
    const bytes = new Uint8Array(64).fill(0);
    const acceptUpTo = 256 - (256 % GENERATED_CHARSET.length);
    assert.equal(acceptUpTo, 224);
    bytes[0] = 0;               // accepted -> charset[0]
    bytes[1] = acceptUpTo;      // first rejected byte
    bytes[2] = 100;             // accepted -> charset[100 % 56] === charset[44]
    bytes[3] = 255;             // rejected
    bytes[4] = acceptUpTo - 1;  // last accepted byte -> charset[223 % 56] === charset[55]
    const fake = (buffer) => { buffer.set(bytes); return buffer; };
    const value = generateRecoveryPassword({ length: 12, random: fake });
    assert.equal(
        value,
        [GENERATED_CHARSET[0], GENERATED_CHARSET[44], GENERATED_CHARSET[55]]
            .join('') + GENERATED_CHARSET[0].repeat(9),
    );
});

test('the fill position follows the alphabet exactly', () => {
    // All-zero bytes => index 0 every time.
    const fake = (buffer) => buffer.fill(0);
    assert.equal(generateRecoveryPassword({ length: 12, random: fake }), GENERATED_CHARSET[0].repeat(12));
});

test('generation refuses weak lengths and never falls back to Math.random', () => {
    assert.throws(() => generateRecoveryPassword({ length: 4 }), /integer/);
    assert.throws(() => generateRecoveryPassword({ length: 12.5 }), /integer/);
    const source = readFileSync(
        new URL('../src/entries/popup/utils/recovery-password.js', import.meta.url), 'utf8',
    );
    // Mentioned in a comment as the thing NOT to do; a call is what must never appear.
    assert.equal(/Math\.random\s*\(/.test(source), false);
});

test('generation throws instead of substituting a non-cryptographic source', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    assert.ok(descriptor, 'test host exposes globalThis.crypto');
    try {
        Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
        assert.throws(() => generateRecoveryPassword(), /secure random source/);
    } finally {
        Object.defineProperty(globalThis, 'crypto', descriptor);
    }
    // And a real source still works after the restore.
    assert.equal(generateRecoveryPassword().length, GENERATED_LENGTH);
});

test('generated passwords satisfy the structural floors that matter for a backup', () => {
    // 400 samples: charset membership, whitespace, dictionary and entropy floor are structural and
    // cannot realistically flake. The human-pattern rules (sequence/repeated) are deliberately NOT
    // applied to the generated path — a 57-symbol alphabet legitimately contains short runs.
    for (let i = 0; i < 400; i += 1) {
        const value = generateRecoveryPassword();
        assert.ok(value.length >= MIN_RECOVERY_LENGTH);
        assert.equal(/\s/.test(value), false);
        const folded = value.toLowerCase();
        for (const word of ['password', 'sealx', 'recovery', 'backup', 'wallet', 'secret']) {
            assert.equal(folded.includes(word), false, `generated value contained ${word}`);
        }
        assert.ok(estimateBits(value) >= 90, `low entropy sample ${value}`);
    }
});

// ---- the hand-written floor ----

test('short passwords are rejected with a specific reason', () => {
    const evaluation = evaluateRecoveryPassword('Ab1!xyz');
    assert.equal(evaluation.ok, false);
    assert.ok(evaluation.reasons.includes('too-short'));
});

test('single-class passwords are rejected no matter how long', () => {
    assert.ok(evaluateRecoveryPassword('aaaaaaaaaaaaaaaaaaa').reasons.includes('not-mixed'));
    assert.ok(evaluateRecoveryPassword('1234567890123456789').reasons.includes('not-mixed'));
});

test('two classes are still not enough', () => {
    const evaluation = evaluateRecoveryPassword('aaaaaaaaaa111111');
    assert.equal(evaluation.ok, false);
    assert.ok(evaluation.reasons.includes('not-mixed'));
});

test('dictionary, pattern and keyboard-row passwords are rejected', () => {
    assert.ok(evaluateRecoveryPassword('Password1234!').reasons.includes('predictable'));
    assert.ok(evaluateRecoveryPassword('abcdefghijkl').reasons.includes('sequence'));
    assert.ok(evaluateRecoveryPassword('Qwertyuiop1234').reasons.includes('keyboard-row'));
    assert.ok(evaluateRecoveryPassword('Tr7!aaaaQ!').reasons.includes('repeated'));
    assert.ok(evaluateRecoveryPassword('iloveyouiloveyou').reasons.includes('common'));
});

test('leading/trailing whitespace is rejected rather than silently trimmed', () => {
    // A hand-copied trailing space is invisible; trimming it would make the backup un-importable
    // later, and this password can never be reset.
    const padded = evaluateRecoveryPassword(' Correct-Horse9! ');
    assert.ok(padded.reasons.includes('leading-space'));
    assert.ok(padded.reasons.includes('trailing-space'));
    assert.equal(evaluateRecoveryPassword('Correct-Horse9!').ok, true);
});

test('a 12+ character password with three classes passes', () => {
    assert.equal(evaluateRecoveryPassword('Tr7!Kp2#Qw9z').ok, true);
    assert.equal(evaluateRecoveryPassword('falcon-42-ORBIT').ok, true);
});

test('non-ASCII / look-alike / invisible characters are rejected (the key would be unreproducible)', () => {
    // The envelope key is hashPinLegacy(exact string). A pasted NBSP, an accented or decomposed
    // letter, or a Cyrillic look-alike ("а" vs "a") re-types to a DIFFERENT string, so the backup
    // could never be opened. These must be refused, not normalized.
    const rejects = [
        'Correct Horse9!',       // non-breaking space
        'CorrectHorse9!а',       // trailing Cyrillic a
        'Tr7!Kp2#Qw9zé',         // composed é
        'CaféTr7!Kp2#Qw',       // NFD-decomposed é (base + combining acute)
        'Tr7!Kp2#Qw9z​',         // zero-width space
        'Tr7!Kp2#Qw9z',         // C0 control
    ];
    for (const value of rejects) {
        assert.ok(evaluateRecoveryPassword(value).reasons.includes('not-plain-ascii'), `should reject ${JSON.stringify(value)}`);
        assert.equal(evaluateRecoveryPassword(value).ok, false);
    }
    // The ASCII-only equivalent still passes, so the rule targets the bytes, not the shape.
    assert.equal(evaluateRecoveryPassword('CafeTr7!Kp2#Qw').ok, true);
});

test('empty and non-string input never pass', () => {
    for (const value of [undefined, null, '', 42, {}, []]) {
        assert.equal(evaluateRecoveryPassword(value).ok, false);
    }
    assert.deepEqual(evaluateRecoveryPassword('').reasons, ['empty']);
});

test('every reason code the evaluator can emit has user copy', () => {
    const probes = [
        '', 'ab', 'aaaaaaaaaaaa', 'abcdefghijkl', 'Qwertyuiop1234', 'password123!',
        'iloveyouiloveyou', ' x9!Qw2#Lp7z ', 'x9!Qw2#Lp7z ', '123456789012', 'Tr7!Kp2#Qw9zé',
    ];
    const emitted = new Set();
    for (const probe of probes) evaluateRecoveryPassword(probe).reasons.forEach((r) => emitted.add(r));
    assert.ok(emitted.size >= 6, 'the probes should exercise several rules');
    for (const code of emitted) {
        assert.ok(RECOVERY_REASON_COPY[code], `no copy for reason code ${code}`);
        assert.equal(recoveryPasswordCopy(code), RECOVERY_REASON_COPY[code]);
    }
    assert.match(recoveryPasswordCopy('not-a-code'), /not strong enough/);
});

test('the strength meter stays in range and grows with the password', () => {
    assert.equal(strengthScore(0), 0);
    for (const value of ['Ab1!', 'Tr7!Kp2#Qw9z', generateRecoveryPassword()]) {
        const evaluation = evaluateRecoveryPassword(value);
        assert.ok(Number.isInteger(evaluation.score));
        assert.ok(evaluation.score >= 0 && evaluation.score <= 4, `score out of range for ${value}`);
    }
    assert.ok(
        estimateBits('Tr7!Kp2#Qw9zXq4%') > estimateBits('Tr7!Kp2#Qw9z'),
        'more characters must not score lower',
    );
});

// ---- the screen that consumes it ----

const EXPORT = readFileSync(
    new URL('../src/entries/popup/components/key-manage/export.tsx', import.meta.url), 'utf8',
);
const IMPORT = readFileSync(
    new URL('../src/entries/popup/components/key-manage/import.tsx', import.meta.url), 'utf8',
);
const MANIFEST = JSON.parse(readFileSync(
    new URL('../manifest/manifest.json', import.meta.url), 'utf8',
));

test('the export screen generates by default and requires an explicit "I saved it"', () => {
    assert.match(EXPORT, /useState<'generated' \| 'own'>\('generated'\)/);
    assert.match(EXPORT, /generateRecoveryPassword\(\)/);
    // The generated value is what gets keyed into the envelope — and it is only usable once the
    // user confirms they stored it, so a silently-dismissed password cannot produce a dead backup.
    assert.match(EXPORT, /const recoveryPassword = passwordMode === 'generated' \? generated : ownPin/);
    assert.match(EXPORT, /Boolean\(generated\) && acknowledged/);
    assert.match(EXPORT, /type='checkbox'[\s\S]{0,200}checked=\{acknowledged\}/);
});

test('copy has a fallback and no weak randomness anywhere', () => {
    assert.match(EXPORT, /navigator\.clipboard\?\.writeText/);
    assert.match(EXPORT, /return copy\(value\)/);
    assert.match(EXPORT, /Copy failed/);
    assert.equal(/Math\.random\s*\(/.test(EXPORT), false);
    assert.ok(MANIFEST.permissions.includes('clipboardWrite'), 'clipboardWrite is declared');
});

test('the custom path runs through the policy, and the generated path does not', () => {
    assert.match(EXPORT, /evaluateRecoveryPassword\(ownPin\)/);
    assert.match(EXPORT, /const evaluation = evaluateRecoveryPassword\(recoveryPassword\)/);
    // Generated values are not run through the human-pattern rules (see the module comment).
    assert.equal(/evaluateRecoveryPassword\(generated\)/.test(EXPORT), false);
});

test('the password is wiped from the page once the backup is written', () => {
    const write = EXPORT.indexOf("await writable.close()");
    const clear = EXPORT.indexOf("setGenerated('')");
    const nav = EXPORT.indexOf('navigate(-1)');
    assert.ok(write > -1 && clear > -1 && nav > -1, 'write, clear and navigate all exist');
    assert.ok(clear < nav, 'state is cleared before leaving the screen');
});

test('import keeps no minimum length so old backups stay restorable', () => {
    // Tightening this would lock people out of the files they already have.
    assert.equal(/tpPin\.length\s*[<>]/.test(IMPORT), false);
    assert.match(IMPORT, /disabled=\{!tpPin \|\|/);
});
