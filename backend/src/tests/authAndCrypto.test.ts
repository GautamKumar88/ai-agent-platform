import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  signOAuthState,
  verifyHmacSha256,
  verifyOAuthState,
  verifyPassword,
} from '../utils/crypto';
import { signAuthToken, verifyAuthToken } from '../services/authService';
import { intervalsOverlap, zonedDateTimeToUtc } from '../services/bookingService';

test('password hashing and timing-safe verification', () => {
  const hash = hashPassword('SuperSecretPass123!');
  assert.ok(hash.includes(':'));
  assert.equal(verifyPassword('SuperSecretPass123!', hash), true);
  assert.equal(verifyPassword('WrongPassword!', hash), false);
  assert.equal(verifyPassword('SuperSecretPass123!', 'malformed'), false);
});

test('AES-256-GCM secret encryption round-trip and tamper resistance', () => {
  const plaintext = 'ya29.a0AfH6SMC_test_google_token';
  const encrypted = encryptSecret(plaintext);
  assert.notEqual(encrypted, plaintext);
  assert.equal(decryptSecret(encrypted), plaintext);

  const parts = encrypted.split(':');
  parts[2] = parts[2].slice(0, -2) + 'ff';
  assert.throws(() => decryptSecret(parts.join(':')));
});

test('Meta WhatsApp X-Hub-Signature-256 HMAC verification', () => {
  const secret = 'whatsapp-app-secret-123';
  const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account' }), 'utf8');
  const validSig =
    'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  assert.equal(verifyHmacSha256(rawBody, validSig, secret), true);
  assert.equal(verifyHmacSha256(rawBody, 'sha256=deadbeef', secret), false);
  assert.equal(verifyHmacSha256(rawBody, undefined, secret), false);
});

test('OAuth state signing and verification', () => {
  const token = signOAuthState({ tenantId: '11111111-1111-1111-1111-111111111111', agentId: 'abc' });
  const parsed = verifyOAuthState<{ tenantId: string; agentId: string }>(token);
  assert.equal(parsed?.tenantId, '11111111-1111-1111-1111-111111111111');
  assert.equal(parsed?.agentId, 'abc');
  assert.equal(verifyOAuthState(`${token}tamper`), null);
});

test('JWT sign and verify round-trip', () => {
  const jwtToken = signAuthToken({
    userId: 'u-1',
    tenantId: 't-1',
    email: 'owner@example.com',
    fullName: 'Owner',
    role: 'owner',
    tenantName: 'Acme',
    tenantSlug: 'acme-1',
  });
  const ctx = verifyAuthToken(jwtToken);
  assert.equal(ctx.userId, 'u-1');
  assert.equal(ctx.tenantId, 't-1');
  assert.equal(ctx.role, 'owner');
});

test('half-open slot overlap math and timezone conversion', () => {
  const slot1Start = Date.parse('2027-01-10T10:00:00.000Z');
  const slot1End = Date.parse('2027-01-10T10:30:00.000Z');
  const adjacentStart = Date.parse('2027-01-10T10:30:00.000Z');
  const adjacentEnd = Date.parse('2027-01-10T11:00:00.000Z');
  const overlapStart = Date.parse('2027-01-10T10:15:00.000Z');
  const overlapEnd = Date.parse('2027-01-10T10:45:00.000Z');

  // Contiguous slots must NOT overlap
  assert.equal(intervalsOverlap(slot1Start, slot1End, adjacentStart, adjacentEnd), false);
  // Overlapping slot MUST overlap
  assert.equal(intervalsOverlap(slot1Start, slot1End, overlapStart, overlapEnd), true);

  // EST (UTC-5 in January) 09:00 -> 14:00Z
  const nyMorning = zonedDateTimeToUtc('2027-01-10', '09:00', 'America/New_York');
  assert.equal(nyMorning.toISOString(), '2027-01-10T14:00:00.000Z');
});
