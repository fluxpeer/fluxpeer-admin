<script>
  import { onMount } from 'svelte'
  import { Plus, Trash2, RefreshCw, LogOut, LogIn, Settings, UserPlus, KeyRound, History, Pencil, X, Copy, Activity, Network, Sun, Moon, Monitor, AlertTriangle, Shield } from '@lucide/svelte'
  import { api, joinToken } from './api.js'
  import {
    CONFIDENTIALITY_MODES,
    TLS_LINK_MODES,
    buildDeviceSettingsPayload,
    classifyPolicyError,
    createAsyncGuard,
    peerSecuritySummary,
  } from './security.js'
  import qrcode from 'qrcode-generator'
  import { t, LANGS, isRtl } from './i18n.js'
  import Mark from './Mark.svelte'

  let lang = $state(localStorage.getItem('fp_lang') || 'en')
  let theme = $state(localStorage.getItem('fp_theme') || 'system')
  let authed = $state(api.isAuthed())
  let username = $state('admin')
  let password = $state('')
  let loginError = $state(false)

  let me = $state('')
  let showSettings = $state(false)
  let admins = $state([])
  let oldPw = $state('')
  let newPw = $state('')
  let pwMsg = $state(null)
  let newAdminUser = $state('')
  let newAdminPass = $state('')
  let audit = $state([])

  let networks = $state([])
  let selected = $state(null)
  let devices = $state([])
  let stats = $state({}) // device_id → {rx,tx,updated_at}
  let rates = $state({}) // device_id → {down,up} bytes/s (realtime, from deltas)
  let prevStats = {} // non-reactive sample cache for rate computation
  let newNetName = $state('')
  let lastInvite = $state(null)
  let invites = $state([])
  let inviteExpiry = $state(60) // minutes; 0 = never
  let error = $state(null)
  let copied = $state('')

  // RF Modal state (replaces browser confirm/prompt)
  let modal = $state(null) // { kind: 'deleteNetwork' | 'revokeInvite', network?, invite?, confirmInput? }

  // Network security policy state (independent from device settings)
  let secPolicy = $state(null)
  let secEtag = $state('')
  let secDraft = $state({
    peer_confidentiality: 'legacy',
    peer_authentication: 'authenticated-classical',
    control_tls: 'legacy',
    relay_tls_when_used: 'legacy',
    max_offline_seconds: '',
  })
  let secSaving = $state(false)
  let secStatus = $state(null) // { kind: 'ok'|'conflict'|'unsupported'|'error', message, affectedDevices? }
  const netGuard = createAsyncGuard()

  // Detail drawer
  let drawer = $state(null) // the device object, or null
  const drawerGuard = createAsyncGuard()
  let tab = $state('overview')
  let cfg = $state(null) // device config (peers/allowed-ips)
  let dstats = $state(null) // device /stats (per-peer + totals)
  let sample = $state(null) // {rx,tx,at} for realtime-rate delta
  let rate = $state({ down: 0, up: 0 })
  let routePrefix = $state('')
  let routes = $state([]) // this device's subnet routes
  let settings = $state({ mtu: '', dnsStr: '', endpoint: '' }) // editable wg settings
  let settingsMsg = $state(null)

  // Join-token sharing
  let publicUrl = $state(localStorage.getItem('fp_public_url') || window.location.origin)
  let token = $derived(lastInvite && publicUrl ? joinToken(publicUrl, lastInvite.code) : '')

  const T = (k) => t(lang, k)
  const setLang = (l) => { lang = l; localStorage.setItem('fp_lang', l) }
  const setTheme = (m) => { theme = m; localStorage.setItem('fp_theme', m) }
  const fmtTime = (ts) => new Date(ts).toLocaleString()
  const NOW = () => Math.floor(Date.now() / 1000)

  $effect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = isRtl(lang) ? 'rtl' : 'ltr'
  })
  $effect(() => {
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.dataset.theme = theme
    } else {
      delete document.documentElement.dataset.theme
    }
  })

  function humanBytes(n) {
    n = Number(n) || 0
    const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
    let i = 0
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
    return i === 0 ? `${n} B` : `${n.toFixed(2)} ${u[i]}`
  }
  function humanRate(bps) {
    bps = Number(bps) || 0
    const u = ['B/s', 'KiB/s', 'MiB/s', 'GiB/s']
    let i = 0
    while (bps >= 1024 && i < u.length - 1) { bps /= 1024; i++ }
    return `${bps.toFixed(bps < 10 && i > 0 ? 1 : 0)} ${u[i]}`
  }
  function ago(unix) {
    if (!unix) return T('never')
    const d = NOW() - unix
    if (d < 0) return T('now')
    if (d < 60) return `${d}s`
    if (d < 3600) return `${Math.floor(d / 60)}m`
    if (d < 86400) return `${Math.floor(d / 3600)}h`
    return `${Math.floor(d / 86400)}d`
  }
  // A device is "online" if it reported stats within the last 30s (node up).
  const isOnline = (d) => { const s = stats[d.id]; return s && NOW() - s.updated_at < 30 }

  async function copyText(text, tag) {
    try { await navigator.clipboard.writeText(text); copied = tag; setTimeout(() => copied === tag && (copied = ''), 1500) } catch (e) { /* blocked */ }
  }
  function qrSvg(text) { const qr = qrcode(0, 'M'); qr.addData(text); qr.make(); return qr.createSvgTag({ margin: 2, scalable: true }) }

  async function signIn() {
    loginError = false
    try { const r = await api.login(username.trim(), password); password = ''; me = r.username; authed = true; loadNetworks() } catch (e) { loginError = true }
  }
  function signOut() {
    api.logout()
    netGuard.invalidate()
    drawerGuard.invalidate()
    authed = false; showSettings = false; networks = []; selected = null; devices = []; lastInvite = null; drawer = null; modal = null
    secPolicy = null; secEtag = ''; secStatus = null
  }

  async function guard(fn) {
    error = null
    try { await fn() } catch (e) { reportError(e) }
  }
  function reportError(e) {
    if (e.sessionExpired && !api.isAuthed()) { signOut(); return }
    error = friendlyError(e)
  }
  function friendlyError(e) {
    const s = String(e)
    if (s.includes('502') || s.includes('Failed to fetch')) return T('errUnreachable')
    return s
  }

  async function loadNetworks() { await guard(async () => { networks = await api.listNetworks() }) }
  async function createNetwork() {
    if (!newNetName.trim()) return
    await guard(async () => { await api.createNetwork(newNetName.trim()); newNetName = ''; await loadNetworks() })
  }
  function openDeleteNetworkModal() {
    if (!selected) return
    modal = { kind: 'deleteNetwork', network: selected, confirmInput: '' }
  }
  function openRevokeInviteModal(inv) {
    if (!selected) return
    modal = { kind: 'revokeInvite', network: selected, invite: inv }
  }
  async function submitModal() {
    if (!modal) return
    if (modal.kind === 'deleteNetwork') {
      const network = modal.network
      if (modal.confirmInput.trim() !== network.id) return
      modal = null
      await guard(async () => {
        await api.deleteNetwork(network.id)
        if (selected?.id === network.id) { selected = null; devices = []; invites = []; lastInvite = null; drawer = null }
        await loadNetworks()
      })
    } else if (modal.kind === 'revokeInvite') {
      const { network, invite } = modal
      modal = null
      await guard(async () => {
        await api.revokeInvite(network.id, invite.code)
        if (selected?.id === network.id) {
          invites = invites.filter((item) => item.code !== invite.code)
          if (lastInvite?.code === invite.code) lastInvite = null
        }
      })
    }
  }
  function applyPolicyToDraft(policy, etag) {
    secPolicy = policy
    secEtag = etag || ''
    secDraft = {
      peer_confidentiality: policy?.peer_confidentiality || 'legacy',
      peer_authentication: policy?.peer_authentication || 'authenticated-classical',
      control_tls: policy?.control_tls || 'legacy',
      relay_tls_when_used: policy?.relay_tls_when_used || 'legacy',
      max_offline_seconds: policy?.max_offline_seconds != null ? String(policy.max_offline_seconds) : '',
    }
  }
  async function loadSecurityPolicy(networkId, guardToken = null) {
    secStatus = null
    try {
      const { data, etag } = await api.getSecurityPolicy(networkId)
      if (guardToken != null && !netGuard.isCurrent(guardToken)) return
      const policy = data?.policy || data
      applyPolicyToDraft(policy, etag || (policy?.policy_revision != null ? `"rev-${policy.policy_revision}"` : ''))
    } catch (e) {
      if (guardToken != null && !netGuard.isCurrent(guardToken)) return
      if (e.sessionExpired && !api.isAuthed()) { signOut(); return }
      const info = classifyPolicyError(e)
      secPolicy = null
      secEtag = ''
      secStatus = { kind: info.kind, message: info.message }
    }
  }
  async function saveSecurityPolicy() {
    if (!selected || !secPolicy || secSaving) return
    const networkId = selected.id
    const tokenAtStart = netGuard.next()
    secSaving = true
    secStatus = null
    try {
      const maxOffline = String(secDraft.max_offline_seconds || '').trim()
      const payload = {
        schema_version: secPolicy.schema_version ?? 1,
        peer_confidentiality: secDraft.peer_confidentiality,
        peer_authentication: secDraft.peer_authentication,
        control_tls: secDraft.control_tls,
        relay_tls_when_used: secDraft.relay_tls_when_used,
        legacy_exceptions: secDraft.peer_confidentiality === 'hybrid-required' ? [] : (secPolicy.legacy_exceptions || []),
        ...(maxOffline !== '' ? { max_offline_seconds: Number(maxOffline) } : {}),
      }
      const { data, etag } = await api.putSecurityPolicy(networkId, payload, secEtag)
      if (!netGuard.isCurrent(tokenAtStart)) return
      const nextPolicy = data?.policy || data
      applyPolicyToDraft(nextPolicy, etag || (nextPolicy?.policy_revision != null ? `"rev-${nextPolicy.policy_revision}"` : secEtag))
      const affected = data?.affected_devices
      secStatus = {
        kind: 'ok',
        message: affected != null
          ? `Saved rev ${nextPolicy.policy_revision} (${affected} active device${affected === 1 ? '' : 's'} notified)`
          : `Saved rev ${nextPolicy.policy_revision}`,
      }
    } catch (e) {
      if (!netGuard.isCurrent(tokenAtStart)) return
      if (e.sessionExpired && !api.isAuthed()) { signOut(); return }
      const info = classifyPolicyError(e)
      secStatus = { kind: info.kind, message: info.message }
    } finally {
      if (netGuard.isCurrent(tokenAtStart)) secSaving = false
    }
  }

  async function selectNetwork(n) {
    const tokenAtStart = netGuard.next()
    drawerGuard.invalidate()
    selected = n; lastInvite = null; drawer = null; secPolicy = null; secEtag = ''; secStatus = null
    await guard(async () => {
      const devs = await api.listDevices(n.id)
      if (!netGuard.isCurrent(tokenAtStart)) return
      devices = devs
      await Promise.all([refreshStats(), loadInvites(), loadSecurityPolicy(n.id, tokenAtStart)])
    })
  }
  async function loadInvites() { if (!selected) return; try { invites = await api.listInvites(selected.id) } catch (e) { if (e.status === 401 || e.status === 403) reportError(e) } }
  function inviteStatus(inv) {
    if (inv.uses > 0 && (inv.max_uses == null || inv.uses >= inv.max_uses)) return 'used'
    if (inv.expires_at && NOW() >= inv.expires_at) return 'expired'
    return 'unused'
  }
  function until(unix) {
    const d = unix - NOW()
    if (d <= 0) return T('expired')
    if (d < 3600) return `${Math.ceil(d / 60)}m`
    if (d < 86400) return `${Math.floor(d / 3600)}h`
    return `${Math.floor(d / 86400)}d`
  }
  const expiryLabel = (inv) => (inv.expires_at ? `${T('expiresIn')} ${until(inv.expires_at)}` : T('noExpiry'))
  async function refreshStats() {
    if (!selected) return
    try {
      const rows = await api.networkStats(selected.id)
      const m = {}, nr = {}
      for (const r of rows) {
        m[r.device_id] = r
        const p = prevStats[r.device_id]
        if (p && r.updated_at > p.at) {
          const dt = r.updated_at - p.at
          nr[r.device_id] = { down: Math.max(0, (r.rx_bytes - p.rx) / dt), up: Math.max(0, (r.tx_bytes - p.tx) / dt) }
        } else if (rates[r.device_id]) nr[r.device_id] = rates[r.device_id]
        prevStats[r.device_id] = { rx: r.rx_bytes, tx: r.tx_bytes, at: r.updated_at }
      }
      stats = m
      rates = nr
    } catch (e) { if (e.status === 401 || e.status === 403) reportError(e) }
  }
  async function makeInvite() {
    if (!selected) return
    await guard(async () => {
      const expiresAt = inviteExpiry ? NOW() + inviteExpiry * 60 : null
      lastInvite = await api.createInvite(selected.id, 1, expiresAt)
      await loadInvites()
    })
  }
  async function revoke(d, ev) {
    ev?.stopPropagation()
    await guard(async () => { await api.revokeDevice(d.id); devices = await api.listDevices(selected.id) })
  }

  // --- drawer ---
  async function openDrawer(d) {
    const reqToken = drawerGuard.next()
    drawer = d; tab = 'overview'; cfg = null; dstats = null; sample = null; rate = { down: 0, up: 0 }; routePrefix = ''; routes = []
    settings = { mtu: '', dnsStr: '', endpoint: '' }; settingsMsg = null
    await guard(async () => {
      const [c, r, s] = await Promise.all([
        api.deviceConfig(d.id),
        api.deviceRoutes(d.id),
        api.deviceSettings(d.id),
      ])
      if (!drawerGuard.isCurrent(reqToken)) return
      cfg = c
      routes = r
      settings = { mtu: s.mtu ?? '', dnsStr: (s.dns || []).join(', '), endpoint: s.endpoint ?? '' }
    })
  }
  async function saveSettings() {
    if (!drawer) return
    const deviceId = drawer.id
    const reqToken = drawerGuard.next()
    settingsMsg = null
    await guard(async () => {
      const body = buildDeviceSettingsPayload(settings)
      await api.setDeviceSettings(deviceId, body)
      const nextCfg = await api.deviceConfig(deviceId)
      if (!drawerGuard.isCurrent(reqToken)) return
      cfg = nextCfg
      settingsMsg = { ok: true }
    })
  }
  function closeDrawer() { drawerGuard.invalidate(); drawer = null }
  async function approveRoute(r) { await guard(async () => { await api.approveRoute(r.id); routes = await api.deviceRoutes(drawer.id); cfg = await api.deviceConfig(drawer.id) }) }
  async function removeRoute(r) { await guard(async () => { await api.deleteRoute(r.id); routes = await api.deviceRoutes(drawer.id); cfg = await api.deviceConfig(drawer.id) }) }
  async function loadDeviceStats() {
    if (!drawer) return
    const deviceId = drawer.id
    try {
      const s = await api.deviceStats(deviceId)
      if (!drawer || drawer.id !== deviceId) return
      if (sample && s.updated_at > sample.at) {
        const dt = s.updated_at - sample.at
        rate = { down: (s.rx_bytes - sample.rx) / dt, up: (s.tx_bytes - sample.tx) / dt }
      }
      sample = { rx: s.rx_bytes, tx: s.tx_bytes, at: s.updated_at }
      dstats = s
    } catch (e) { if (e.status === 401 || e.status === 403) reportError(e) }
  }
  async function renameDevice() {
    const name = (drawer?.renameVal ?? '').trim()
    if (!name || name === drawer.name) { drawer.editing = false; drawer = drawer; return }
    await guard(async () => {
      const upd = await api.renameDevice(drawer.id, name)
      drawer.name = upd.name; drawer.editing = false; drawer = drawer
      devices = await api.listDevices(selected.id)
    })
  }
  async function advertise() {
    if (!routePrefix.trim() || !drawer) return
    await guard(async () => { await api.advertiseRoute(drawer.id, routePrefix.trim()); routePrefix = ''; routes = await api.deviceRoutes(drawer.id) })
  }
  let exitRoute = $derived(routes.find((r) => r.prefix === '0.0.0.0/0'))
  async function setAsExit() {
    if (!drawer) return
    await guard(async () => {
      let r = exitRoute || (await api.advertiseRoute(drawer.id, '0.0.0.0/0'))
      if (r && r.id && !r.approved) await api.approveRoute(r.id)
      routes = await api.deviceRoutes(drawer.id)
      cfg = await api.deviceConfig(drawer.id)
    })
  }
  async function unsetExit() {
    if (!drawer || !exitRoute) return
    await guard(async () => { await api.deleteRoute(exitRoute.id); routes = await api.deviceRoutes(drawer.id); cfg = await api.deviceConfig(drawer.id) })
  }

  function wgConf(d, c) {
    if (!c) return ''
    const lines = ['[Interface]', `# device: ${d.name}`]
    const addrs = [c.address_v4 && `${c.address_v4}/32`, c.address_v6 && `${c.address_v6}/128`].filter(Boolean)
    if (addrs.length) lines.push(`Address = ${addrs.join(', ')}`)
    lines.push(`PublicKey = ${d.wg_public_key}`)
    for (const p of c.peers || []) {
      lines.push('', '[Peer]', `PublicKey = ${p.wg_public_key}`)
      if (p.allowed_ips?.length) lines.push(`AllowedIPs = ${p.allowed_ips.join(', ')}`)
      if (p.endpoints?.length) lines.push(`Endpoint = ${p.endpoints[0]}`)
    }
    return lines.join('\n')
  }
  function peerRows(c, s) {
    const byKey = {}
    for (const p of (s?.peers || [])) byKey[p.public_key] = p
    return (c?.peers || []).map((p) => ({ ...p, live: byKey[p.wg_public_key] || null }))
  }

  async function openSettings() {
    showSettings = !showSettings; pwMsg = null
    if (showSettings) {
      if (!me) await guard(async () => { me = (await api.me()).username })
      await guard(async () => { admins = await api.listAdmins() })
      await guard(async () => { audit = await api.listAudit() })
    }
  }
  async function changePassword() {
    pwMsg = null
    if (!oldPw || newPw.length < 4) { pwMsg = { ok: false }; return }
    try { await api.changePassword(oldPw, newPw); oldPw = ''; newPw = ''; pwMsg = { ok: true }; signOut() } catch (e) { pwMsg = { ok: false } }
  }
  async function addAdmin() {
    if (!newAdminUser.trim() || newAdminPass.length < 4) return
    await guard(async () => { await api.createAdmin(newAdminUser.trim(), newAdminPass); newAdminUser = ''; newAdminPass = ''; admins = await api.listAdmins() })
  }
  async function removeAdmin(u) { await guard(async () => { await api.deleteAdmin(u); admins = await api.listAdmins() }) }

  onMount(() => {
    if (api.isAuthed()) { loadNetworks(); api.me().then((r) => (me = r.username)).catch(reportError) }
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (modal) modal = null
        else if (drawer) closeDrawer()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  $effect(() => {
    if (!selected || !authed) return
    const id = setInterval(refreshStats, 2000)
    return () => clearInterval(id)
  })
  $effect(() => {
    if (!drawer || (tab !== 'traffic' && tab !== 'peers')) return
    loadDeviceStats()
    const id = setInterval(loadDeviceStats, 2000)
    return () => clearInterval(id)
  })
</script>

{#snippet themeSwitch()}
  <div class="inline-flex items-center gap-0.5 rounded-[6px] border border-line-soft bg-surface p-0.5 text-xs" role="group" aria-label="Theme">
    <button class="inline-flex items-center gap-1 rounded-[4px] px-2 py-1 transition-colors {theme === 'system' ? 'bg-card text-fg font-semibold border border-line' : 'text-muted hover:text-fg'}" onclick={() => setTheme('system')} title={T('themeSystem')}><Monitor size={13} /></button>
    <button class="inline-flex items-center gap-1 rounded-[4px] px-2 py-1 transition-colors {theme === 'light' ? 'bg-card text-fg font-semibold border border-line' : 'text-muted hover:text-fg'}" onclick={() => setTheme('light')} title={T('themeLight')}><Sun size={13} /></button>
    <button class="inline-flex items-center gap-1 rounded-[4px] px-2 py-1 transition-colors {theme === 'dark' ? 'bg-card text-fg font-semibold border border-line' : 'text-muted hover:text-fg'}" onclick={() => setTheme('dark')} title={T('themeDark')}><Moon size={13} /></button>
  </div>
{/snippet}

{#snippet langSwitch()}
  <select
    aria-label="Language"
    class="h-8 rounded-lg border border-input-border bg-input px-2.5 text-xs text-fg"
    value={lang}
    onchange={(e) => setLang(e.currentTarget.value)}
  >
    {#each LANGS as l}
      <option value={l.code}>{l.label}</option>
    {/each}
  </select>
{/snippet}

{#snippet chip(text, kind)}
  <span class="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-medium
    {kind === 'ok' ? 'bg-ok-bg text-ok' : kind === 'warn' ? 'bg-warn-bg text-warn' : kind === 'danger' ? 'bg-danger-bg text-danger' : 'border border-line-strong bg-surface text-fg'}">{text}</span>
{/snippet}

{#if !authed}
  <main class="mx-auto flex min-h-screen max-w-sm flex-col justify-center p-8 font-sans">
    <div class="mb-5 flex items-center gap-2">
      <h1 class="flex items-center gap-2 text-xl font-semibold text-fg"><Mark size={26} /> fluxpeer</h1>
      <div class="ms-auto flex items-center gap-2">{@render themeSwitch()}{@render langSwitch()}</div>
    </div>
    <div class="rounded-[10px] border border-line bg-card p-6">
      <h2 class="mb-1 text-[17px] font-semibold text-fg">{T('signInTitle')}</h2>
      <p class="mb-4 text-[13px] text-muted">{T('signInHint')}</p>
      <input class="mb-3 h-10 w-full rounded-lg border border-input-border bg-input px-3 text-sm text-fg" placeholder={T('username')} bind:value={username} onkeydown={(e) => e.key === 'Enter' && signIn()} />
      <input type="password" class="mb-3 h-10 w-full rounded-lg border border-input-border bg-input px-3 text-sm text-fg" placeholder={T('password')} bind:value={password} onkeydown={(e) => e.key === 'Enter' && signIn()} />
      {#if loginError}<p class="mb-3 rounded-[6px] bg-danger-bg px-3 py-2 text-[13px] text-danger">{T('wrongPassword')}</p>{/if}
      <button class="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-on-primary hover:bg-primary-hover" onclick={signIn}>
        <LogIn size={15} /> {T('signIn')}
      </button>
    </div>
  </main>
{:else}
  <div class="min-h-screen bg-bg text-fg font-sans">
    <header class="border-b border-line bg-bg">
      <div class="mx-auto flex h-16 max-w-6xl items-center gap-3 px-6 md:px-8">
        <h1 class="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-fg"><Mark size={26} /> fluxpeer <span class="text-[13px] font-normal text-muted">admin</span></h1>
        {#if me}<span class="rounded-lg border border-line-strong bg-surface px-2 py-0.5 text-xs text-fg">{me}</span>{/if}
        <div class="ms-auto flex items-center gap-2">
          {@render themeSwitch()}
          {@render langSwitch()}
          <button class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-card px-3 text-[13px] font-medium text-fg hover:bg-selected" onclick={openSettings}><Settings size={14} /> {T('settings')}</button>
          <button class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-3 text-[13px] font-medium text-fg hover:bg-selected" onclick={signOut}><LogOut size={14} /> {T('logout')}</button>
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-6xl p-6 md:p-8">
      {#if error}
        <div class="mb-5 flex items-center gap-2 rounded-[6px] bg-danger-bg px-3.5 py-2.5 text-[13px] text-danger">
          <AlertTriangle size={15} class="shrink-0" />
          <span class="flex-1">{error}</span>
          <button class="text-xs font-medium text-fg hover:underline" onclick={() => (error = null)}>{T('close')}</button>
        </div>
      {/if}

      {#if showSettings}
        <section class="mb-6 rounded-[10px] border border-line bg-card p-5">
          <div class="grid gap-6 md:grid-cols-2">
            <div>
              <h3 class="mb-3 flex items-center gap-1.5 text-[15px] font-semibold"><KeyRound size={15} /> {T('changePassword')}</h3>
              <input type="password" class="mb-2 h-9 w-full rounded-lg border border-input-border bg-input px-3 text-sm" placeholder={T('currentPassword')} bind:value={oldPw} />
              <input type="password" class="mb-3 h-9 w-full rounded-lg border border-input-border bg-input px-3 text-sm" placeholder={T('newPassword')} bind:value={newPw} />
              <button class="h-8 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-on-primary hover:bg-primary-hover" onclick={changePassword}>{T('save')}</button>
              {#if pwMsg}<p class="mt-2 text-[13px] {pwMsg.ok ? 'text-ok' : 'text-danger'}">{pwMsg.ok ? T('passwordChanged') : T('passwordError')}</p>{/if}
            </div>
            <div>
              <h3 class="mb-3 flex items-center gap-1.5 text-[15px] font-semibold"><UserPlus size={15} /> {T('admins')}</h3>
              <ul class="mb-3 divide-y divide-line rounded-lg border border-line">
                {#each admins as a (a)}
                  <li class="flex items-center gap-2 px-3 py-2 text-sm">
                    <span class="font-medium">{a}</span>
                    {#if a === me}<span class="text-xs text-muted">({T('you')})</span>{/if}
                    {#if a !== me}<button class="ms-auto text-xs font-medium text-danger hover:underline" onclick={() => removeAdmin(a)}>{T('remove')}</button>{/if}
                  </li>
                {/each}
              </ul>
              <div class="flex flex-wrap gap-2">
                <input class="h-9 min-w-0 flex-1 rounded-lg border border-input-border bg-input px-3 text-sm" placeholder={T('username')} bind:value={newAdminUser} />
                <input type="password" class="h-9 min-w-0 flex-1 rounded-lg border border-input-border bg-input px-3 text-sm" placeholder={T('password')} bind:value={newAdminPass} />
                <button class="inline-flex h-9 items-center gap-1 rounded-lg border border-line-strong bg-card px-3 text-[13px] font-medium hover:bg-selected" onclick={addAdmin}><Plus size={14} /> {T('addAdmin')}</button>
              </div>
            </div>
          </div>
          <div class="mt-6 border-t border-line pt-5">
            <h3 class="mb-2.5 flex items-center gap-1.5 text-[15px] font-semibold"><History size={15} /> {T('auditLog')}</h3>
            <ul class="max-h-64 divide-y divide-line overflow-auto rounded-lg border border-line bg-bg text-xs">
              {#each audit as e (e.ts + e.action + e.actor)}
                <li class="flex gap-3 px-3 py-2"><span class="whitespace-nowrap font-mono text-muted" dir="ltr">{fmtTime(e.ts)}</span><span class="font-medium text-fg">{e.actor}</span><span class="truncate text-muted">{e.action}</span></li>
              {/each}
            </ul>
          </div>
        </section>
      {/if}

      <div class="grid gap-6 md:grid-cols-[264px_1fr]">
        <!-- Networks sidebar -->
        <aside class="rounded-[10px] border border-line-nav bg-nav p-3.5">
          <div class="mb-3 flex items-center gap-2">
            <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">{T('networks')}</h2>
            <button class="ms-auto inline-flex h-7 items-center gap-1 rounded-lg bg-surface px-2 text-xs font-medium text-fg hover:bg-selected" onclick={loadNetworks}><RefreshCw size={12} /> {T('refresh')}</button>
          </div>
          <div class="mb-3 flex gap-1.5">
            <input class="h-9 min-w-0 flex-1 rounded-lg border border-input-border bg-input px-2.5 text-sm text-fg" placeholder={T('newNetwork')} bind:value={newNetName} onkeydown={(e) => e.key === 'Enter' && createNetwork()} />
            <button class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary hover:bg-primary-hover" title={T('create')} onclick={createNetwork}><Plus size={16} /></button>
          </div>
          <ul class="space-y-1">
            {#each networks as n (n.id)}
              <li>
                <button class="flex w-full flex-col items-start rounded-lg border px-3 py-2 text-start transition-colors {selected?.id === n.id ? 'border-focus/20 bg-selected text-primary font-semibold' : 'border-transparent bg-transparent text-fg hover:bg-surface'}" onclick={() => selectNetwork(n)}>
                  <span class="text-sm">{n.name}</span>
                  <span class="font-mono text-xs font-normal text-muted" dir="ltr">{n.ipv4_pool}</span>
                </button>
              </li>
            {:else}
              <li class="rounded-lg border border-line bg-card p-3 text-center text-[13px] text-muted">{T('noNetworks')}</li>
            {/each}
          </ul>
        </aside>

        <!-- Devices main column -->
        {#if selected}
          <section class="min-w-0">
            <div class="mb-4 flex flex-wrap items-center gap-2">
              <h2 class="text-lg font-semibold text-fg">{selected.name}</h2>
              <span class="rounded-lg border border-line-strong bg-surface px-2 py-0.5 font-mono text-xs text-muted" dir="ltr">{selected.ipv4_pool}</span>
              <button class="ms-auto inline-flex h-8 items-center rounded-lg bg-danger-bg px-2.5 text-xs font-medium text-danger hover:opacity-90" onclick={openDeleteNetworkModal}>{T('deleteNetwork')}</button>
              <label class="flex items-center gap-1.5 text-xs text-muted">{T('expiry')}
                <select class="h-8 rounded-lg border border-input-border bg-input px-2 text-xs text-fg" bind:value={inviteExpiry}>
                  <option value={60}>{T('min60')}</option>
                  <option value={1440}>{T('hours24')}</option>
                  <option value={10080}>{T('days7')}</option>
                  <option value={0}>{T('noExpiry')}</option>
                </select>
              </label>
              <button class="h-8 rounded-lg bg-primary px-3 text-[13px] font-medium text-on-primary hover:bg-primary-hover" onclick={makeInvite}>{T('generateInvite')}</button>
            </div>

            <div class="mb-4 rounded-[10px] border border-line bg-card p-4">
              <div class="mb-3 flex flex-wrap items-center gap-2">
                <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted"><Shield size={13} /> Security Policy</h3>
                {#if secPolicy}
                  <span class="rounded-lg border border-line-strong bg-surface px-2 py-0.5 font-mono text-[11px] text-muted" dir="ltr">rev {secPolicy.policy_revision}</span>
                  {#if secEtag}<span class="font-mono text-[11px] text-muted" dir="ltr">ETag {secEtag}</span>{/if}
                {/if}
                <button class="ms-auto inline-flex h-7 items-center gap-1 rounded-lg bg-surface px-2 text-xs font-medium text-fg hover:bg-selected" onclick={() => selected && loadSecurityPolicy(selected.id)}><RefreshCw size={12} /> {T('refresh')}</button>
              </div>
              {#if secPolicy}
                <div class="grid gap-3 md:grid-cols-3">
                  <label class="block text-xs text-muted">peer_confidentiality
                    <select class="mt-1 h-9 w-full rounded-lg border border-input-border bg-input px-2.5 text-xs text-fg" bind:value={secDraft.peer_confidentiality}>
                      {#each CONFIDENTIALITY_MODES as m}<option value={m}>{m}</option>{/each}
                    </select>
                  </label>
                  <label class="block text-xs text-muted">control_tls
                    <select class="mt-1 h-9 w-full rounded-lg border border-input-border bg-input px-2.5 text-xs text-fg" bind:value={secDraft.control_tls}>
                      {#each TLS_LINK_MODES as m}<option value={m}>{m}</option>{/each}
                    </select>
                  </label>
                  <label class="block text-xs text-muted">relay_tls_when_used
                    <select class="mt-1 h-9 w-full rounded-lg border border-input-border bg-input px-2.5 text-xs text-fg" bind:value={secDraft.relay_tls_when_used}>
                      {#each TLS_LINK_MODES as m}<option value={m}>{m}</option>{/each}
                    </select>
                  </label>
                </div>
                <div class="mt-3 flex flex-wrap items-center gap-2">
                  <button class="h-8 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-on-primary hover:bg-primary-hover disabled:opacity-45" disabled={secSaving} onclick={saveSecurityPolicy}>{T('save')}</button>
                  <span class="text-[11px] text-muted">peer_authentication: <code class="font-mono text-fg" dir="ltr">{secDraft.peer_authentication}</code> (PQ identity unsupported)</span>
                </div>
              {/if}
              {#if secStatus}
                <div class="mt-3 flex flex-wrap items-center gap-2 rounded-[6px] px-3 py-2 text-xs {secStatus.kind === 'ok' ? 'bg-ok-bg text-ok' : secStatus.kind === 'unsupported' ? 'border border-line bg-surface text-muted' : 'bg-danger-bg text-danger'}">
                  <span class="flex-1">{secStatus.message}</span>
                  {#if secStatus.kind === 'conflict' || secStatus.kind === 'precondition_required'}
                    <button class="rounded-lg border border-line-strong bg-card px-2.5 py-1 text-xs font-medium text-fg hover:bg-selected" onclick={() => selected && loadSecurityPolicy(selected.id)}>Reload Latest</button>
                  {/if}
                </div>
              {/if}
            </div>

            {#if invites.length}
              <div class="mb-4 rounded-[10px] border border-line bg-card p-4">
                <h3 class="mb-2.5 text-xs font-semibold uppercase tracking-wide text-muted">{T('activeInvites')} · {T('singleUse')}</h3>
                <ul class="max-h-44 divide-y divide-line overflow-auto text-xs">
                  {#each invites as inv (inv.code)}
                    <li class="flex items-center gap-2 py-2">
                      <code class="font-mono text-muted" dir="ltr">{inv.code.slice(0, 12)}…</code>
                      {#if inviteStatus(inv) === 'used'}{@render chip(T('used'), 'neutral')}
                      {:else if inviteStatus(inv) === 'expired'}{@render chip(T('expired'), 'danger')}
                      {:else}{@render chip(T('unused'), 'ok')}{/if}
                      <span class="ms-auto text-muted">{expiryLabel(inv)}</span>
                      <button class="rounded-lg bg-danger-bg px-2 py-1 text-xs font-medium text-danger hover:opacity-90" onclick={() => openRevokeInviteModal(inv)}>{T('revoke')}</button>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}

            {#if lastInvite}
              <div class="mb-4 rounded-[10px] border border-line bg-card p-4">
                <h3 class="mb-2 text-[15px] font-semibold text-fg">{T('inviteShare')}</h3>
                <label class="mb-1 block text-xs text-muted">{T('publicUrl')}
                  <input dir="ltr" class="mt-1 h-9 w-full rounded-lg border border-input-border bg-input px-3 font-mono text-sm text-fg" value={publicUrl} oninput={(e) => { publicUrl = e.target.value; localStorage.setItem('fp_public_url', publicUrl) }} />
                </label>
                <p class="mb-3 text-xs text-muted">{T('publicUrlHint')}</p>
                <div class="flex flex-wrap items-start gap-4">
                  <div class="h-36 w-36 shrink-0 rounded-lg border border-line bg-white p-1.5">{@html qrSvg(token)}</div>
                  <div class="min-w-0 flex-1">
                    <p class="mb-1.5 text-xs text-muted">{T('joinCommand')}</p>
                    <div class="mb-3 flex items-start gap-2">
                      <code dir="ltr" class="block min-w-0 flex-1 break-all rounded-lg border border-line bg-bg px-2.5 py-2 font-mono text-xs text-fg">sudo fluxpeer join {token}</code>
                      <button class="h-8 shrink-0 rounded-lg border border-line-strong bg-card px-2.5 text-xs font-medium text-fg hover:bg-selected" onclick={() => copyText('sudo fluxpeer join ' + token, 'cmd')}>{copied === 'cmd' ? T('copied') : T('copy')}</button>
                    </div>
                    <p class="text-xs text-muted">{T('inviteCode')}: <code dir="ltr" class="font-mono text-fg">{lastInvite.code}</code> · {T('expiresUses')} {lastInvite.max_uses ?? '∞'}</p>
                  </div>
                </div>
              </div>
            {/if}

            <div class="overflow-hidden rounded-[10px] border border-line bg-card">
              <table class="w-full text-sm">
                <thead class="border-b border-line bg-nav text-start text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th class="px-3.5 py-2.5 text-start font-medium">{T('devices')}</th>
                    <th class="px-3.5 py-2.5 text-start font-medium">{T('address')}</th>
                    <th class="px-3.5 py-2.5 text-start font-medium">{T('status')}</th>
                    <th class="px-3.5 py-2.5 text-end font-medium">{T('traffic')}</th>
                    <th class="px-3.5 py-2.5"></th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-line">
                  {#each devices as d (d.id)}
                    <tr class="cursor-pointer transition-colors hover:bg-surface" onclick={() => openDrawer(d)}>
                      <td class="px-3.5 py-2.5 font-medium text-fg">{d.name}</td>
                      <td class="px-3.5 py-2.5 font-mono text-xs text-muted" dir="ltr">{d.address_v4 ?? '—'}</td>
                      <td class="px-3.5 py-2.5">
                        {#if d.status !== 'active'}{@render chip(T('revoked'), 'danger')}
                        {:else if isOnline(d)}{@render chip(T('online'), 'ok')}
                        {:else}{@render chip(T('offline'), 'neutral')}{/if}
                      </td>
                      <td class="px-3.5 py-2.5 text-end font-mono text-xs" dir="ltr">
                        {#if stats[d.id]}
                          <div class="text-muted">↓{humanBytes(stats[d.id].rx_bytes)} ↑{humanBytes(stats[d.id].tx_bytes)}</div>
                          {#if rates[d.id] && (rates[d.id].down || rates[d.id].up)}<div class="text-info">↓{humanRate(rates[d.id].down)} ↑{humanRate(rates[d.id].up)}</div>{/if}
                        {:else}<span class="text-muted">—</span>{/if}
                      </td>
                      <td class="px-3.5 py-2.5 text-end">
                        {#if d.status === 'active'}<button class="rounded-lg p-1.5 text-danger hover:bg-danger-bg" title={T('revoke')} onclick={(e) => revoke(d, e)}><Trash2 size={15} /></button>{/if}
                      </td>
                    </tr>
                  {:else}
                    <tr><td colspan="5" class="px-4 py-10 text-center text-[13px] text-muted">{T('noDevices')}</td></tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </section>
        {:else}
          <section class="flex flex-col items-center justify-center rounded-[10px] border border-line bg-card px-8 py-16 text-center">
            <div class="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-surface text-muted">
              <Network size={20} />
            </div>
            <h2 class="text-[17px] font-semibold text-fg">{T('selectNetworkTitle')}</h2>
            <p class="mt-1 max-w-sm text-[13px] text-muted">{T('selectNetworkHint')}</p>
          </section>
        {/if}
      </div>
    </main>
  </div>

  <!-- RF Confirmation Modal -->
  {#if modal}
    <div class="fixed inset-0 z-40 flex items-center justify-center p-4" style="background: var(--rf-scrim)" onclick={() => (modal = null)} role="presentation">
      <div class="rf-elevated w-full max-w-[480px] rounded-xl border border-overlay-border bg-overlay p-6 font-sans" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.key === 'Escape' && (modal = null)} role="dialog" aria-modal="true">
        <div class="mb-3 flex items-center justify-between gap-2">
          <h2 class="text-[17px] font-semibold text-fg">
            {modal.kind === 'deleteNetwork' ? T('deleteNetwork') : T('revoke')}
          </h2>
          <button class="rounded-lg p-1 text-muted hover:bg-surface hover:text-fg" onclick={() => (modal = null)} aria-label={T('close')}><X size={18} /></button>
        </div>
        {#if modal.kind === 'deleteNetwork'}
          <p class="mb-3 text-[13px] text-muted">{T('deleteNetworkWarning')} <strong class="text-fg">{modal.network.name}</strong></p>
          <label class="mb-4 block text-xs text-muted">
            {T('confirmNetworkId')} <code dir="ltr" class="font-mono text-fg">{modal.network.id}</code>
            <input dir="ltr" class="mt-1.5 h-9 w-full rounded-lg border border-input-border bg-input px-3 font-mono text-sm text-fg" bind:value={modal.confirmInput} onkeydown={(e) => e.key === 'Enter' && submitModal()} />
          </label>
          <div class="flex justify-end gap-2">
            <button class="h-8 rounded-lg border border-line-strong bg-card px-3.5 text-[13px] font-medium text-fg hover:bg-selected" onclick={() => (modal = null)}>{T('cancel')}</button>
            <button class="h-8 rounded-lg bg-danger px-3.5 text-[13px] font-medium text-on-danger disabled:opacity-45" disabled={modal.confirmInput.trim() !== modal.network.id} onclick={submitModal}>{T('deleteNetwork')}</button>
          </div>
        {:else}
          <p class="mb-5 text-[13px] text-muted">{T('revokeInviteWarning')} <code dir="ltr" class="font-mono text-fg">{modal.invite.code.slice(0, 12)}…</code></p>
          <div class="flex justify-end gap-2">
            <button class="h-8 rounded-lg border border-line-strong bg-card px-3.5 text-[13px] font-medium text-fg hover:bg-selected" onclick={() => (modal = null)}>{T('cancel')}</button>
            <button class="h-8 rounded-lg bg-danger px-3.5 text-[13px] font-medium text-on-danger" onclick={submitModal}>{T('revoke')}</button>
          </div>
        {/if}
      </div>
    </div>
  {/if}

  <!-- RF Right Inspector Drawer (420px) -->
  {#if drawer}
    <div class="fixed inset-0 z-20" style="background: var(--rf-scrim)" onclick={closeDrawer} role="presentation"></div>
    <aside class="rf-elevated fixed inset-y-0 end-0 z-30 w-full max-w-[420px] overflow-y-auto border-s border-line-strong bg-overlay p-5 font-sans">
      <div class="mb-4 flex items-center gap-2 border-b border-line pb-4">
        {#if drawer.editing}
          <input class="h-9 min-w-0 flex-1 rounded-lg border border-input-border bg-input px-2.5 text-base font-semibold text-fg" bind:value={drawer.renameVal} onkeydown={(e) => e.key === 'Enter' && renameDevice()} />
          <button class="h-8 rounded-lg bg-primary px-2.5 text-xs font-medium text-on-primary" onclick={renameDevice}>{T('save')}</button>
          <button class="h-8 rounded-lg border border-line-strong bg-card px-2.5 text-xs text-fg" onclick={() => { drawer.editing = false; drawer = drawer }}>{T('cancel')}</button>
        {:else}
          <h2 class="text-lg font-semibold text-fg">{drawer.name}</h2>
          <button class="rounded-lg p-1 text-muted hover:bg-surface hover:text-fg" title={T('rename')} onclick={() => { drawer.renameVal = drawer.name; drawer.editing = true; drawer = drawer }}><Pencil size={15} /></button>
          {#if drawer.status === 'active' && isOnline(drawer)}{@render chip(T('online'), 'ok')}{/if}
        {/if}
        <button class="ms-auto rounded-lg p-1 text-muted hover:bg-surface hover:text-fg" title={T('close')} onclick={closeDrawer}><X size={18} /></button>
      </div>

      <div class="mb-5 grid grid-cols-4 gap-0.5 rounded-[6px] border border-line-soft bg-surface p-0.5 text-xs">
        {#each [['overview', T('overview')], ['config', T('config')], ['traffic', T('traffic')], ['peers', T('peers')]] as [id, label]}
          <button class="rounded-[4px] px-2 py-1.5 transition-colors {tab === id ? 'border border-line bg-card font-semibold text-fg' : 'text-muted hover:text-fg'}" onclick={() => (tab = id)}>{label}</button>
        {/each}
      </div>

      {#if tab === 'overview'}
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-sm">
          <dt class="text-muted">{T('deviceId')}</dt><dd class="font-mono text-xs" dir="ltr">{drawer.id}</dd>
          <dt class="text-muted">{T('publicKey')}</dt>
          <dd class="flex min-w-0 items-center gap-2"><code dir="ltr" class="break-all font-mono text-xs">{drawer.wg_public_key}</code><button class="shrink-0 rounded-lg bg-surface px-2 py-0.5 text-[11px] font-medium text-fg hover:bg-selected" onclick={() => copyText(drawer.wg_public_key, 'pk')}>{copied === 'pk' ? T('copied') : T('copy')}</button></dd>
          <dt class="text-muted">{T('overlayV4')}</dt><dd class="font-mono text-xs" dir="ltr">{drawer.address_v4 ?? '—'}</dd>
          <dt class="text-muted">{T('overlayV6')}</dt><dd class="font-mono text-xs" dir="ltr">{drawer.address_v6 ?? '—'}</dd>
          <dt class="text-muted">{T('status')}</dt><dd>{T(drawer.status)}</dd>
        </dl>
      {:else if tab === 'config'}
        <h3 class="mb-2.5 text-sm font-semibold text-fg">{T('editableSettings')}</h3>
        <div class="space-y-2.5">
          <label class="block text-xs text-muted">{T('mtu')}
            <input type="number" dir="ltr" class="mt-1 h-9 w-full rounded-lg border border-input-border bg-input px-3 text-sm text-fg" bind:value={settings.mtu} placeholder="1420" />
          </label>
          <label class="block text-xs text-muted">{T('dns')}
            <input dir="ltr" class="mt-1 h-9 w-full rounded-lg border border-input-border bg-input px-3 text-sm text-fg" bind:value={settings.dnsStr} placeholder="1.1.1.1, 8.8.8.8" />
          </label>
          <label class="block text-xs text-muted">{T('endpointOverride')}
            <input dir="ltr" class="mt-1 h-9 w-full rounded-lg border border-input-border bg-input px-3 font-mono text-sm text-fg" bind:value={settings.endpoint} placeholder="203.0.113.5:51820" />
          </label>
          <div class="flex items-center gap-2 pt-1">
            <button class="h-8 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-on-primary hover:bg-primary-hover" onclick={saveSettings}>{T('save')}</button>
            {#if settingsMsg?.ok}<span class="text-xs font-medium text-ok">{T('saved')}</span>{/if}
            <span class="ms-auto text-xs text-muted">{T('keepaliveAuto')}</span>
          </div>
        </div>

        <h3 class="mb-2.5 mt-6 text-sm font-semibold text-fg">{T('routes')} · AllowedIPs</h3>
        {#if routes.length}
          <ul class="mb-2.5 divide-y divide-line rounded-lg border border-line text-xs">
            {#each routes as r (r.id)}
              <li class="flex items-center gap-2 px-3 py-2">
                <code class="font-mono" dir="ltr">{r.prefix}</code>
                {#if r.approved}{@render chip(T('approved'), 'ok')}{:else}{@render chip(T('pending'), 'warn')}{/if}
                <span class="ms-auto flex gap-3">
                  {#if !r.approved}<button class="font-medium text-ok hover:underline" onclick={() => approveRoute(r)}>{T('approve')}</button>{/if}
                  <button class="font-medium text-danger hover:underline" onclick={() => removeRoute(r)}>{T('remove')}</button>
                </span>
              </li>
            {/each}
          </ul>
        {/if}
        <div class="mb-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
          <span class="font-medium text-fg">{T('exitNode')}</span>
          <span class="text-xs text-muted">{T('exitNodeHint')}</span>
          {#if exitRoute && exitRoute.approved}
            {@render chip(T('enabled'), 'ok')}
            {#if cfg && typeof cfg.self_exit === 'boolean'}
              <span class="text-xs {cfg.self_exit ? 'text-ok' : 'text-muted'}">{cfg.self_exit ? T('exitEffective') : T('exitNotEffective')}</span>
            {/if}
            <button class="ms-auto h-7 rounded-lg bg-danger-bg px-2.5 text-xs font-medium text-danger hover:opacity-90" onclick={unsetExit}>{T('disableExit')}</button>
          {:else}
            <button class="ms-auto h-7 rounded-lg bg-primary px-2.5 text-xs font-medium text-on-primary hover:bg-primary-hover" onclick={setAsExit}>{exitRoute ? T('approveExit') : T('makeExit')}</button>
          {/if}
        </div>
        <div class="flex gap-2">
          <input dir="ltr" class="h-9 min-w-0 flex-1 rounded-lg border border-input-border bg-input px-3 text-sm text-fg" placeholder={T('subnetPrefix')} bind:value={routePrefix} onkeydown={(e) => e.key === 'Enter' && advertise()} />
          <button class="h-9 rounded-lg border border-line-strong bg-card px-3 text-[13px] font-medium text-fg hover:bg-selected" onclick={advertise}>{T('advertiseRoute')}</button>
        </div>

        <div class="mt-6 flex items-center">
          <h3 class="text-sm font-semibold text-fg">{T('generatedConfig')}</h3>
          <button class="ms-auto inline-flex h-7 items-center gap-1 rounded-lg bg-surface px-2.5 text-xs font-medium text-fg hover:bg-selected" onclick={() => copyText(wgConf(drawer, cfg), 'conf')}><Copy size={12} /> {copied === 'conf' ? T('copied') : T('copyConfig')}</button>
        </div>
        <p class="mb-1.5 text-xs text-muted">{T('managedNote')}</p>
        <pre dir="ltr" class="overflow-x-auto rounded-lg border border-line bg-bg p-3 font-mono text-xs leading-relaxed text-fg">{wgConf(drawer, cfg) || '…'}</pre>
      {:else if tab === 'traffic'}
        <div class="mb-4 grid grid-cols-2 gap-3">
          <div class="rounded-[10px] border border-line bg-bg p-3.5">
            <div class="text-xs text-muted">↓ {T('received')} · {T('total')}</div>
            <div class="mt-1 font-mono text-lg font-semibold text-fg" dir="ltr">{humanBytes(dstats?.rx_bytes ?? 0)}</div>
            <div class="font-mono text-xs text-info" dir="ltr">{humanRate(rate.down)}</div>
          </div>
          <div class="rounded-[10px] border border-line bg-bg p-3.5">
            <div class="text-xs text-muted">↑ {T('sent')} · {T('total')}</div>
            <div class="mt-1 font-mono text-lg font-semibold text-fg" dir="ltr">{humanBytes(dstats?.tx_bytes ?? 0)}</div>
            <div class="font-mono text-xs text-info" dir="ltr">{humanRate(rate.up)}</div>
          </div>
        </div>
        <div class="flex items-center gap-1.5 text-xs text-muted"><Activity size={12} /> {T('now')} · {T('realtime')}</div>
        <ul class="mt-2 divide-y divide-line rounded-lg border border-line text-xs">
          {#each (dstats?.peers || []).filter((p) => p.rx_bytes || p.tx_bytes) as p}
            <li class="flex items-center gap-2 px-3 py-2">
              <code class="font-mono text-muted" dir="ltr">{p.public_key.slice(0, 10)}…</code>
              {@render chip(p.transport, p.transport?.toLowerCase().includes('relay') ? 'warn' : 'neutral')}
              <span class="ms-auto font-mono" dir="ltr">↓{humanBytes(p.rx_bytes)} ↑{humanBytes(p.tx_bytes)}</span>
            </li>
          {:else}
            <li class="px-3 py-4 text-center text-muted">{T('noPeers')}</li>
          {/each}
        </ul>
      {:else if tab === 'peers'}
        <ul class="divide-y divide-line rounded-lg border border-line text-xs">
          {#each peerRows(cfg, dstats) as p}
            {@const sec = peerSecuritySummary(p.live, cfg?.security?.policy_revision ?? secPolicy?.policy_revision ?? null, NOW())}
            <li class="px-3 py-2.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <code class="font-mono text-muted" dir="ltr">{p.wg_public_key.slice(0, 12)}…</code>
                {#if p.live}{@render chip(p.live.transport, p.live.transport?.toLowerCase().includes('relay') ? 'warn' : 'neutral')}{/if}
                {@render chip(`peer:${sec.peerState}`, sec.peerState === 'hybrid-active' ? 'ok' : sec.peerState === 'blocked' ? 'danger' : 'neutral')}
                {#if sec.relayState}{@render chip(`relay:${sec.relayState}`, sec.relayState === 'hybrid-active' ? 'ok' : sec.relayState === 'blocked' ? 'danger' : 'neutral')}{/if}
                {@render chip(sec.freshness.status, sec.freshness.status === 'fresh' ? 'ok' : sec.freshness.status === 'stale' ? 'warn' : 'neutral')}
                {#if p.live?.last_handshake_unix}<span class="ms-auto text-muted">{ago(p.live.last_handshake_unix)}</span>{/if}
              </div>
              {#if sec.requiredRevision || sec.appliedRevision || sec.peerReason}
                <div class="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted" dir="ltr">
                  {#if sec.requiredRevision || sec.appliedRevision}
                    <span class={sec.revisionMismatch ? 'font-semibold text-warn' : ''}>rev req:{sec.requiredRevision ?? '—'} app:{sec.appliedRevision ?? '—'}</span>
                  {/if}
                  {#if sec.peerReason}<span class="text-danger">reason:{sec.peerReason}</span>{/if}
                </div>
              {/if}
              <div class="mt-1 text-muted">AllowedIPs: <span class="font-mono text-fg" dir="ltr">{(p.allowed_ips || []).join(', ') || '—'}</span></div>
              {#if p.endpoints?.length}<div class="text-muted">Endpoint: <span class="font-mono text-fg" dir="ltr">{p.endpoints[0]}</span></div>{/if}
            </li>
          {:else}
            <li class="px-3 py-4 text-center text-muted">{T('noPeers')}</li>
          {/each}
        </ul>
      {/if}
    </aside>
  {/if}
{/if}
