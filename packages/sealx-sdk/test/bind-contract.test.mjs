import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('bindSealx sends a structured { userId, host } payload', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(src, /SealxTopic\.BIND_PK/, 'BIND_PK topic present');
  // payload must be an object with userId (not a bare userId expression).
  // Anchor on the send call immediately preceding BIND_PK, not the first send in the file.
  const bindIdx = src.indexOf('SealxTopic.BIND_PK');
  const sendBlock = src.slice(src.lastIndexOf('const res = await messager.send(', bindIdx), bindIdx);
  assert.match(sendBlock, /userId/, 'payload includes userId');
  assert.match(sendBlock, /host/, 'payload includes host');
});

test('bindSealx merges account instead of replacing it', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /sealxSigner\.account = \{\s*userId(\s*,[^}]*)?\s*\}/, 'no full replacement');
  assert.match(src, /\.\.\.sealxSigner\.account/, 'merge spread present');
});

test('all four account assignments merge instead of replacing', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  // Guard every merge site (connect, bind, sign, signResponse), not just one,
  // so reverting any single site back to a bare replacement fails the test.
  const merges = src.match(/sealxSigner\.account\s*=\s*\{\s*\.\.\.sealxSigner\.account,\s*userId\b/g) ?? [];
  assert.equal(merges.length, 4, 'expected exactly 4 field-preserving merges');
  assert.doesNotMatch(src, /sealxSigner\.account = \{\s*userId\s*\}/, 'no bare { userId } replacement remains');
});
