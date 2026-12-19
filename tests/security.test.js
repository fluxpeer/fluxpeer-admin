// SPDX-License-Identifier: BSD-3-Clause
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDeviceSettingsPayload,
  classifyPolicyError,
  createAsyncGuard,
  peerFreshness,
  peerSecuritySummary,
} from '../src/security.js'

test('peerFreshness distinguishes unknown, fresh, and stale observations honestly', () => {
  const now = 1_700_000_100
  assert.equal(peerFreshness(null, now).status, 'unknown')
  assert.equal(peerFreshness({ transport: 'direct' }, now).status, 'unknown')
  assert.equal(peerFreshness({ security: { observed_at_unix: 0 } }, now).status, 'unknown')

  const fresh = peerFreshness({ security: { observed_at_unix: now - 30, stale_after_seconds: 45 } }, now)
  assert.equal(fresh.status, 'fresh')
  assert.equal(fresh.age, 30)

  const stale = peerFreshness({ security: { observed_at_unix: now - 46, stale_after_seconds: 45 } }, now)
  assert.equal(stale.status, 'stale')
  assert.equal(stale.age, 46)
})

test('peerSecuritySummary keeps peer_confidentiality separate from relay_link and detects revision drift', () => {
  const now = 1_700_000_100
  const live = {
    security: {
      observed_at_unix: now - 10,
      stale_after_seconds: 45,
      applied_policy_revision: '4',
      peer_confidentiality: { state: 'blocked', reason: 'peer_hybrid_unsupported' },
      relay_link: { state: 'hybrid-active', kx_group: 'X25519MLKEM768' },
    },
  }
  const summary = peerSecuritySummary(live, '5', now)
  assert.equal(summary.peerState, 'blocked')
  assert.equal(summary.peerReason, 'peer_hybrid_unsupported')
  assert.equal(summary.relayState, 'hybrid-active')
  assert.equal(summary.requiredRevision, '5')
  assert.equal(summary.appliedRevision, '4')
  assert.equal(summary.revisionMismatch, true)
  assert.equal(summary.freshness.status, 'fresh')
})

test('classifyPolicyError differentiates 412 conflict, 428 precondition, 422 validation, and 501 unsupported', () => {
  assert.equal(classifyPolicyError({ status: 412, etag: '"rev-8"', body: { error: 'stale' } }).kind, 'conflict')
  assert.equal(classifyPolicyError({ status: 428, body: { error: 'missing if-match' } }).kind, 'precondition_required')
  assert.equal(classifyPolicyError({ status: 422, body: { error: 'invalid' } }).kind, 'validation')
  assert.equal(classifyPolicyError({ status: 501 }).kind, 'unsupported')
  assert.equal(classifyPolicyError({ status: 404 }).kind, 'unsupported')
})

test('createAsyncGuard discards late responses after switching devices or closing drawer', () => {
  const guard = createAsyncGuard()
  const devAToken = guard.next()
  assert.equal(guard.isCurrent(devAToken), true)
  const devBToken = guard.next()
  assert.equal(guard.isCurrent(devAToken), false)
  assert.equal(guard.isCurrent(devBToken), true)
  guard.invalidate()
  assert.equal(guard.isCurrent(devBToken), false)
})

test('buildDeviceSettingsPayload excludes all security policy fields', () => {
  const payload = buildDeviceSettingsPayload({
    mtu: '1400',
    dnsStr: '1.1.1.1, 8.8.8.8',
    endpoint: ' 203.0.113.5:51820 ',
    peer_confidentiality: 'hybrid-required',
  })
  assert.deepEqual(payload, {
    mtu: 1400,
    dns: ['1.1.1.1', '8.8.8.8'],
    endpoint: '203.0.113.5:51820',
  })
})
