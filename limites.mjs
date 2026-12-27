// Pure calculations: no Orca runtime, no network. Tested in prueba.mjs.
const WEEK = 7 * 24 * 60 * 60 * 1000
const MIN = 60000
// Orca polls each provider every 15 min. Data is only considered stale once that has clearly missed.
export const STALE = 20 * MIN
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

const pct = (n) => (num(n) === null ? null : Math.max(0, Math.min(100, n)))
const atLimit = (n) => Math.round(n) >= 100

// Projects weekly usage based on the current average pace.
export function forecast(w, at) {
  if (w.used == null) return {}
  if (atLimit(w.used)) return { empty: true }
  if (!w.reset || w.reset <= at) return {}
  const win = w.minutes ? w.minutes * 60000 : WEEK
  const elapsed = win - (w.reset - at)
  const out = {}
  if (elapsed > 60 * 60 * 1000 && elapsed <= win) {
    out.pace = Math.round((w.used * win) / elapsed)
  }
  if (out.pace > 100) out.ends = at + ((100 - w.used) * elapsed) / w.used
  return out
}

function toWindow(id, raw, updatedAt) {
  return {
    id,
    group: raw.group?.replace('Gemini Models', 'Gemini').replace('Claude and GPT models', 'Claude & GPT') ?? null,
    minutes: raw.windowMinutes,
    used: pct(raw.usedPercent),
    reset: num(raw.resetsAt) || null,
    at: updatedAt,
  }
}

// Which Claude resets can be redeemed right now. Mirrors getClaudeResetOffers in Orca, which re-checks before spending.
export function claudeOffers(r, now) {
  const state = r.claudeResetGrants
  if (!state?.grants?.length) return []
  const live = { five_hour: r.session, seven_day: r.weekly, seven_day_overage_included: r.fableWeekly }
  const exhausted = (state.exhausted ?? []).filter((l) => {
    const w = live[l]
    return !(w && (w.usedPercent <= 0 || (w.resetsAt && w.resetsAt <= now)))
  })
  for (const [l, w] of Object.entries(live)) {
    if (w && Math.round(w.usedPercent) >= 100 && (!w.resetsAt || w.resetsAt > now) && !exhausted.includes(l)) {
      exhausted.push(l)
    }
  }
  if (!exhausted.length && !(state.atLimit === true && !(state.exhausted ?? []).length)) return []
  const kinds = new Map()
  for (const g of state.grants) {
    if (g.resetsLeft <= 0 || (g.endsAt && g.endsAt <= now)) continue
    if (exhausted.length && !exhausted.some((l) => g.clears.includes(l) || (l === 'seven_day' && g.kind === 'fable'))) continue
    const cur = kinds.get(g.kind)
    if (!cur || g.id === state.nextGrantId) kinds.set(g.kind, { id: g.id, kind: g.kind })
  }
  const first = { five_hour: 'session', seven_day: 'weekly', seven_day_overage_included: 'fable' }[exhausted[0]]
  const order = [first, 'session', 'weekly', 'full', 'fable']
  return [...kinds.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
}

function resets(id, r, managed, now) {
  if (id === 'claude' && r.claudeResetGrants) {
    const grants = (r.claudeResetGrants?.grants ?? []).filter((g) => g.resetsLeft > 0 && (!g.endsAt || g.endsAt > now))
    const ends = grants.map((g) => g.endsAt).filter(Boolean)
    return {
      count: r.claudeResetGrants ? grants.reduce((n, g) => n + g.resetsLeft, 0) : null,
      expires: ends.length ? Math.min(...ends) : null,
      offers: claudeOffers(r, now),
    }
  }
  const c = r.rateLimitResetCredits
  const count = Number.isInteger(c?.availableCount) && c.availableCount >= 0 ? c.availableCount : null
  const expired = c?.nextExpiresAt && c.nextExpiresAt <= now
  if (expired) return { count: null, expires: null, offers: [], managed }
  const offers = id === 'codex' && count > 0 && !managed ? [{ id: 'codex', kind: 'codex' }] : []
  return { count, expires: num(c?.nextExpiresAt), offers, managed }
}

export function summary(accounts, now, fetchedAt = now) {
  const limits = accounts.rateLimits
  return ['codex', 'claude', 'antigravity'].map((id) => {
    const r = limits[id] ?? {}
    const at = num(r.updatedAt) || fetchedAt
    const windows = r.buckets?.length
      ? r.buckets.map((b) => toWindow(b.id, b, at))
      : [r.weekly && toWindow('weekly', r.weekly, at), r.session && toWindow('session', r.session, at)].filter(Boolean)
    if (r.fableWeekly) windows.push(toWindow('fableWeekly', r.fableWeekly, at))
    if (r.monthly) windows.push(toWindow('monthly', r.monthly, at))
    const source = r.usageMetadata?.readingAccount
    const managed = Boolean(accounts[id]?.activeAccountId || source?.accountId || (source?.runtime && source.runtime !== 'host'))
    const extra = r.extraUsage
    const credits = extra?.enabled && extra.unit === 'credits'
      ? { balance: num(extra.balance), unlimited: Boolean(extra.unlimited) }
      : null
    const ok = r.status === 'ok' && !r.error && num(r.updatedAt) > 0 && windows.some((w) => w.used !== null)
    const retryAt = num(r.usageMetadata?.retryAtMs)
    return { id, ok, at, managed, windows, credits, retryAt, resets: resets(id, r, managed, now) }
  })
}

// Orca appends [seconds, percent, resetSeconds] points to orca-usage-readings.json whenever a reading changes.
export function mergeReadings(cards, series, now = Date.now()) {
  for (const card of cards) {
    if (card.managed) continue
    for (const w of card.windows) {
      const last = series[`local|${card.id}|default|${w.id}`]?.points?.at(-1)
      if (
        !Array.isArray(last) ||
        num(last[0]) === null ||
        num(last[1]) === null ||
        last[0] * 1000 <= w.at ||
        last[0] * 1000 > now ||
        (last[2] != null && num(last[2]) === null)
      ) {
        continue
      }
      w.at = last[0] * 1000
      w.used = pct(last[1])
      w.reset = last[2] ? last[2] * 1000 : null
    }
  }
  return cards
}

const CLAUDE_BUCKETS = { five_hour: 'session', seven_day: 'weekly' }

// Optional helper to merge local [ms, bucket, percent, resetIso] rows when provided by a caller or test.
export function mergeClaudeLocal(cards, rows, now = Date.now()) {
  if (!Array.isArray(rows) || !rows.length) return cards
  const card = cards.find((c) => c.id === 'claude')
  if (!card || card.managed) return cards
  const latest = {}
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 3) continue
    const id = CLAUDE_BUCKETS[row[1]]
    const ts = num(row[0])
    const used = pct(row[2])
    if (!id || ts === null || ts > now || used === null) continue
    if (!latest[id] || ts > latest[id].ts) {
      const parsed = row[3] ? Date.parse(row[3]) : NaN
      latest[id] = { ts, used, reset: Number.isFinite(parsed) ? parsed : null }
    }
  }
  for (const w of card.windows) {
    const hit = latest[w.id]
    if (!hit || hit.ts <= w.at) continue
    w.at = hit.ts
    w.used = hit.used
    if (hit.reset !== null || w.reset <= hit.ts) w.reset = hit.reset
  }
  return cards
}

