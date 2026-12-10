import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeUserRecord } from '../src/entries/background/utils/user-record.js';

test('creates a new record with pk', () => {
  const rec = mergeUserRecord(null, { userId: 'u1', host: 'a.com', pk: '0xabc' });
  assert.equal(rec.pk, '0xabc');
  assert.equal(rec.userId, 'u1');
  assert.equal(rec.host, 'a.com');
  assert.ok(rec.id);
});

test('updates pk on an existing record', () => {
  const existing = { id: 'k', userId: 'u1', host: 'a.com', pk: '', email: 'e' };
  const rec = mergeUserRecord(existing, { pk: '0xnew' });
  assert.equal(rec.pk, '0xnew');
  assert.equal(rec.email, 'e', 'other fields preserved');
});

test('does not clear pk when no pk provided', () => {
  const existing = { id: 'k', userId: 'u1', host: 'a.com', pk: '0xold' };
  const rec = mergeUserRecord(existing, {});
  assert.equal(rec.pk, '0xold');
});
