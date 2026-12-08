/**
 * Paper review, Phase D — no new trades on stale or bad prices, and a cap on
 * how many strategy positions run at once. Both can only block a trade.
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { dataHealthFrom, fetchDailySeries } from '@/lib/risk/risk-units'
import { evaluateKillSwitch, preTradeRiskCheck } from '@/lib/risk/kill-switch'
import { DATA_MAX_AGE_BARS, DATA_BLOCK_RECENT_DAYS, MAX_OPEN_POSITIONS, DATA_MAX_JUMP_SIGMA } from '@/lib/config/product-defaults'
import type { PriceBar } from '@/lib/backtester'

function weekdayBars(endIso: string, n: number, symbol = 'SPY'): PriceBar[] {
  const out: PriceBar[] = []
  const d = new Date(`${endIso}T00:00:00Z`)
  let px = 100
  while (out.length < n) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) {
      px *= 1 + 0.01 * Math.sin(out.length * 1.7)
      out.unshift({ symbol, date: d.toISOString().slice(0, 10), open: px, high: px * 1.01, low: px * 0.99, close: px, volume: 1e6 })
    }
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}

afterEach(() => vi.unstubAllGlobals())

describe('product defaults', () => {
  it('are documented', () => {
    expect(DATA_MAX_AGE_BARS).toBe(2)
    expect(DATA_BLOCK_RECENT_DAYS).toBe(14)
    expect(DATA_MAX_JUMP_SIGMA).toBe(10)
    expect(MAX_OPEN_POSITIONS).toBe(50)
  })
})

describe('data health before a new position', () => {
  const today = '2026-12-08'            // a Tuesday
  it('fresh, clean prices → allowed', () => {
    expect(dataHealthFrom('SPY', weekdayBars('2026-12-07', 60), 'stocks', today)).toEqual({ ok: true, reason: null })
  })

  it('stale prices → blocked, in plain words', () => {
    const h = dataHealthFrom('SPY', weekdayBars('2026-12-01', 60), 'stocks', today)
    expect(h.ok).toBe(false)
    expect(h.reason).toContain('sessions old')
    expect(h.reason).toContain('no new trades')
  })

  it('a bad print in the last two weeks blocks; an old one does not', () => {
    const recent = weekdayBars('2026-12-07', 60).map((b, i, a) => (i === a.length - 3 ? { ...b, close: b.close * 1.6 } : b))
    expect(dataHealthFrom('SPY', recent, 'stocks', today).ok).toBe(false)
    const old = weekdayBars('2026-12-07', 60).map((b, i) => (i === 10 ? { ...b, close: b.close * 1.6 } : b))
    expect(dataHealthFrom('SPY', old, 'stocks', today).ok).toBe(true)
  })

  it('crypto trades every day: a weekend without bars is stale for crypto, not for stocks', () => {
    // Last bar Friday; it's Tuesday: stocks missed Monday (1 session), crypto missed Sat–Mon (3).
    const friday = weekdayBars('2026-12-04', 60)
    expect(dataHealthFrom('SPY', friday, 'stocks', '2026-12-08').ok).toBe(true)
    expect(dataHealthFrom('BTC-USD', friday.map(b => ({ ...b, symbol: 'BTC-USD' })), 'crypto', '2026-12-08').ok).toBe(false)
  })

  it('no daily series (prediction markets, options, a feed outage) → nothing to judge → allowed', () => {
    expect(dataHealthFrom('will-it-rain', [], 'polymarket', today).ok).toBe(true)
    expect(dataHealthFrom('X', [{ symbol: 'X', date: '', open: 1, high: 1, low: 1, close: 1 }], 'stocks', today).ok).toBe(true)
  })

  it('dates bars in the exchange time zone (a forex bar opening 23:00 UTC belongs to the next day)', async () => {
    const ts = Date.UTC(2026, 5, 1, 23) / 1000           // Mon 2026-06-01 23:00 UTC
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      chart: { result: [{ meta: { gmtoffset: 3600 }, timestamp: [ts], indicators: { quote: [{ open: [1.1], high: [1.2], low: [1.0], close: [1.15], volume: [0] }] } }] },
    }))))
    const bars = await fetchDailySeries('GBP_USD', 'forex')
    expect(bars[0].date).toBe('2026-06-02')
    expect(bars[0].close).toBe(1.15)
  })
})

describe('max open positions', () => {
  const base = { globalHalted: false, sleeveHalted: false, drawdownPct: 0, maxDrawdownPct: 20, dailyRealizedPnlUsd: 0 }
  it('blocks at the limit, allows below it, skips when not given', () => {
    expect(evaluateKillSwitch({ ...base, openPositions: 50, maxOpenPositions: 50 })).toMatchObject({ allowed: false })
    expect(evaluateKillSwitch({ ...base, openPositions: 50, maxOpenPositions: 50 }).reason).toContain('max_open_positions')
    expect(evaluateKillSwitch({ ...base, openPositions: 49, maxOpenPositions: 50 }).allowed).toBe(true)
    expect(evaluateKillSwitch(base).allowed).toBe(true)
  })

  function supa(open: Array<{ strategy_key: string }>) {
    return {
      from: vi.fn((table: string) => {
        const data = table === 'paper_positions' ? open.map(r => ({ ...r, unrealized_pnl_usd: 0, closed_at: null, realized_pnl_usd: 0 })) : []
        const b: Record<string, unknown> = { then: (res: (v: unknown) => unknown) => res({ data, error: null }) }
        b.select = () => b
        b.eq = () => b
        b.single = () => Promise.resolve({ data: null, error: null })
        b.maybeSingle = () => Promise.resolve({ data: null, error: null })
        return b
      }),
    } as never
  }

  it('counts only strategy positions — Core and Safety holdings never use up the limit', async () => {
    const full = Array.from({ length: MAX_OPEN_POSITIONS }, () => ({ strategy_key: 'pead' }))
    const r = await preTradeRiskCheck({ supabase: supa(full), userId: 'u1', strategyKey: 'pead' })
    expect(r.allowed).toBe(false)
    expect(r.reason).toContain('max_open_positions')

    const mixed = [...full.slice(1), ...Array.from({ length: 10 }, () => ({ strategy_key: 'core' })), { strategy_key: 'safety' }]
    expect((await preTradeRiskCheck({ supabase: supa(mixed), userId: 'u1', strategyKey: 'pead' })).allowed).toBe(true)
  })
})
