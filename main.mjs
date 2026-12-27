import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { manualTargets, panelCards, refreshDue } from './limites.mjs'

const require = createRequire(import.meta.url)

function orcaDataDir() {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'orca')
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orca')
}

function pendingStateDir() {
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'orca-plugin-reinicios')
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'orca-plugin-reinicios')
  }
  return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'orca-plugin-reinicios')
}

function findRuntimeClient() {
  const rel = join('app.asar.unpacked', 'out', 'cli', 'runtime', 'client.js')
  const candidates = []
  if (process.resourcesPath) candidates.push(join(process.resourcesPath, rel))
  const execDir = dirname(process.execPath)
  candidates.push(
    join(execDir, 'resources', rel),
    join(execDir, '..', 'resources', rel),
    join(execDir, '..', 'Resources', rel),
  )
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    candidates.push(join(localAppData, 'Programs', 'orca', 'resources', rel))
    if (process.env.ProgramFiles) candidates.push(join(process.env.ProgramFiles, 'Orca', 'resources', rel))
  } else if (process.platform === 'darwin') {
    candidates.push(
      join('/Applications', 'Orca.app', 'Contents', 'Resources', rel),
      join(homedir(), 'Applications', 'Orca.app', 'Contents', 'Resources', rel),
    )
  } else {
    candidates.push(
      join('/opt', 'Orca', 'resources', rel),
      join('/opt', 'orca', 'resources', rel),
      join('/usr', 'lib', 'orca', 'resources', rel),
      join('/usr', 'share', 'orca', 'resources', rel),
    )
  }
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

const READINGS = join(orcaDataDir(), 'orca-usage-readings.json')
const PENDING_DIR = pendingStateDir()
const PENDING = join(PENDING_DIR, 'pending.json')

let client = null
let lastLoadError = null

async function rpc(method, params, timeoutMs = 20000) {
  if (!client) {
    const file = findRuntimeClient()
    if (!file) {
      throw new Error('Could not find Orca RuntimeClient. Make sure Orca is installed in a standard location.')
    }
    const mod = require(file)
    if (typeof mod?.RuntimeClient !== 'function') {
      throw new Error('Orca RuntimeClient could not be loaded from this Orca installation.')
    }
    client = new mod.RuntimeClient(undefined, 20000)
  }
  try {
    return (await client.call(method, params, { timeoutMs })).result
  } catch (error) {
    client = null
    throw error
  }
}

// Local reads see the same snapshot as Orca's status bar. Only a targeted refresh
// contacts a provider. Serialize calls so a late cached response cannot win.
let full = { at: 0, data: null }
let pending = null
let retryAt = 0
const attempted = new Map()
const failedProviders = new Set()
const accountVersions = new Map()

async function loadSnapshot(provider = null) {
  if (pending) {
    await pending.catch(() => {})
    if (!provider && full.data) return
    if (pending) return loadSnapshot(provider)
  }
  const targets = provider === 'all' ? ['codex', 'claude', 'antigravity'] : provider ? [provider] : []
  const params = { refreshUsage: Boolean(provider) }
  if (targets.length === 1) params.refreshProvider = provider
  for (const id of targets) attempted.set(id, Date.now())
  pending = rpc('accounts.list', params, provider ? 30000 : 5000)
    .then((data) => {
      if (!data?.rateLimits) throw new Error('Orca did not return rate limit data.')
      const at = Date.now()
      for (const id of ['codex', 'claude', 'antigravity']) {
        if (!accountVersions.has(id) || full.data?.[id]?.activeAccountId !== data[id]?.activeAccountId) {
          accountVersions.set(id, randomUUID())
        }
      }
      for (const id of failedProviders) {
        const r = data.rateLimits[id]
        if (r?.status === 'ok' && !r.error && r.updatedAt >= attempted.get(id)) failedProviders.delete(id)
      }
      for (const id of targets) failedProviders.delete(id)
      retryAt = 0
      lastLoadError = null
      full = { at, data }
    })
    .catch((error) => {
      lastLoadError = error?.message || 'Waiting for Orca'
      if (provider) targets.forEach((id) => failedProviders.add(id))
      else retryAt = Date.now() + 30000
      throw error
    })
    .finally(() => {
      pending = null
    })
  return pending
}

