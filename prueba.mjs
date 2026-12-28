import assert from 'node:assert/strict'
import {
  claudeOffers,
  forecast,
  manualTargets,
  mergeClaudeLocal,
  mergeReadings,
  panelCards,
  refreshDue,
  summary,
} from './limites.mjs'

const H = 3600000
const D = 24 * H
const now = 1798037868819
const w = (used, left) => ({ used, reset: now + left, minutes: 10080 })

assert.equal(forecast(w(9, 1798246800000 - now), now).pace, 14)
assert.equal(forecast(w(50, 3.5 * D), now).ends, undefined)
assert.equal(forecast(w(80, 3 * D), now).ends, now + (20 * 4 * D) / 80)
assert.equal(forecast(w(100, 3 * D), now).empty, true)
assert.deepEqual(forecast(w(5, 7 * D - H / 2), now), {})
assert.deepEqual(forecast({ used: 0, reset: null }, now), {})

const grant = (id, clears, kind) => ({ id, kind, resetsLeft: 1, endsAt: now + D, clears })
const c = (s, wk, state) => ({
  session: { usedPercent: s, resetsAt: now + H },
  weekly: { usedPercent: wk, resetsAt: now + D },
  claudeResetGrants: state,
})
const g = [grant('a', ['five_hour'], 'session'), grant('b', ['five_hour', 'seven_day'], 'full')]
assert.deepEqual(claudeOffers(c(95, 9, { grants: g, exhausted: [] }), now), [])
assert.deepEqual(claudeOffers(c(100, 9, { grants: g, exhausted: [] }), now).map((o) => o.id), ['a', 'b'])
assert.deepEqual(claudeOffers(c(10, 100, { grants: g, exhausted: [] }), now).map((o) => o.id), ['b'])
assert.deepEqual(claudeOffers(c(10, 9, undefined), now), [])

const acc = (n, managed) => ({
  codex: { activeAccountId: managed },
  rateLimits: {
    codex: {
      status: 'ok',
      updatedAt: now,
      weekly: { usedPercent: 21, windowMinutes: 10080, resetsAt: now + D },
      rateLimitResetCredits: { availableCount: n },
    },
  },
})
assert.equal(summary(acc(0, null), now)[0].resets.offers.length, 0)
assert.equal(summary(acc(2, null), now)[0].resets.offers.length, 1)
assert.equal(summary(acc(2, 'x'), now)[0].resets.offers.length, 0)

// Group labels are normalized cleanly in English.
const grouped = {
  rateLimits: {
    antigravity: {
      status: 'ok',
      updatedAt: now,
      buckets: [
        { id: 'gemini', group: 'Gemini Models', windowMinutes: 10080, usedPercent: 12, resetsAt: now + D },
        { id: 'claude_gpt', group: 'Claude and GPT models', windowMinutes: 10080, usedPercent: 34, resetsAt: now + D },
      ],
    },
  },
}
assert.deepEqual(
  summary(grouped, now)[2].windows.map((x) => x.group),
  ['Gemini', 'Claude & GPT'],
)

const key = 'local|codex|default|weekly'
const merged = (sec) =>
  mergeReadings(summary(acc(0, null), now), { [key]: { points: [[sec, 30, 1798530041]] } }, now + 60000)[0].windows[0].used
assert.equal(merged(now / 1000 + 60), 30)
assert.equal(merged(now / 1000 - 60), 21)

const clAcc = {
  rateLimits: {
    claude: {
      status: 'error',
      updatedAt: now,
      weekly: { usedPercent: 40, windowMinutes: 10080, resetsAt: now + D },
      session: { usedPercent: 88, windowMinutes: 300, resetsAt: now + H },
    },
  },
}
const clMerged = mergeClaudeLocal(
  summary(clAcc, now),
  [
    [now - 1000, 'five_hour', 50, new Date(now + H).toISOString()],
    [now + 60000, 'five_hour', 100, new Date(now + 2 * H).toISOString()],
    [now + 30000, 'seven_day', 41, new Date(now + D).toISOString()],
  ],
  now + 60000,
)[1]
assert.equal(clMerged.windows.find((x) => x.id === 'session').used, 100)
assert.equal(clMerged.windows.find((x) => x.id === 'session').reset, now + 2 * H)
assert.equal(clMerged.windows.find((x) => x.id === 'weekly').used, 41)

