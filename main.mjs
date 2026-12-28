import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { manualTargets, panelCards, refreshDue } from './limites.mjs'
import { getMessages, resolveLocale, t } from './i18n.mjs'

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

let client = null
let lastLoadError = null
let lastLoadErrorKey = null
let languageSetting = 'auto'
let preferredClientLocales = null
let currentLocale = resolveLocale(languageSetting)
let settingsSubscription = null
const readWakeups = new Set()

function normalizeClientLocales(input) {
  const raw = input?.locales
  if (Array.isArray(raw)) {
    const clean = raw.filter((item) => typeof item === 'string' && item.trim())
    return clean.length ? clean : null
  }
  return null
}

function wakeReaders() {
  for (const resolve of readWakeups) resolve()
  readWakeups.clear()
}

function refreshLocale(nextSetting = languageSetting, nextClientLocales = preferredClientLocales) {
  languageSetting = typeof nextSetting === 'string' && nextSetting.trim() ? nextSetting.trim() : 'auto'
  if (nextClientLocales) preferredClientLocales = nextClientLocales
  const resolved = resolveLocale(languageSetting, preferredClientLocales)
  const changed = resolved !== currentLocale
  currentLocale = resolved
  if (changed) wakeReaders()
  return changed
}

async function readLanguageSetting(orca) {
  if (!orca?.settings?.get) return 'auto'
  try {
    const raw = await orca.settings.get()
    return typeof raw?.language === 'string' && raw.language.trim() ? raw.language.trim() : 'auto'
  } catch {
    return 'auto'
  }
}

function currentLoadErrorText() {
  if (lastLoadErrorKey) return t(currentLocale, lastLoadErrorKey)
  return lastLoadError || t(currentLocale, 'errWaitingOrca')
}

async function rpc(method, params, timeoutMs = 20000) {
  if (!client) {
    const file = findRuntimeClient()
    if (!file) {
      const error = new Error(t(currentLocale, 'errRuntimeClientNotFound'))
      error.i18nKey = 'errRuntimeClientNotFound'
      throw error
    }
    const mod = require(file)
    if (typeof mod?.RuntimeClient !== 'function') {
      const error = new Error(t(currentLocale, 'errRuntimeClientLoad'))
      error.i18nKey = 'errRuntimeClientLoad'
      throw error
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
      if (!data?.rateLimits) {
        const error = new Error(t(currentLocale, 'errNoRateLimitData'))
        error.i18nKey = 'errNoRateLimitData'
        throw error
      }
      const at = Date.now()
      for (const id of failedProviders) {
        const r = data.rateLimits[id]
        if (r?.status === 'ok' && !r.error && r.updatedAt >= attempted.get(id)) failedProviders.delete(id)
      }
      for (const id of targets) failedProviders.delete(id)
      retryAt = 0
      lastLoadError = null
      lastLoadErrorKey = null
      full = { at, data }
    })
    .catch((error) => {
      lastLoadErrorKey = error?.i18nKey ?? null
      lastLoadError = error?.message || t(currentLocale, 'errWaitingOrca')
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
    if (failedProviders.has(card.id) || retryAt) {
      card.ok = false
      card.resets.offers = []
    }
  }
  return cards
}

const previewKey = 'quota-preview-v1'

export function previewCards(rows, now) {
  const ids = ['codex', 'claude', 'antigravity']
  if (!Array.isArray(rows) || rows.length !== ids.length) return []
  const result = ids.map((id, i) => {
    const row = rows[i]
    const windows = row?.id === id && !row.managed && Array.isArray(row.windows)
      ? row.windows.filter(w => Number.isFinite(w?.at) && w.at <= now && now - w.at <= 1200000 &&
        (w.reset == null || (Number.isFinite(w.reset) && w.reset > now)))
      : []
    return { id, at: windows.length ? Math.min(...windows.map(w => w.at)) : 0,
      windows, ok: false, resets: { count: null, offers: [] } }
  })
  return result.some(c => c.windows.length) ? result : []
}

export default async function activate(orca) {
  let saved
  async function remember(cards) {
    const rows = previewCards(cards, Date.now())
    const key = JSON.stringify(rows)
    if (key === saved) return
    try {
      await orca.storage.set(previewKey, rows)
      saved = key
    } catch { /* Live readings work without storage. */ }
  }
  const log = (msg) => {
    if (typeof orca.log === 'function') orca.log(msg)
  }

  refreshLocale(await readLanguageSetting(orca))
  if (orca.settings?.onDidChange) {
    settingsSubscription = orca.settings.onDidChange(async () => {
      refreshLocale(await readLanguageSetting(orca))
    })
  }

  orca.panels.handle('preview', async input => {
    const locales = normalizeClientLocales(input)
    if (locales) refreshLocale(languageSetting, locales)
    const rows = full.data ? view() : await orca.storage.get(previewKey)
    return { cards: previewCards(rows, Date.now()), locale: currentLocale, messages: getMessages(currentLocale) }
  })

  orca.panels.handle('read', async (input, { signal }) => {
    const { seen = null, force = false, locale: clientLocale = null } = input ?? {}
    const nextLocales = normalizeClientLocales(input)
    if (nextLocales) refreshLocale(languageSetting, nextLocales)
    for (let pass = 0; ; pass++) {
      const now = Date.now()
      if (force) {
        while (pending && !signal.aborted) await pending.catch(() => {})
        if (signal.aborted) throw new Error("Cancelled")
      }
      if (
        !pending &&
        (force || now >= retryAt) &&
        (!seen || force || now < full.at || now - full.at >= 9000)
      ) {
        await loadSnapshot().catch((error) => {
          log('read: ' + (error?.message || String(error)))
        })
      }
      if (!full.data && pending) await pending
      if (!full.data) throw new Error(currentLoadErrorText())
      const cards = view()
      if (!pending && !retryAt && !signal.aborted) {
        const due = cards.filter((c) => refreshDue(c, attempted.get(c.id) || 0, Date.now()))
        const next = due.sort((a, b) => (attempted.get(a.id) || 0) - (attempted.get(b.id) || 0))[0]
        if (force) {
          // A manual refresh must not override a provider's Retry-After, while still updating the others.
          const targets = manualTargets(cards, attempted, Date.now())
          for (const target of targets) {
            if (signal.aborted) break
            await loadSnapshot(target).catch(() => {})
          }
        } else if (next) {
          // Keep the panel responsive while the provider catches up.
          void loadSnapshot(next.id).catch(() => {})
        }
      }
      const current = force ? view() : cards
      const degraded = Boolean(
        retryAt || failedProviders.size || (mtime(READINGS) && seriesAt !== mtime(READINGS)),
      )
      const tag = JSON.stringify([current, degraded, currentLocale])
      if (force || tag !== seen || clientLocale !== currentLocale || pass >= 5 || signal.aborted) {
        const needMessages = force || clientLocale !== currentLocale
        void remember(current)
        return {
          cards: current,
          tag,
          degraded,
          locale: currentLocale,
          ...(needMessages ? { messages: getMessages(currentLocale) } : {}),
        }
      }
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer)
          readWakeups.delete(done)
          resolve()
        }
        const timer = setTimeout(done, 3000)
        readWakeups.add(done)
        if (signal.aborted) done()
      })
    }
  })
}

export function deactivate() {
  wakeReaders()
  if (settingsSubscription) {
    try {
      if (typeof settingsSubscription.dispose === 'function') settingsSubscription.dispose()
      else if (typeof settingsSubscription === 'function') settingsSubscription()
    } catch {
      // ignore
    }
    settingsSubscription = null
  }
}
