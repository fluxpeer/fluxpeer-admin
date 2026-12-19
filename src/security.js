// SPDX-License-Identifier: BSD-3-Clause
// Pure security policy, conflict, freshness, and async stale-response helpers
// for fluxpeer-admin (D05).

export const DEFAULT_STALE_AFTER_SECONDS = 45

export const CONFIDENTIALITY_MODES = ['legacy', 'hybrid-preferred', 'hybrid-required']
export const TLS_LINK_MODES = ['legacy', 'verified-tls13', 'hybrid-preferred', 'hybrid-required']

/**
 * Monotonic request token guard so switching devices/networks or closing a drawer
 * immediately discards late async responses from prior targets.
 */
export function createAsyncGuard() {
  let seq = 0
  return {
    next() {
      seq += 1
      return seq
    },
    isCurrent(token) {
      return token === seq
    },
    invalidate() {
      seq += 1
      return seq
    },
  }
}

/**
 * Classify a peer's security observation freshness strictly into fresh / stale / unknown.
 * Never invents "fresh" when no security snapshot or timestamp is present.
 */
export function peerFreshness(livePeer, nowUnix) {
  const sec = livePeer?.security
  const observedAt = Number(sec?.observed_at_unix || 0)
  if (!sec || !Number.isFinite(observedAt) || observedAt <= 0) {
    return { status: 'unknown', age: null, staleAfter: DEFAULT_STALE_AFTER_SECONDS }
  }
  const staleAfter = Number(sec.stale_after_seconds) > 0
    ? Number(sec.stale_after_seconds)
    : DEFAULT_STALE_AFTER_SECONDS
  const age = Math.max(0, Math.floor(nowUnix - observedAt))
  if (age > staleAfter) {
    return { status: 'stale', age, staleAfter }
  }
  return { status: 'fresh', age, staleAfter }
}

/**
 * Summarize a peer's security dimensions without conflating peer confidentiality
 * with relay link security or ignoring policy revision drift.
 */
export function peerSecuritySummary(livePeer, requiredRevision, nowUnix) {
  const sec = livePeer?.security || null
  const freshness = peerFreshness(livePeer, nowUnix)
  const peerState = sec?.peer_confidentiality?.state || 'unknown'
  const peerReason = sec?.peer_confidentiality?.reason || null
  const relayState = sec?.relay_link?.state || null
  const relayGroup = sec?.relay_link?.kx_group || null
  const appliedRevision = sec?.applied_policy_revision != null ? String(sec.applied_policy_revision) : null
  const reqRev = requiredRevision != null && requiredRevision !== '' ? String(requiredRevision) : null
  const revisionMismatch = Boolean(reqRev && appliedRevision && reqRev !== appliedRevision)
  return {
    peerState,
    peerReason,
    relayState,
    relayGroup,
    appliedRevision,
    requiredRevision: reqRev,
    revisionMismatch,
    freshness,
  }
}

/**
 * Extract structured HTTP 412 / 428 / 422 / 501 / 404 details from security policy API errors.
 */
export function classifyPolicyError(err) {
  const status = err?.status || 0
  const body = err?.body || null
  const detail = (body && (body.error || body.message)) || err?.message || String(err)
  if (status === 412) {
    return {
      kind: 'conflict',
      status,
      message: detail || 'Policy changed concurrently (HTTP 412). Reload the latest revision before saving.',
      currentPolicy: body?.current_policy || null,
      currentEtag: err?.etag || body?.current_etag || '',
    }
  }
  if (status === 428) {
    return {
      kind: 'precondition_required',
      status,
      message: detail || 'Missing If-Match revision header (HTTP 428). Reload policy and retry.',
      currentPolicy: null,
      currentEtag: '',
    }
  }
  if (status === 422) {
    return {
      kind: 'validation',
      status,
      message: detail || 'Policy validation failed (HTTP 422).',
      currentPolicy: null,
      currentEtag: '',
    }
  }
  if (status === 501 || status === 404) {
    return {
      kind: 'unsupported',
      status,
      message: 'Security policy endpoint is not supported by this control server.',
      currentPolicy: null,
      currentEtag: '',
    }
  }
  return {
    kind: 'error',
    status,
    message: detail,
    currentPolicy: null,
    currentEtag: '',
  }
}

/**
 * Build the minimal PUT payload for ordinary device settings without ever touching
 * security policy fields.
 */
export function buildDeviceSettingsPayload(settings) {
  const body = {}
  if (settings.mtu !== '' && settings.mtu != null) body.mtu = Number(settings.mtu)
  const dns = String(settings.dnsStr || '').split(',').map((x) => x.trim()).filter(Boolean)
  if (dns.length) body.dns = dns
  const ep = String(settings.endpoint || '').trim()
  if (ep) body.endpoint = ep
  return body
}