// Preserve separate balances, and never turn a stale or expired grant into an action.
const snap = acc(1, null)
snap.rateLimits.codex.extraUsage = { enabled: true, unit: 'credits', balance: 123.6 }
snap.rateLimits.claude = {
  ...clAcc.rateLimits.claude,
  status: 'ok',
  session: { windowMinutes: 300, usedPercent: 100, resetsAt: now + H },
  fableWeekly: { windowMinutes: 10080, usedPercent: 0, resetsAt: now + D },
  claudeResetGrants: { grants: g, exhausted: ['five_hour'] },
}
const read = (rows = [], data = snap) => panelCards(data, now, {}, rows, now + 60000)
assert.equal(read()[0].credits.balance, 123.6)
assert.equal(read()[0].resets.count, 1)
assert.ok(read()[1].windows.some((x) => x.id === 'fableWeekly' && x.used === 0))
assert.equal(read()[1].resets.offers.length, 2)
assert.equal(read([[now + 1000, 'five_hour', 0, new Date(now + 4 * H).toISOString()]])[1].resets.offers.length, 0)
assert.equal(read([[now + H, 'five_hour', 0]])[1].windows.find((x) => x.id === 'session').used, 100)
assert.equal(merged(now / 1000 + 300), 21)
assert.equal(forecast(w(99.6, H), now).empty, true)
assert.deepEqual(forecast(w(50, -H), now), {})

const cache = structuredClone(snap)
cache.rateLimits.codex.error = 'cache'
assert.equal(read([], cache)[0].ok, false)
assert.equal(read([], cache)[0].resets.offers.length, 0)
cache.rateLimits.codex.error = null
cache.rateLimits.codex.rateLimitResetCredits.nextExpiresAt = now - 1
assert.equal(read([], cache)[0].resets.offers.length, 0)

const normal = read()[0]
// Between Orca's own 15 min polls the panel stays quiet, even near the limit.
assert.equal(refreshDue(normal, 0, normal.at + 16 * 60000), false)
assert.equal(refreshDue(normal, 0, normal.at + 20 * 60000), true)
assert.equal(refreshDue({ ...normal, retryAt: now + H }, 0, normal.at + 20 * 60000), false)
normal.windows[0].used = 94
assert.equal(refreshDue(normal, 0, now + 120000), false)
normal.windows[0].reset = now + 50000
assert.equal(refreshDue(normal, 0, now + 50000), true)

const rollover = structuredClone(snap)
rollover.rateLimits.claude.updatedAt = now + H - 60000
const postReset = panelCards(
  rollover,
  now + H - 60000,
  {},
  [[now + H + 1000, 'five_hour', 14, new Date(now + 6 * H).toISOString()]],
  now + H + 2000,
)[1]
assert.equal(postReset.windows.find((x) => x.id === 'session').used, 14)
assert.equal(postReset.resets.offers.length, 0)
assert.equal(refreshDue(normal, now + 49000, now + 50000), true)

// Manual refresh skips paused providers without blocking the rest.
const allReady = [
  { id: 'codex', at: now - 60000, retryAt: null },
  { id: 'claude', at: now - 60000, retryAt: null },
  { id: 'antigravity', at: now - 60000, retryAt: null },
]
assert.deepEqual(manualTargets(allReady, new Map(), now), ['all'])
const claudePaused = [
  { id: 'codex', at: now - 60000, retryAt: null },
  { id: 'claude', at: now - 60000, retryAt: now + 300000 },
  { id: 'antigravity', at: now - 60000, retryAt: null },
]
assert.deepEqual(manualTargets(claudePaused, new Map(), now), ['codex', 'antigravity'])
assert.deepEqual(manualTargets(claudePaused, new Map([['codex', now - 1000]]), now), ['antigravity'])

const { previewCards } = await import('./main.mjs')
const localRows = allReady.map(c => ({ ...c, windows: [{ at: now, reset: now + H }],
  credits: { balance: 1 }, resets: { offers: [{ id: 'private' }] } }))
const preview = previewCards(localRows, now)
assert.equal(preview.length, 3)
assert(preview.every(c => !c.ok && !c.credits && !c.resets.offers.length))
assert.deepEqual(previewCards(localRows, now + 21 * 60000), [])
assert.deepEqual(previewCards(localRows, now - 1), [])
assert.deepEqual(previewCards(localRows.slice(1), now), [])
localRows[1].managed = true
assert.deepEqual(previewCards(localRows, now).map(c => c.windows.length), [1, 0, 1])
localRows[1].managed = false
localRows[0].windows[0].reset = now
assert.deepEqual(previewCards(localRows, now).map(c => c.windows.length), [0, 1, 1])
console.log('OK')
