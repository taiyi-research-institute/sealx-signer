import { test } from 'node:test';
import assert from 'node:assert/strict';
import CryptoJS from 'crypto-js';
import { mergeUserRecord, shouldPersistUser } from '../src/entries/background/utils/user-record.js';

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

test('create derives id as MD5(host:userId)', () => {
  const rec = mergeUserRecord(null, { userId: 'u1', host: 'a.com' });
  assert.equal(rec.id, CryptoJS.MD5('a.com:u1').toString());
});

test('update preserves existing id', () => {
  const existing = { id: 'k', userId: 'u1', host: 'a.com', pk: '0xold' };
  const rec = mergeUserRecord(existing, { userId: 'u1', host: 'a.com', pk: '0xnew' });
  assert.equal(rec.id, 'k');
});

test('email/userName passthrough: explicit empty clears, absent preserves, pk preserved', () => {
  const existing = { id: 'k', pk: '0xold', email: 'e', userName: 'n' };
  const rec = mergeUserRecord(existing, { email: '', userName: 'x' });
  assert.equal(rec.email, '', 'explicit empty clears email');
  assert.equal(rec.userName, 'x', 'provided userName applied');
  assert.equal(rec.pk, '0xold', 'pk untouched by no-pk update');
});

test('is pure: does not mutate the existing record', () => {
  const existing = { id: 'k', pk: '0xold' };
  const rec = mergeUserRecord(existing, { pk: '0xnew' });
  assert.equal(existing.pk, '0xold', 'original not mutated');
  assert.equal(rec.pk, '0xnew');
});

test('shouldPersistUser: create always persists', () => {
  assert.equal(shouldPersistUser(null, undefined), true);
  assert.equal(shouldPersistUser(null, {}), true);
});
test('shouldPersistUser: existing record with a pk update persists (bind fix)', () => {
  assert.equal(shouldPersistUser({ pk: '' }, { pk: '0xnew' }), true);
});
test('shouldPersistUser: existing record with email/userName update persists', () => {
  assert.equal(shouldPersistUser({ pk: 'x' }, { email: '' }), true);
  assert.equal(shouldPersistUser({ pk: 'x' }, { userName: 'n' }), true);
});
test('shouldPersistUser: no-op on existing record skips (LOGIN/CONNECT)', () => {
  assert.equal(shouldPersistUser({ pk: 'x' }, undefined), false);
  assert.equal(shouldPersistUser({ pk: 'x' }, {}), false);
});