const mtime = (path) => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

let series = {}
let seriesAt = -1

function readLocal() {
  const at = mtime(READINGS)
  if (at !== seriesAt) {
    try {
      series = JSON.parse(readFileSync(READINGS, 'utf8')).series ?? {}
      seriesAt = at
    } catch {
      // Caught mid-write: the next pass reads it whole.
    }
  }
}

function view() {
  readLocal()
  const cards = panelCards(full.data, full.at, series, [], Date.now())
  for (const card of cards) {
    card.version = accountVersions.get(card.id)
    if (failedProviders.has(card.id) || retryAt) {
      card.ok = false
      card.resets.offers = []
    }
  }
  return cards
}

function pendingKeys() {
  try {
    return JSON.parse(readFileSync(PENDING, 'utf8'))
  } catch {
    return {}
  }
}

function savePending(keys) {
  mkdirSync(PENDING_DIR, { recursive: true })
  writeFileSync(PENDING, JSON.stringify(keys))
}

// Talks to the official Codex CLI app-server, matching Orca's flow for a host (non-managed) account.
function codexSession(run) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    delete env.CODEX_HOME
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn('codex app-server', {
      shell: true,
      windowsHide: true,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const waiting = new Map()
    let next = 1
    let buffer = ''
    const finish = (fn, value) => {
      clearTimeout(timer)
      child.stdin.end()
      fn(value)
    }
    const timer = setTimeout(() => finish(reject, new Error('Codex did not respond in time.')), 60000)
    const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
    const call = (method, params) =>
      new Promise((ok, fail) => {
        const id = next++
        waiting.set(id, { ok, fail })
        send({ id, method, params })
      })
    child.on('error', (error) => finish(reject, error))
    child.on('exit', () => finish(reject, new Error('Codex exited before responding.')))
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        const w = message.method ? null : waiting.get(message.id)
        if (!w) continue
        waiting.delete(message.id)
        message.error ? w.fail(new Error(message.error.message)) : w.ok(message.result)
      }
    })
    ;(async () => {
      await call('initialize', {
        clientInfo: { name: 'orca-rate-limits', title: 'Rate Limits & Resets', version: '2.0.0' },
      })
      send({ method: 'initialized' })
      return run(call)
    })().then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error),
    )
  })
}

const CODEX_TEXT = {
  reset: [true, 'Done: Codex has been reset.'],
  alreadyRedeemed: [true, 'That reset had already been redeemed.'],
  nothingToReset: [false, 'Codex reports nothing to reset right now. No credit was spent.'],
  noCredit: [false, 'You have no Codex resets left.'],
}

const CLAUDE_TEXT = {
  reset: [true, 'Done: Claude has been reset.'],
  alreadyUsed: [false, 'That reset had already been used.'],
  notLimited: [false, 'Claude has not reached its limit yet. No reset was spent.'],
  cooldown: [false, 'Claude asks you to wait before using another reset.'],
  staleOffer: [false, 'That reset is no longer available. Nothing was spent.'],
  expired: [false, 'That reset has expired.'],
  rateLimited: [false, 'Claude asks you to wait before trying again.'],
  notNext: [false, 'Claude requires using another reset first.'],
  authError: [false, 'Claude did not recognize the session. Please sign in to Claude again.'],
  unconfirmed: [false, 'Claude did not confirm. Retrying will not spend a second reset.'],
}

async function spendCodex() {
  if (full.data?.codex?.activeAccountId) {
    return [false, 'For an Orca-managed account, redeem the reset from the bottom status bar.']
  }
  return codexSession(async (call) => {
    const keys = pendingKeys()
    if (!keys.codex) {
      const fresh = await call('account/rateLimits/read')
      if (!(fresh.rateLimitResetCredits?.availableCount > 0)) return CODEX_TEXT.noCredit
    }
    // Reuse the same idempotency key until Codex replies so retries after a drop never spend two resets.
    const key = (keys.codex ??= randomUUID())
    savePending(keys)
    const { outcome } = await call('account/rateLimitResetCredit/consume', { idempotencyKey: key })
    if (Object.hasOwn(CODEX_TEXT, outcome)) {
      delete keys.codex
      savePending(keys)
    }
    return CODEX_TEXT[outcome] ?? [false, 'Unknown Codex response: ' + outcome]
  })
}