export function panelCards(accounts, fetchedAt, series, rows, now) {
  const cards = summary(accounts, now, fetchedAt)
  mergeReadings(cards, series, now)
  mergeClaudeLocal(cards, rows, now)
  for (const card of cards) {
    for (const w of card.windows) {
      if (w.minutes === 10080) w.forecast = forecast(w, w.at)
    }
    // A newer local reading may have cleared a previously exhausted window.
    if (card.id === 'claude' && card.ok) {
      const current = { ...accounts.rateLimits.claude }
      const limits = { weekly: 'seven_day', session: 'five_hour', fableWeekly: 'seven_day_overage_included' }
      for (const w of card.windows) {
        if (Object.hasOwn(limits, w.id)) {
          const previous = current[w.id]
          if (
            current.claudeResetGrants &&
            previous?.resetsAt &&
            w.at >= previous.resetsAt &&
            w.at > card.at &&
            !atLimit(w.used)
          ) {
            const state = current.claudeResetGrants
            current.claudeResetGrants = {
              ...state,
              atLimit: false,
              exhausted: (state.exhausted ?? []).filter((l) => l !== limits[w.id]),
            }
          }
          current[w.id] = { usedPercent: w.used, resetsAt: w.reset }
        }
      }
      card.resets = resets(card.id, current, card.managed, now)
    }
    if (!card.ok || now - card.at > STALE) card.resets.offers = []
  }
  return cards
}

// Orca already polls providers. Trigger a targeted refresh only when a window renewed or Orca stopped updating.
export function refreshDue(card, lastAttempt, now) {
  if (card.retryAt > now) return false
  const age = now - lastAttempt
  const wait = (ms) => !lastAttempt || age < 0 || age >= ms
  if (!card.ok || !card.windows.length) return wait(5 * MIN)
  const renewed = card.windows.filter((w) => (w.used || w.reset) && w.reset && w.reset <= now)
  if (renewed.length) return renewed.some((w) => w.reset > lastAttempt) || wait(5 * MIN)
  return now - card.at >= STALE && wait(STALE)
}

// Manual refresh updates every provider not in a Retry-After pause and not just checked.
export function manualTargets(cards, attempted, now) {
  const ready = cards.filter((c) => !(c.retryAt > now) && now - Math.max(c.at, attempted.get(c.id) || 0) >= 5000)
  if (ready.length === cards.length && cards.length > 0) return ['all']
  return ready.map((c) => c.id)
}