async function spendClaude(grantId) {
  const keys = pendingKeys()
  const slot = 'claude:' + grantId
  const requestId = (keys[slot] ??= randomUUID())
  savePending(keys)
  const { outcome } = await rpc(
    'accounts.useClaudeResetGrant',
    { accountId: full.data?.claude?.activeAccountId ?? null, grantId, requestId },
    60000,
  )
  if (outcome && !['unconfirmed', 'failed', 'rateLimited'].includes(outcome)) {
    delete keys[slot]
    savePending(keys)
  }
  return CLAUDE_TEXT[outcome] ?? [false, 'Claude rejected the request. The reset could not be applied.']
}

export default function activate(orca) {
  let spending = false
  const log = (msg) => {
    if (typeof orca.log === 'function') orca.log(msg)
  }

  orca.panels.handle('read', async (input, { signal }) => {
    const { seen = null, force = false } = input ?? {}
    for (let pass = 0; ; pass++) {
      const now = Date.now()
      const joined = force && pending
      if (joined) await joined.catch(() => {})
      if (
        !joined &&
        !pending &&
        (force || now >= retryAt) &&
        (!seen || force || now < full.at || now - full.at >= 9000)
      ) {
        await loadSnapshot().catch((error) => {
          log('read: ' + (error?.message || String(error)))
        })
      }
      if (!full.data && pending) await pending
      if (!full.data) throw new Error(lastLoadError || 'Waiting for Orca')
      const cards = view()
      if (!joined && !spending && !pending && !retryAt && !signal.aborted) {
        const due = cards.filter((c) => refreshDue(c, attempted.get(c.id) || 0, Date.now()))
        const next = due.sort((a, b) => (attempted.get(a.id) || 0) - (attempted.get(b.id) || 0))[0]
        if (force) {
          // A manual refresh must not override a provider's Retry-After, while still updating the others.
          const targets = manualTargets(cards, attempted, Date.now())
          for (const target of targets) await loadSnapshot(target).catch(() => {})
        } else if (next) {
          // Keep the panel responsive while the provider catches up.
          void loadSnapshot(next.id).catch(() => {})
        }
      }
      const current = force ? view() : cards
      const degraded = Boolean(
        retryAt || failedProviders.size || (mtime(READINGS) && seriesAt !== mtime(READINGS)),
      )
      const tag = JSON.stringify([current, degraded])
      if (force || tag !== seen || pass >= 5 || signal.aborted) {
        return { cards: current, tag, degraded }
      }
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  })

  orca.panels.handle('use', async (input) => {
    if (!['codex', 'claude'].includes(input?.id) || !full.data) {
      return { ok: false, text: 'Refresh rate limits before redeeming a reset.' }
    }
    if (spending) return { ok: false, text: 'A reset is already in progress.' }
    spending = true
    try {
      if (pending) await pending.catch(() => {})
      // Spending is irreversible: confirm the balance with the provider first unless it asked us to wait.
      const waiting = view().find((c) => c.id === input.id)?.retryAt > Date.now()
      await loadSnapshot(waiting ? null : input.id)
      const current = view().find((c) => c.id === input.id)
      if (
        input.version !== current?.version ||
        !current?.resets.offers.some((o) => o.id === input.offer && o.kind === input.kind)
      ) {
        return { ok: false, text: 'The account or reset offer changed. Nothing was spent.' }
      }
      const [ok, text] = input.id === 'codex' ? await spendCodex() : await spendClaude(input.offer)
      await loadSnapshot(input.id).catch(() => {})
      return { ok, text }
    } catch (error) {
      log('use: ' + (error?.message || String(error)))
      return { ok: false, text: 'No response. Check your balance before retrying.' }
    } finally {
      spending = false
    }
  })
}
